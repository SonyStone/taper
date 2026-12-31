import {
  assemblePsd,
  markPsdBlending,
  psdAdjustmentTable,
  openPsdLayers,
  psdSavedPicture,
  writePsd,
  type PsdDocument,
  type PsdEmbeddedFile,
  type PsdLayer,
  type PsdLayerDecoration,
  type PsdLayerNode,
  type PsdLayersOutline,
  type PsdNewDocumentContext,
  type PsdNodeMask,
  type PsdText,
  PsdWriteError
} from '@taperpaint/psd';
import { openPsd, type PsdBudgetOptions, type PsdViewerDocument } from '@taperpaint/psd/viewer';
import { TILE_SIZE } from './brush';
import { cutBytes, joinBytes } from './bytePieces';
import type { Camera, ViewSize } from './camera';
import type { ColorTable } from './colorTable';
import { frameClip, frameContents, type LayerFrame } from './frame';
import {
  MAX_LAYERS,
  type DocumentNode,
  type Layer,
  type LayerGroup,
  type PsdOrigin,
  type PsdSource
} from './document';
import { imageTiles } from './imageTiles';
import { createEffectCoverage } from './effectCoverage';
import { fromPsdEffect, toPsdEffect } from './layerEffects';
import { coverageTile, MASK_TILE_PIXELS, type LayerMask } from './layerMask';
import type { DocumentRect } from './layersInView';
import { composeStack, quantized, tileSources } from './layerStack';
import { paintBlend, psdBlend } from './psdBlend';
import { movePsdText } from './psdText';
import type { separateTexts } from './psdTextLayers';
import { cornersOf, embedsInPsd, matrixTo, smartObjectFiles, type PictureFile, type SmartContents, type SmartObject } from './smartObject';
import { layerTree, MAX_FOLDERS, parentKey, shownLayers, type ShownLayer } from './layerTree';
import { packTile, type TileData } from './tilePixels';
import { copyTiles, frameRows, intersect, layerRows, maskRows, packLayer, packMask, straighten, tileKeys, unionBounds } from './psdLayerRows';

/**
 * Exports the layer tree `nodes` as a layered Photoshop document of `region`. Without one, the canvas is that of the
 * Photoshop document the drawing was opened from (`options.source`), else the bounds of everything drawn. Folders,
 * masks, clipping, blend modes and Fill are written as they are. With `options.source`, everything Paint does not edit
 * goes back into the file: layer effects, adjustments and the document's own settings, and text, smart objects, shapes
 * and mask settings where the pixels or the mask are still the ones opened. Its layers keep pixels outside the canvas,
 * as they do with `options.keepsOutside`; they are cropped otherwise. What a frame clips to is written as its folder's
 * mask, or with `options.artboards` as an artboard. `options.texts` become type layers, whose pixels are those of the layer, and smart objects are ones in the file,
 * with their pictures from `options.pictures` or `source`; one whose contents were edited here holds a document with their
 * layers. A canvas over 30,000 pixels on a side
 * is written as PSB.
 *
 * The flattened image in the file shows the drawing. For a stack of ordinary layers it is what Photoshop composites
 * from them, with its byte opacity and `linearBlending`; Photoshop's application preference must match that setting
 * when recompositing the file. Otherwise, and where the codec cannot do that exactly, `options.compose` gives it, by
 * default Paint's own CPU compositor. The file also tells `readPsdFile` of `linearBlending`, until Photoshop saves it.
 *
 * `context` selects complete first-save creation; its caller-owned IDs and layer clocks follow `psdRecords`, hidden
 * and empty layers and folder ends included. Omission retains the codec's identity-only compatibility mode. Invalid
 * complete-mode operands throw PsdWriteError; supplied context is never replaced with legacy defaults.
 *
 * Reads, compresses and lets go of a few rows of a layer or mask at a time, so that only the flattened image is in memory
 * whole. A file over the 2 GB that a PSD may have is a PSB. Throws when there is nothing to export or the canvas
 * is larger than a PSB allows, and PsdExportCompositeError when there is no memory for that; others can be saved after it.
 */
export async function writePsdFile(
  nodes: readonly DocumentNode[],
  read: (data: TileData) => Promise<Uint8Array>,
  region?: DocumentRect,
  linearBlending = true,
  context?: PsdNewDocumentContext,
  options: {
    source?: PsdSource;
    /** Where the canvas of `source` has its top-left corner; by default at the drawing's origin. */
    corner?: { left: number; top: number };
    keepsOutside?: boolean;
    /** Writes the frames that are folders at the root as artboards. */
    artboards?: boolean;
    /** The text of layers that are to be type layers, by layer; see `separateTexts`. */
    texts?: ReadonlyMap<string, PsdText>;
    /** The files of smart objects; see the document's `pictures`. */
    pictures?: ReadonlyMap<string, PictureFile>;
    /** Gives the layers of a smart object's contents and the text of those; without it their text is written as pixels. */
    separate?: (nodes: readonly DocumentNode[]) => ReturnType<typeof separateTexts>;
    /** Premultiplied RGBA of the drawing in `rect`, at most {@link composeSide} pixels on a side, as the canvas shows it. */
    compose?: (rect: DocumentRect) => Promise<Uint8Array>;
  } = {}
): Promise<Blob> {
  try {
    return await writeDrawing(nodes, read, region, linearBlending, context, options);
  } catch (error) {
    if (isTooLarge(error) || (error instanceof PsdWriteError && isTooLarge(error.cause))) {
      throw new PsdExportCompositeError('AllocationFailed', tooLargeToSave, { cause: error });
    }

    throw error;
  }
}

