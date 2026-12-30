import { attempt } from '../asyncResult';
import { cameraAround, cameraWithin, pictureFile, sizedAs, smartObjectFiles, type SmartContents, type SmartObject } from '../smartObject';
import { replacedTiles, smartObjectTiles } from '../smartObjectPixels';
import { defaultCamera, type Camera } from '../camera';
import type { DocumentNode, Layer, LayerContent, TileChange } from '../document';
import { bitmapTiles } from '../imageTiles';
import { isPsdFile, readPsdFile } from '../psdFile';
import { emptySelection } from '../selectionMask';
import { publishCommit, reportedFeatures } from './drawingState';
import { reset } from './editService';
import { finishOwnEffects, type CoverageRuntime } from './effectService';
import { regionComposer } from './ioService';
import { dirtyDocumentLayers } from './receiptDocument';
import { requireStore, type RuntimeState } from './runtimeState';
import { changeSelection } from './selectionService';
import { beginImport, endImport, stage } from './storageService';
import type { EditTransaction } from './transactions';
import { takeSurround } from './viewportService';

type ContentsRuntime = CoverageRuntime & Pick<
  RuntimeState,
  'allocateId' | 'clock' | 'enqueue' | 'failure' | 'modules' | 'post' | 'selection' | 'strokeLayers' | 'transactions'
>;

/**
 * Makes the contents of the smart object on layer `id` the drawing that is worked on, until `closeContents`: the layers
 * they were made of here, those of a Photoshop document, or the picture as one layer. The view shows them where they lie
 * in the drawing around them, unless the object is stretched, skewed or in perspective: then it shows them upright, as
 * large as they are there. No step of the drawing.
 */
export async function openContents(runtime: ContentsRuntime, { id }: { id: string }, op: EditTransaction) {
  const { document, transactions, view } = runtime;
  await transactions.interrupt('replace-drawing');
  const layer = document.node(id);
  const object = layer?.kind === 'group' ? undefined : layer?.smartObject;
  if (!object) {
    throw new Error('This layer is no smart object.');
  }

  beginImport(runtime);
  try {
    const contents = (object.linked ? undefined : document.pictures.get(object.file)?.contents) ?? (await unpacked(runtime, object));
    await requireStore(runtime).flush();
    await show(runtime, op, () => {
      const around = view.camera;
      document.enter(id, contents, around);
      view.shadesAround = true;
      const place = document.openObject!;
      return cameraWithin(around, place) ?? uprightCamera(around, place);
    });
  } finally {
    endImport(runtime);
  }
}

/**
 * Goes back to the drawing around the open contents. Where they changed, every smart object with that file shows them as
 * they are now, as one step of the drawing. Throws, leaving them open, when the drawing cannot hold what became of them.
 */
export async function closeContents(runtime: ContentsRuntime, op: EditTransaction) {
  const { document, transactions, view } = runtime;
  await transactions.interrupt('replace-drawing');
  const place = document.openObject;
  if (!place) {
    throw new Error('No contents of a smart object are open.');
  }

  const shown = document.contentsChanged ? await redrawn(runtime) : undefined;
  await show(runtime, op, () => {
    const { contents, open, undo } = document.leave();
    if (shown) {
      try {
        document.keepPictures(new Map([[shown.id, { ...shown.file, contents }]]));
        document.commit(shown.changes, undefined, shown.objects);
      } catch (error) {
        undo();
        throw error;
      }
    }

    return cameraAround(view.camera, place) ?? open.camera;
  });
}

/** Changes what the document is about by `change`, which says what the view shows then, and publishes it. */
async function show(runtime: ContentsRuntime, op: EditTransaction, change: () => Camera) {
  const { document, emit, failure, frame, post, view } = runtime;
  const before = document.nodes;
  const camera = change();
  const surrounded = await attempt(() => takeSurround(runtime, camera));
  changeSelection(runtime, emptySelection);
  op.complete('committed', dirtyDocumentLayers(before, document.nodes, [], true));
  emit({ blendingChanged: true, camera });
  reset(runtime);
  publishCommit(runtime);
  frame.renderer?.restore([], document.layers);
  await frame.renderer?.prepareOverview(document.layers);
  // A pan of the view as it was may have come in meanwhile.
  view.camera = camera;
  post({ type: 'restored', camera, features: reportedFeatures(runtime) });
  if (!surrounded.ok) {
    // The contents are worked on without it.
    failure(surrounded.error, false, undefined, true);
  }
}