async function writeDrawing(
  ...[nodes, read, region, linearBlending = true, context, options = {}]: Parameters<typeof writePsdFile>
): Promise<Blob> {
  const { source, corner = { left: 0, top: 0 }, texts = new Map<string, PsdText>() } = options;
  const records = psdRecords(nodes);
  const psdLayers: WrittenLayer[] = [];
  let canvas = region ?? (source && { ...corner, width: source.width, height: source.height });
  const crop = source || options.keepsOutside ? undefined : canvas;
  let drawing = canvas;

  for (const { node, end } of records) {
    if (node.kind === 'group') {
      psdLayers.push({ record: folderRecord(node, end) });
      continue;
    }

    const rows = layerRows(node.tiles, read);
    const drawn = await rows.bounds();
    const rect = crop ? intersect(drawn, crop) : drawn;
    if (!canvas) {
      drawing = unionBounds(drawing, texts.has(node.id) ? withLine(node, drawn) : drawn);
    }

    psdLayers.push({
      record: {
        ...noPixels,
        name: node.name,
        opacity: node.opacity,
        ...(node.fill === undefined ? {} : { fill: node.fill }),
        visible: node.visible,
        blend: psdBlend(node.blend),
        clipping: !!node.clipping,
        transparencyLocked: !!node.alphaLock
      },
      ...(rect && { drawn: { rows, rect } })
    });
  }

  canvas ??= drawing;
  if (!canvas || canvas.width < 1 || canvas.height < 1) {
    throw new Error('There is nothing to export yet.');
  }

  const ordinary = !texts.size && records.every(({ node }) => isOrdinary(node));
  const decorations: PsdLayerDecoration[] = [];
  const masks: Awaited<ReturnType<typeof decoration>>['mask'][] = [];
  const embedded = new Map<string, PsdEmbeddedFile>();
  const files = smartObjectFiles({ pictures: options.pictures ?? new Map(), psdSource: source }, async (tile) => (tile instanceof Uint8Array ? tile : read(tile)));
  if (!ordinary) {
    for (const { node, end } of records) {
      if (end) {
        decorations.push({ section: 'folderEnd' });
        continue;
      }

      // Text of the opened document that did not move comes back as Photoshop saved it.
      const text = texts.get(node.id) ?? (node.psd?.placed && node.psd.text);
      const smartObject = node.kind === 'group' ? undefined : node.smartObject;
      if (smartObject && !smartObject.linked && !embedded.has(smartObject.file)) {
        embedded.set(smartObject.file, await embeddable(smartObject, files, read, options));
      }

      const { decoration: own, mask } = await decoration(node, canvas, read, options.artboards && node.parentId === undefined);
      masks[decorations.length] = mask;
      decorations.push({
        ...own,
        ...(smartObject ? { smartObject: placedIn(canvas, smartObject) } : {}),
        ...(text ? { text: movePsdText(text, [1, 0, 0, 1, -canvas.left, -canvas.top]) } : {})
      });
    }
  }

  const composite = allocatePixels(canvas);
  if (
    !(
      ordinary &&
      (await compositeOrdinary(psdLayers, canvas, composite, linearBlending, context))
    )
  ) {
    await composeCanvas(composite, canvas, options.compose ?? cpuComposer(nodes, read, linearBlending));
  }

  const sourceBytes = source && !ordinary ? await joinBytes(source.pieces, source.length, async (piece) => (piece instanceof Uint8Array ? piece : read(piece))) : undefined;
  const sameCanvas =
    !!source &&
    canvas.left === corner.left &&
    canvas.top === corner.top &&
    canvas.width === source.width &&
    canvas.height === source.height;
  const packed: (Awaited<ReturnType<typeof packLayer>> | undefined)[] = [];
  for (const [index, { drawn }] of psdLayers.entries()) {
    packed.push(drawn && (await packLayer(drawn.rows, drawn.rect, canvas, !!records[index]!.node.psd)));
  }

  const flat = await writePsd({ width: canvas.width, height: canvas.height, layers: psdLayers.map(({ record }) => record) }, composite, context);
  const { psb, pieces } = await assemblePsd(
    flat, packed.map((layer) => layer?.layer),
    ordinary ? undefined : { decorations, sameCanvas, files: [...embedded.values()], ...(sourceBytes && { source: sourceBytes }) }
  );
  const parts = pieces.flatMap((piece): BlobPart[] => {
    if (piece instanceof Uint8Array) {
      return [piece as Uint8Array<ArrayBuffer>];
    }

    return piece.mask === undefined ? packed[piece.layer]!.streams(psb) : masks[piece.mask]!(psb);
  });
  return markPsdBlending(new Blob(parts, { type: 'image/vnd.adobe.photoshop' }), linearBlending);
}

/** A record of the file, and what a layer draws where, on the drawing. */
type WrittenLayer = { record: PsdLayer; drawn?: { rows: ReturnType<typeof layerRows>; rect: DocumentRect } };

/** A record without pixels, or whose pixels are written apart. */
const noPixels = { left: 0, top: 0, width: 0, height: 0, pixels: new Uint8Array() };

/** `drawn` with the line around the letters of a text layer, which is an effect in the file and no pixels. */
function withLine({ effects = [] }: Layer, drawn: DocumentRect | undefined): DocumentRect | undefined {
  const reach = Math.max(0, ...effects.map((effect) => (effect.kind === 'stroke' && !effect.hidden ? Math.ceil(effect.position === 'center' ? effect.size / 2 : effect.size) : 0)));
  return drawn && { left: drawn.left - reach, top: drawn.top - reach, width: drawn.width + 2 * reach, height: drawn.height + 2 * reach };
}

/**
 * `nodes`, a tree, for `options.artboards` of {@link writePsdFile}: its frames at the root hide what is outside of them.
 * An artboard has no opacity of its own, so a frame that has one, or a blend mode, effects or a mask, holds a folder
 * with them.
 */
export function artboardNodes(nodes: readonly DocumentNode[]): DocumentNode[] {
  return nodes.flatMap((node): DocumentNode[] => {
    if (node.kind !== 'group' || !node.frame || node.parentId !== undefined) {
      return [node];
    }

    const { frame: own, psd, ...folder } = node;
    const frame = { ...own, clips: true };
    if (['normal', 'pass-through'].includes(node.blend) && node.opacity === 1 && (node.fill ?? 1) === 1 && !node.mask && !node.effects?.length) {
      return [{ ...node, frame }];
    }

    // What the artboard has in the opened document stays its own, but for the effects, which the folder has now.
    const origin = own.artboard && psd ? { psd, effects: [] } : {};
    const board: LayerGroup = { kind: 'group', id: `${node.id}:artboard`, name: node.name, visible: node.visible, opacity: 1, blend: 'normal', ...origin, frame };
    // Its coverage of effects is known by the id it has in the drawing.
    return [{ ...folder, ...(own.artboard || !psd ? {} : { psd }), visible: true, parentId: board.id }, board];
  });
}

/** Whether `nodes` are, or were added to, those of a document with artboards. */
export function hasArtboards(nodes: readonly DocumentNode[]) {
  return nodes.some((node) => node.kind === 'group' && node.frame?.artboard && node.parentId === undefined);
}

/** The longest side of an area `writePsdFile` asks its `compose` for. */
export const composeSide = 2048;

/**
 * The records a Photoshop document gets for `nodes`, bottom first: one for each layer, and for a folder two around its
 * contents, its `end` below them and its own above.
 */
export function psdRecords(nodes: readonly DocumentNode[]): { node: DocumentNode; end: boolean }[] {
  const { children } = layerTree(nodes);
  const records: { node: DocumentNode; end: boolean }[] = [];
  const write = (key: string) => {
    for (const node of children.get(key)!) {
      if (node.kind === 'group') {
        records.push({ node, end: true });
        write(node.id);
      }

      records.push({ node, end: false });
    }
  };
  write(parentKey(undefined));
  return records;
}

/** A folder's own record of the flat document, or its end marker: neither has pixels. */
function folderRecord(folder: LayerGroup, end: boolean): PsdLayer {
  const empty = { ...noPixels, clipping: false, transparencyLocked: false };
  if (end) {
    return { ...empty, name: '</Layer group>', opacity: 1, visible: true, blend: 'normal' };
  }

  return {
    ...empty,
    name: folder.name,
    opacity: folder.opacity,
    ...(folder.fill === undefined ? {} : { fill: folder.fill }),
    visible: folder.visible,
    blend: folder.blend === 'pass-through' ? 'normal' : psdBlend(folder.blend)
  };
}

/** Whether a flat document says all there is about `node`. */
function isOrdinary(node: DocumentNode) {
  return node.kind !== 'group' && !node.mask && !node.adjustment && !node.alphaFills && !node.clipsApart && !node.effects?.length && !node.psd && !node.smartObject;
}

/** What `node`'s record has beyond the flat document's: its folder, mask and further blending, relative to `canvas`. With `artboards` a frame is one. */
async function decoration(
  node: DocumentNode,
  canvas: DocumentRect,
  read: (data: TileData) => Promise<Uint8Array>,
  artboards = false
): Promise<{ decoration: PsdLayerDecoration; mask?: Awaited<ReturnType<typeof packMask>>['stream'] }> {
  const own = node.mask && (await maskRows(node.mask, canvas, read));
  const board = artboards && node.kind === 'group' ? node.frame : undefined;
  const frame = !board && node.kind === 'group' && frameClip(node.frame) ? node.frame : undefined;
  const covered = frame ? frameRows(intersect(frame, canvas) ?? { ...canvas, width: 0, height: 0 }, own) : own;
  const packed = covered && (await packMask(covered, canvas, !!node.psd));
  const decoration = {
    ...(node.kind === 'group' ? { section: 'openFolder' as const, passThrough: node.blend === 'pass-through' } : {}),
    ...(board ? { artboard: { left: board.left - canvas.left, top: board.top - canvas.top, width: board.width, height: board.height, ...(board.background && { background: board.background }) } } : {}),
    clipsApart: !!node.clipsApart,
    alphaFills: !!node.alphaFills,
    ...(packed ? { packedMask: packed.mask } : {}),
    ...(node.kind !== 'group' && node.adjustmentSettings ? { settings: node.adjustmentSettings } : {}),
    ...(node.effects ? { effects: node.effects.map(toPsdEffect) } : {}),
    ...(node.psd ? { record: node.psd.record } : {}),
    // What made the pixels in the opened document is known as long as it still does.
    ...(node.kind !== 'group' && node.psd && !node.psd.content ? { rasterized: true } : {})
  };
  return { decoration, ...(packed && { mask: packed.stream }) };
}