/** The layers in the file of a smart object that has not been opened here yet. */
async function unpacked(runtime: ContentsRuntime, object: SmartObject): Promise<SmartContents> {
  const { allocateId, document, view } = runtime;
  const files = smartObjectFiles(document, requireStore(runtime).read);
  const { name: fileName, type, bytes } = await files.bytes(object);
  const name = fileName.replace(/\.[^.]+$/, '') || 'Contents';
  const file = new File([bytes as Uint8Array<ArrayBuffer>], fileName, { type });
  if (await isPsdFile(file)) {
    const { nodes, activeId, linearBlending, psdSource } = await readPsdFile(file, view.size, (pixels) => stage(runtime, pixels), allocateId);
    const { width, height } = nodes.flatMap((node) => (node.kind === 'group' && node.frame) || [])[0]!;
    return { name, width, height, nodes, activeId, linearBlending, ...(psdSource && { psdSource }) };
  }

  const picture = await files.open(object);
  const { width, height } = picture;
  const tiles = new Map();
  for (const [key, tile] of await bitmapTiles(picture, { left: 0, top: 0, width, height })) {
    tiles.set(key, await stage(runtime, tile));
  }

  picture.close();
  const [layerId, frameId] = [allocateId(), allocateId()];
  const nodes: DocumentNode[] = [
    { id: layerId, parentId: frameId, name, visible: true, opacity: 1, blend: 'normal', tiles },
    { kind: 'group', id: frameId, name, visible: true, opacity: 1, blend: 'normal', frame: { left: 0, top: 0, width, height, clips: true } }
  ];
  return { name, width, height, nodes, activeId: layerId, linearBlending: document.linearBlending() };
}

/** The file that shows the open contents as they are, and what becomes of the smart objects that have it. */
async function redrawn(runtime: ContentsRuntime) {
  const { allocateId, document, frame } = runtime;
  const { renderer } = frame;
  if (!renderer || frame.lost) {
    throw new Error('Restore the renderer to go back to the drawing.');
  }

  await finishOwnEffects(runtime);
  const { name, width, height, layerId } = document.openContents!;
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  const composer = regionComposer(renderer, document.layers);
  try {
    for (let top = 0; top < height; top += blockSide) {
      for (let left = 0; left < width; left += blockSide) {
        const block = { left, top, width: Math.min(blockSide, width - left), height: Math.min(blockSide, height - top) };
        const pixels = straight(await composer.compose(block));
        context.putImageData(new ImageData(pixels, block.width, block.height), left, top);
      }
    }
  } finally {
    composer.release();
  }

  const [, file] = await pictureFile(await canvas.convertToBlob({ type: 'image/png' }), `${name}.png`);
  const picture = await createImageBitmap(canvas);
  // Layers that show the same may differ in what they are, so that the file has an id of its own.
  const id = allocateId();
  const changes: TileChange[] = [];
  const objects: LayerContent[] = [];
  const around = document.levels().at(-2)!.nodes;
  const { file: opened, linked } = (around.find((node) => node.id === layerId) as Layer).smartObject!;
  try {
    for (const node of around) {
      if (node.kind === 'group' || node.smartObject?.file !== opened || node.smartObject.linked !== linked) {
        continue;
      }

      const { linked: _linked, ...object } = sizedAs(node.smartObject, { width, height });
      const smartObject = { ...object, file: id };
      const tiles = await smartObjectTiles(picture, smartObject, { resampleTiles: renderer.resampleTiles });
      changes.push(...replacedTiles(node.id, node.tiles, tiles));
      objects.push({ layerId: node.id, smartObject });
    }
  } finally {
    picture.close();
  }

  return { id, file, changes, objects };
}

/** Shows contents that lie stretched, skewed or in perspective upright, about as large as `around` shows them and as far in. */
function uprightCamera(around: Camera, { width, height, matrix: [a, b, , d, e, , , , i] }: SmartObject): Camera {
  const zoom = around.zoom * Math.sqrt(Math.abs(a * e - b * d)) / Math.abs(i);
  return { ...defaultCamera(), x: width / 2, y: height / 2, zoom: Math.min(8, Math.max(0.05, zoom)) };
}

/** Premultiplied RGBA as image data has it. */
function straight(pixels: Uint8Array): Uint8ClampedArray<ArrayBuffer> {
  const data = new Uint8ClampedArray(pixels);
  for (let at = 0; at < data.length; at += 4) {
    const alpha = data[at + 3]!;
    if (alpha && alpha < 255) {
      for (let channel = at; channel < at + 3; channel++) {
        data[channel] = (data[channel]! * 255) / alpha;
      }
    }
  }

  return data;
}

/** How many pixels of the contents are drawn at once, along each side: every GPU has room for that many. */
const blockSide = 2048;