/** `smartObject` as a file has it whose canvas is `canvas`. */
function placedIn(canvas: DocumentRect, { file, linked, ...picture }: SmartObject): PsdLayerDecoration['smartObject'] {
  const quad = cornersOf(picture).map((value, index) => value - (index % 2 ? canvas.top : canvas.left)) as ReturnType<typeof cornersOf>;
  return { file: linked ? file : contentId(file), width: picture.width, height: picture.height, quad };
}

/**
 * The file of `smartObject` for a Photoshop document: a document with the layers of its contents, where they were edited
 * here, and its own otherwise, as a PNG where those do not hold its format.
 */
async function embeddable(
  smartObject: SmartObject, files: ReturnType<typeof smartObjectFiles>, read: Parameters<typeof writePsdFile>[1],
  options: NonNullable<Parameters<typeof writePsdFile>[5]>
): Promise<PsdEmbeddedFile> {
  const contents = options.pictures?.get(smartObject.file)?.contents;
  if (contents) {
    return { id: contentId(smartObject.file), name: `${contents.name}.psd`, bytes: await writeContents(contents, await files.open(smartObject), read, options) };
  }

  const { name, type, bytes } = await files.bytes(smartObject);
  const id = contentId(smartObject.file);
  const title = name || 'Picture';
  if (embedsInPsd(bytes)) {
    const ending = { 0x89: '.png', 0xff: '.jpg' }[bytes[0]!] ?? '.psd';
    return { id, name: /\.(?:png|jpe?g|ps[bd])$/i.test(title) ? title : title + ending, bytes };
  }

  const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  bitmap.close();
  const png = await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
  return { id, name: `${title.replace(/\.\w+$/, '')}.png`, bytes: new Uint8Array(png) };
}

/** `contents` as a Photoshop document, which look like `picture`. */
async function writeContents(
  { nodes, width, height, linearBlending, psdSource }: SmartContents, picture: ImageBitmap, read: Parameters<typeof writePsdFile>[1],
  { pictures, separate }: NonNullable<Parameters<typeof writePsdFile>[5]>
) {
  const [root, ...others] = nodes.filter(({ parentId }) => parentId === undefined);
  const artboards = hasArtboards(nodes);
  // The frame that is the canvas of the contents is that of the file.
  const layers = artboards ? artboardNodes(nodes) : root?.kind === 'group' && root.frame && !others.length ? frameContents(nodes, root.id) : nodes;
  const { nodes: separated, texts } = separate?.(layers) ?? { nodes: layers };
  const canvas = new OffscreenCanvas(1, 1);
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  try {
    const file = await writePsdFile(separated, read, { left: 0, top: 0, width, height }, linearBlending, undefined, {
      ...(psdSource && { source: psdSource }), ...(texts && { texts }), ...(pictures && { pictures }), ...(separate && { separate }),
      keepsOutside: true, artboards,
      async compose(rect) {
        canvas.width = rect.width;
        canvas.height = rect.height;
        context.drawImage(picture, -rect.left, -rect.top);
        const pixels = context.getImageData(0, 0, rect.width, rect.height).data;
        for (let at = 0; at < pixels.length; at += 4) {
          const alpha = pixels[at + 3]!;
          for (let channel = at; alpha < 255 && channel < at + 3; channel++) {
            pixels[channel] = (pixels[channel]! * alpha) / 255;
          }
        }

        return new Uint8Array(pixels.buffer);
      }
    });
    return new Uint8Array(await file.arrayBuffer());
  } finally {
    picture.close();
  }
}

/** The UUID that a Photoshop document names a file of the drawing with, whose id is that or a SHA-256 digest. */
function contentId(file: string) {
  return file.replaceAll('-', '').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5');
}

/** Fills straight RGBA `composite` of `canvas` with what `compose` gives for its parts. */
async function composeCanvas(
  composite: Uint8Array,
  canvas: DocumentRect,
  compose: (rect: DocumentRect) => Promise<Uint8Array>
) {
  for (let y = 0; y < canvas.height; y += composeSide) {
    for (let x = 0; x < canvas.width; x += composeSide) {
      const width = Math.min(composeSide, canvas.width - x);
      const height = Math.min(composeSide, canvas.height - y);
      const part = await compose({ left: canvas.left + x, top: canvas.top + y, width, height });
      for (let row = 0; row < height; row++) {
        for (let column = 0; column < width; column++) {
          straighten(part, (row * width + column) * 4, composite, ((y + row) * canvas.width + x + column) * 4);
        }
      }
    }
  }
}

/** Composites `nodes` tile by tile on the CPU, as the canvas shows them. */
function cpuComposer(nodes: readonly DocumentNode[], read: (data: TileData) => Promise<Uint8Array>, linear: boolean) {
  const load = async (data: TileData) => (data instanceof Uint8Array ? data : await read(data));
  let shown: Promise<readonly ShownLayer[]> | undefined;
  return async (rect: DocumentRect) => {
    shown ??= createEffectCoverage(read)
      .update(nodes, linear)
      .then(({ coverage }) => shownLayers(nodes, coverage));
    const layers = await shown;
    const out = new Uint8Array(rect.width * rect.height * 4);
    for (const key of tileKeys(rect)) {
      const { read: pixels, readMask } = tileSources(key, load);
      const [x, y] = key.split(',').map(Number) as [number, number];
      const origin = { x: x * TILE_SIZE, y: y * TILE_SIZE };
      const image = await composeStack(layers, TILE_SIZE * TILE_SIZE, pixels, linear, undefined, readMask, undefined, {
        origin
      });
      const tile = quantized(image);
      copyTiles(new Map([[key, tile]]), rect, (_tile, from, to) => {
        out.set(tile.subarray(from * 4, from * 4 + 4), to * 4);
      });
    }

    return out;
  };
}

/** Whether `file`, a Photoshop document, is a PSB, the format for what a PSD is too small for. */
export async function isPsb(file: Blob) {
  return new DataView(await file.slice(4, 6).arrayBuffer()).getUint16(0) === 2;
}

/** Whether `file` starts with the Photoshop signature. */
export async function isPsdFile(file: Blob) {
  const signature = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return String.fromCharCode(...signature) === '8BPS';
}

/**
 * Reads a Photoshop document as a drawing: a frame named after the file that is its canvas, the top-left corner at the
 * document origin, with its layers and folders, their masks and blending, the top layer active, and a camera that fits the
 * canvas into `view`. A document with artboards has a frame for each of them instead of one for the canvas. Adjustment layers recolor what is below them; text, smart objects, shapes and fills show as
 * Photoshop last drew them. What the canvas does not show is named in each node's `psd`, and `psdSource` keeps it for
 * `writePsdFile`. `capture` stores each tile, as for `readPaintFile`, and `onLayer` gets every layer that has some, with
 * these unpacked, before the next is cut. `onPicture` gets the flattened image that the document was
 * saved with before any layer is read, if there is a real one. Throws `openPsdLayers`' errors for documents it cannot
 * open, and for one too large for the codec's memory, and for more layers or folders than a drawing holds.
 */
export async function readPsdFile(
  file: Blob,
  view: ViewSize,
  capture: (pixels: Uint8Array) => Promise<TileData> = async (pixels) => pixels,
  allocateId: () => string = () => crypto.randomUUID(),
  onLayer?: (layer: Pick<Layer, 'id' | 'tiles'>, pixels: ReadonlyMap<string, Uint8Array>) => Promise<void>,
  onPicture?: (picture: SavedPicture) => Promise<void>
): Promise<{
  /** The layer tree in canonical order. */
  nodes: DocumentNode[];
  /** The size of the document's canvas. */
  canvas: { width: number; height: number };
  layers: Layer[];
  activeId: string;
  camera: Camera;
  features: Record<string, unknown>;
  linearBlending: boolean;
  psdSource?: PsdSource;
  psdOpened: PsdOpened;
}> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const picture = onPicture && (await savedPicture(bytes, view, allocateId));
  if (picture) {
    await onPicture(picture);
  }

  const reading = await openPsdLayers(bytes).catch(tooLarge);
  try {
    return await readDrawing(reading, file, view, capture, allocateId, onLayer);
  } catch (error) {
    return tooLarge(error);
  } finally {
    reading.close();
  }
}

/** Says of a file that the codec has no memory for what a person can do about it; other errors go on as they are. */
function tooLarge(error: unknown): never {
  if (isTooLarge(error)) {
    throw new Error('This Photoshop document is too large to open here. It may open after it is saved with fewer or smaller layers.', { cause: error });
  }

  throw error;
}

/** Whether the codec had no memory for what it was asked, after which it goes on with other files. */
function isTooLarge(error: unknown) {
  return error instanceof Error && error.name === 'PsdAllocationError';
}

/** The drawing of `readPsdFile`, whose layers are read, cut and stored one after another. */
async function readDrawing(
  reading: Awaited<ReturnType<typeof openPsdLayers>>, file: Blob, view: ViewSize, capture: (pixels: Uint8Array) => Promise<TileData>,
  allocateId: () => string, onLayer: Parameters<typeof readPsdFile>[4]
): ReturnType<typeof readPsdFile> {
  const psd = reading.outline;
  const count = psd.nodes.filter(({ group }) => !group).length;
  if (count > MAX_LAYERS || psd.nodes.length - count > MAX_FOLDERS) {
    throw new Error(
      `This file has ${count} layers and ${psd.nodes.length - count} folders. A drawing holds at most ${MAX_LAYERS} and ${MAX_FOLDERS}.`
    );
  }

  const ids = psd.nodes.map(allocateId);
  const { width, height, depth, mode } = psd;
  const psdCorner = { left: 0, top: 0 };
  const frame: LayerGroup | undefined = psd.nodes.some(({ artboard }) => artboard) ? undefined : {
    kind: 'group',
    id: allocateId(),
    name: (file instanceof File && file.name.replace(/\.[^.]+$/, '').slice(0, 200)) || 'Canvas',
    visible: true,
    opacity: 1,
    blend: 'normal',
    frame: { left: 0, top: 0, width, height, clips: true, psdCorner }
  };
  const artboardFrame = ({ left, top, width, height, background }: NonNullable<PsdLayerNode['artboard']>): LayerFrame => ({
    left, top, width, height, clips: true, psdCorner, artboard: true, ...(background && { background })
  });
  const contents: { mask?: LayerMask; tiles: Map<string, TileData> }[] = [];
  for (const [index, { group }] of psd.nodes.entries()) {
    const { left, top, width, height, pixels, mask: coverage } = reading.contents(index);
    const mask = coverage && (await readMask(coverage, allocateId(), capture));
    const tiles = new Map<string, TileData>();
    contents.push({ tiles, ...(mask && { mask }) });
    if (group) {
      continue;
    }

    const cut = imageTiles(new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, pixels.length), width, height, left, top);
    for (const [key, tile] of cut) {
      tiles.set(key, await capture(packTile(tile)));
    }

    if (cut.size) {
      await onLayer?.({ id: ids[index]!, tiles }, cut);
    }
  }

  const psdSource = reading.source();
  const nodes: DocumentNode[] = [];
  for (const [index, source] of psd.nodes.entries()) {
    const parentId = source.parent === undefined ? frame?.id : ids[source.parent]!;
    const { mask, tiles } = contents[index]!;
    // Without the source an adjustment has no settings to show or save: it opens as an empty layer.
    const adjustment =
      source.content === 'adjustment' && psdSource && source.record !== undefined
        ? await readTable(psdSource, source.record)
        : undefined;
    const origin = psdOrigin(source, adjustment === noChange);
    const common = {
      id: ids[index]!,
      ...(parentId === undefined ? {} : { parentId }),
      name: source.name.slice(0, 200) || (source.group ? `Group ${index + 1}` : `Layer ${index + 1}`),
      visible: source.visible,
      opacity: source.opacity,
      ...(source.fill < 1 ? { fill: source.fill } : {}),
      ...(source.clipsApart ? { clipsApart: true as const } : {}),
      ...(source.alphaFills ? { alphaFills: true as const } : {}),
      ...(source.drawnEffects.length ? { effects: source.drawnEffects.map(fromPsdEffect) } : {}),
      ...(origin ? { psd: origin } : {}),
      ...(mask ? { mask } : {})
    };
    if (source.group) {
      nodes.push({
        ...common,
        ...(source.artboard ? { frame: artboardFrame(source.artboard) } : {}),
        kind: 'group',
        blend: source.blend === 'passThrough' ? 'pass-through' : paintBlend(source.blend)
      });
      continue;
    }

    nodes.push({
      ...common,
      blend: paintBlend(source.blend),
      ...(source.transparencyLocked ? { alphaLock: true } : {}),
      ...(source.clipping ? { clipping: true } : {}),
      ...(source.smartObject && psdSource ? { smartObject: linkedObject(source.smartObject) } : {}),
      ...(adjustment ? { adjustment, ...(source.settings ? { adjustmentSettings: source.settings } : {}) } : {}),
      tiles
    });
  }

  const layers = nodes.filter((node): node is Layer => node.kind !== 'group');
  if (frame) {
    nodes.push(frame);
  }

  return {
    nodes,
    canvas: { width, height },
    layers,
    activeId: (layers.findLast((layer) => !layer.adjustment) ?? layers.at(-1)!).id,
    camera: fittingCamera(width, height, view),
    features: {},
    // Photoshop blends in encoded sRGB unless its color settings say otherwise, which its files do not record.
    linearBlending: psd.linearBlending ?? false,
    psdOpened: {
      ...(depth > 8 ? { depth } : {}),
      ...(mode === 3 ? {} : { mode: colorModes[mode] ?? 'another color mode' }),
      notShown: nodes.filter(({ psd }) => psd?.effects || psd?.hidden).length,
      flattened: psdSource ? 0 : psd.nodes.filter(({ content, undrawnEffects }) => content !== 'pixels' || undrawnEffects.length).length
    },
    ...(psdSource ? { psdSource: { width, height, length: psdSource.length, pieces: await Promise.all(cutBytes(psdSource).map(capture)) } } : {})
  };
}

/** The flattened image of a Photoshop document as a drawing, and the camera that the document opens with. */
export type SavedPicture = { nodes: DocumentNode[]; camera: Camera };

async function savedPicture(bytes: Uint8Array, view: ViewSize, allocateId: () => string): Promise<SavedPicture | undefined> {
  const picture = await psdSavedPicture(bytes).catch((error: unknown) => {
    if (isTooLarge(error)) {
      // Its reading tells whether there is memory for the document itself.
      return undefined;
    }

    throw error;
  });
  if (!picture) {
    return undefined;
  }

  const { width, height, pixels } = picture;
  const [id, parentId] = [allocateId(), allocateId()];
  const tiles = new Map<string, TileData>();
  for (const [key, tile] of imageTiles(new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, pixels.length), width, height, 0, 0)) {
    tiles.set(key, packTile(tile));
  }

  const common = { name: 'Picture', visible: true, opacity: 1, blend: 'normal' } as const;
  return {
    nodes: [{ ...common, id, parentId, tiles }, { ...common, id: parentId, kind: 'group', frame: { left: 0, top: 0, width, height, clips: true } }],
    camera: fittingCamera(width, height, view)
  };
}

/** The camera that shows a canvas of `width` by `height` whole in `view`, not larger than life. */
function fittingCamera(width: number, height: number, view: ViewSize): Camera {
  const zoom = Math.max(0.05, Math.min(1, (0.9 * view.width) / width, (0.9 * view.height) / height));
  return { x: width / 2, y: height / 2, zoom, angle: 0, mirrored: false };
}

/** A smart object of an opened document, whose source keeps its file. */
function linkedObject({ file, width, height, quad }: NonNullable<PsdLayerNode['smartObject']>): SmartObject {
  const [wide, high] = [Math.max(1, Math.round(width)), Math.max(1, Math.round(height))];
  return { file, linked: true, width: wide, height: high, matrix: matrixTo(wide, high, quad) };
}

/** What opening a Photoshop document changed or left out, to tell the user. */
export type PsdOpened = {
  /** Bits per channel of the file when they were more than the drawing's 8. */
  depth?: number;
  /** The file's color mode when it was not RGB. */
  mode?: string;
  /** Layers and folders with effects or settings the canvas does not show; a saved PSD keeps them. */
  notShown: number;
  /** Text, adjustments and other special layers that are plain pixels now, for color modes that cannot keep them. */
  flattened: number;
};

const colorModes: Record<number, string> = {
  0: 'Bitmap',
  1: 'Grayscale',
  2: 'Indexed Color',
  4: 'CMYK',
  7: 'Multichannel',
  8: 'Duotone',
  9: 'Lab'
};

/** The mask of a node of the file as a mask of the drawing. */
async function readMask(
  source: PsdNodeMask,
  id: string,
  capture: (pixels: Uint8Array) => Promise<TileData>
): Promise<LayerMask> {
  const { left, top, width, height, pixels, outside, enabled, linked } = source;
  const tiles = new Map<string, TileData>();
  for (const key of tileKeys({ left, top, width, height })) {
    const [tx, ty] = key.split(',').map(Number) as [number, number];
    const coverage = new Uint8Array(MASK_TILE_PIXELS).fill(outside);
    for (let y = Math.max(top, ty * TILE_SIZE); y < Math.min(top + height, (ty + 1) * TILE_SIZE); y++) {
      const from = Math.max(left, tx * TILE_SIZE);
      const to = Math.min(left + width, (tx + 1) * TILE_SIZE);
      const row = (y - top) * width - left;
      coverage.set(pixels.subarray(row + from, row + to), (y - ty * TILE_SIZE) * TILE_SIZE + from - tx * TILE_SIZE);
    }

    const tile = coverageTile(coverage, outside);
    if (tile) {
      tiles.set(key, await capture(tile));
    }
  }

  return { id, outside, enabled, linked, inverted: false, tiles };
}

/** The colors of adjustment layer `record` of a source; {@link noChange} for one the codec cannot render. */
async function readTable(source: Uint8Array, record: number): Promise<ColorTable> {
  const table = await psdAdjustmentTable(source, record);
  if (!table) {
    return noChange;
  }

  return { ramp: table.ramp, ...(table.separable ? {} : { cube: { side: table.side, colors: table.cube } }) };
}

/** The table of an adjustment that leaves every color as it is. */
const noChange: ColorTable = {
  ramp: Uint8Array.from({ length: 256 * 4 }, (_, index) => (index % 4 === 3 ? 255 : index >> 2))
};

/** What a node of the file is beyond a painted layer; nothing for a file without a source to put it back from. */
function psdOrigin(node: PsdLayersOutline['nodes'][number], unknownAdjustment: boolean): PsdOrigin | undefined {
  if (node.record === undefined) {
    return undefined;
  }

  const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  const hidden = [
    ...node.hidden.map(kebab), ...(unknownAdjustment ? ['adjustment'] : [])
  ] as NonNullable<
    PsdOrigin['hidden']
  >;
  return {
    record: node.record,
    ...(node.content === 'pixels' ? {} : { content: kebab(node.content) as PsdOrigin['content'] }),
    ...(node.text ? { text: node.text } : {}),
    ...(node.label ? { label: node.label } : {}),
    ...(node.undrawnEffects.length ? { effects: node.undrawnEffects } : {}),
    ...(hidden.length ? { hidden } : {})
  };
}

/** Refuses an export whose serialized layers cannot produce an exact, full-canvas Photoshop composite. */
export class PsdExportCompositeError extends Error {
  readonly name = 'PsdExportCompositeError';

  /** Preserves allocation and renderer diagnostics as the cause of failures. */
  constructor(
    readonly code: 'OpenFailed' | 'RenderFailed' | 'Approximation' | 'Dimensions' | 'AllocationFailed',
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
  }
}

/**
 * Fills `composite` with Photoshop's own composite of a flat `document`. Returns false where the codec cannot make it
 * exactly, leaving `composite` empty.
 */
async function compositeOrdinary(
  ...[layers, canvas, composite, ...rest]: Parameters<typeof renderComposite>
): Promise<boolean> {
  try {
    await renderComposite(layers, canvas, composite, ...rest);
    return true;
  } catch (error) {
    if (error instanceof PsdExportCompositeError && (error.code === 'RenderFailed' || error.code === 'Approximation')) {
      composite.fill(0);
      return false;
    }

    throw error;
  }
}

/**
 * Paint exports flat raster layers with pixel-local blends. Slicing every layer at the same rows preserves
 * clipping order and opacity while keeping the provisional PSD and its decoded channels out of the final write.
 * Each band borrows contiguous rows from both the layer buffers and the still-empty part of the composite.
 */
async function renderComposite(
  layers: readonly WrittenLayer[],
  canvas: DocumentRect,
  composite: Uint8Array,
  linearBlending: boolean,
  context?: PsdNewDocumentContext
): Promise<void> {
  const { width, height } = canvas;
  const across = layers.reduce((sum, { drawn }) => sum + (drawn ? drawn.rect.width : 0), 0);
  const most = Math.min(compositeTileSize, Math.max(1, Math.floor(compositeBandBytes / (across * 4 || 1))));
  for (let top = 0; top < height; top += most) {
    const rows = Math.min(most, height - top);
    const band: PsdDocument = { width, height: rows, layers: [] };
    for (const layer of layers) {
      band.layers.push(await layerIn(layer, { left: canvas.left, top: canvas.top + top, width, height: rows }));
    }

    const pixels = band.layers.reduce((sum, layer) => sum + layer.pixels.byteLength, 0);
    const target = composite.subarray(top * width * 4, (top + rows) * width * 4);
    const file = await writePsd(band, target, context);
    const budget = compositeBudget(file.byteLength, composite.byteLength + pixels, width);
    const opened = await openPsd(file, budget);
    if (!opened.ok) {
      throw new PsdExportCompositeError('OpenFailed', opened.error.message, { cause: opened.error });
    }

    try {
      for (let left = 0; left < width; left += compositeTileSize) {
        const rectangle = { left, top: 0, width: Math.min(compositeTileSize, width - left), height: rows };
        copyCompositeTile(opened.value, target, width, rectangle, linearBlending, budget);
      }
    } finally {
      opened.value.close();
    }
  }
}

/** The record of a layer with its pixels in a `band` of the canvas; empty and hidden layers keep their place in the stack. */
async function layerIn({ record, drawn }: WrittenLayer, band: DocumentRect): Promise<PsdLayer> {
  const rows = drawn && intersect(drawn.rect, { ...drawn.rect, top: band.top, height: band.height });
  if (!drawn || !rows) {
    return record;
  }

  const { left, top, width, height } = rows;
  return { ...record, left: left - band.left, top: top - band.top, width, height, pixels: await drawn.rows.pixels(rows) };
}

const tooLargeToSave = 'This drawing is too large to save as a PSD. Save a frame of it, or make its canvas smaller.';

/** Allocates straight RGBA storage, refusing sizes the WASM32 writer cannot address. */
function allocatePixels({ width, height }: DocumentRect): Uint8Array {
  const bytes = width * height * 4;
  try {
    if (!Number.isSafeInteger(bytes) || bytes > 0x7fffffff) {
      throw new RangeError('The straight RGBA buffer exceeds the WASM32 writer limit of 2 GiB.');
    }

    return new Uint8Array(bytes);
  } catch (cause) {
    throw new PsdExportCompositeError('AllocationFailed', tooLargeToSave, { cause });
  }
}

/**
 * Admits compressed source storage plus caller-owned canvas/layers and bounded tile scratch. Opening counts both
 * input copies; four file lengths also cover the parsed channels and render-time host input. Scratch follows the
 * viewer's conservative accounting for a flat RGB8 stack: eight work canvases at 128 bytes per pixel,
 * 16 bytes per output pixel and a full-width channel row at 64 bytes per pixel. Export writes raster layers
 * without groups, masks or effects, so no full-support dependencies or group canvases are needed.
 * 512² tiles keep even this estimate below the previous 1024² scratch allowance, without raising limits.
 * Admission stays within WASM32's 4 GiB address space. Larger source documents still fail with the viewer's typed
 * budget/allocation cause rather than disabling limits.
 */
function compositeBudget(sourceBytes: number, retainedBytes: number, width: number): PsdBudgetOptions {
  const scratchBytes = compositeTileSize ** 2 * (128 * 8 + 16) + width * 64 + 196_608;
  return {
    allocationBytes: Math.max(128 * 1024 * 1024, sourceBytes),
    liveBytes: Math.min(0xffffffff, retainedBytes + sourceBytes * 4 + scratchBytes),
    retainedBytes
  };
}

/** Copies one exact straight-RGBA region; the region API frees its WASM scratch before returning owned pixels. */
function copyCompositeTile(
  document: PsdViewerDocument,
  composite: Uint8Array,
  canvasWidth: number,
  rectangle: DocumentRect,
  linearBlending: boolean,
  budget: PsdBudgetOptions
): void {
  const rendered = document.renderRegion(rectangle, {
    linearBlending,
    approximate: false,
    textGamma: 1.45,
    vectorPaths: false,
    typeLayers: false,
    smartObjects: null,
    maxWorkPixels: compositeTileSize * compositeTileSize,
    budget
  });
  if (!rendered.ok) {
    throw new PsdExportCompositeError('RenderFailed', rendered.error.message, { cause: rendered.error });
  }

  const tile = rendered.value;
  if (tile.approximations.length || !tile.exactToLayerRender || tile.source !== 'layers') {
    throw new PsdExportCompositeError('Approximation', tile.approximations.join('; ') || 'The PSD tile is not exact.');
  }

  if (
    tile.left !== rectangle.left ||
    tile.top !== rectangle.top ||
    tile.width !== rectangle.width ||
    tile.height !== rectangle.height ||
    tile.step !== 1 ||
    tile.pixels.length !== tile.width * tile.height * 4
  ) {
    throw new PsdExportCompositeError('Dimensions', 'The PSD composite tile does not match the requested rectangle.');
  }

  for (let y = 0; y < tile.height; y++) {
    composite.set(
      tile.pixels.subarray(y * tile.width * 4, (y + 1) * tile.width * 4),
      ((tile.top + y) * canvasWidth + tile.left) * 4
    );
  }
}

/** Bounds render scratch independently of the canvas area. */
const compositeTileSize = 512;

/** Pixels of all layers together that are composited at once: with many layers a band of the canvas has fewer rows. */
const compositeBandBytes = 256 * 1024 * 1024;

