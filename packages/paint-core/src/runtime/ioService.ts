import type { PsdNewDocumentContext } from '@taperpaint/psd';
import { attempt, unwrapResult } from '../asyncResult';
import type { PaintRenderer } from '../composition/contracts';
import type { DocumentNode, Layer, LayerGroup } from '../document';
import { frameBackground, frameContents } from '../frame';
import type { DocumentRect } from '../layersInView';
import { shownLayers, subtreeIds } from '../layerTree';
import { writePaintFile } from '../paintFile';
import { artboardNodes, hasArtboards, isPsb, isPsdFile, psdRecords, writePsdFile, type PsdOpened } from '../psdFile';
import { emptySelection } from '../selectionMask';
import { separateTexts } from '../psdTextLayers';
import { decodeDocument, type restoreDocument } from '../storage';
import { createVectorPainter } from '../vectorTiles';
import type { Command } from './context';
import type { EditTransaction } from './transactions';
import { publishCommit, replaceDocument, reportedFeatures, snapshot } from './drawingState';
import { reset, withoutPreview } from './editService';
import { finishOwnEffects, type CoverageRuntime } from './effectService';
import { dirtyDocumentLayers } from './receiptDocument';
import { changeSelection } from './selectionService';
import { beginImport, endImport, liveTiles, stagePaint, stagePsd } from './storageService';
import { requireStore, type RuntimeState } from './runtimeState';
import { showSavedPicture } from './viewportService';

type DownloadRuntime = Pick<RuntimeState, 'document' | 'post' | 'save' | 'transactions' | 'view'>;

/** Exports the committed drawing in Paint's portable format after settling the current interaction. */
export async function download(runtime: DownloadRuntime, command: Command<'download'>) {
  const { post, transactions } = runtime;
  await transactions.interrupt('download');
  const store = requireStore(runtime);
  post({
    type: 'download',
    blob: await writePaintFile(snapshot(runtime), store.read, { readStored: store.readStored }),
    name: command.name ?? 'drawing.paint',
    requestId: command.requestId
  });
}

type ExportRuntime = CoverageRuntime &
  Pick<RuntimeState, 'document' | 'drawInline' | 'edit' | 'emit' | 'frame' | 'post' | 'transactions' | 'view'>;

/** Exports a frame, a document rectangle or an exact primary view with transient previews hidden. */
export async function png(runtime: ExportRuntime, command: Command<'png'>) {
  const { document, post, transactions } = runtime;
  if (!runtime.view.primaryAttached) {
    throw new Error('Attach a primary canvas before exporting the view.');
  }
  await transactions.interrupt('png');
  await finishOwnEffects(runtime);
  // An edit preview is not part of the drawing.
  await withoutPreview(runtime, async () => {
    const { layers, region } = exportedPart(document, command);
    if (region) {
      post({
        type: 'download',
        blob: await regionPng(runtime.frame.renderer!, layers, region),
        name: command.name ?? 'drawing-region.png',
        requestId: command.requestId
      });
      return;
    }

    await runtime.drawInline('exact-export');
    post({
      type: 'download',
      blob: await presentedPng(runtime.frame.renderer!, runtime.view.canvas!),
      name: 'drawing-view.png',
      requestId: command.requestId
    });
  });
}

/**
 * What of the drawing an export takes: with a `frame`, the frame's rectangle and its layers on their own, or the whole
 * drawing there for a frame without layers; else all of it, in `region` when given, or around the canvas of an opened
 * document with artboards and all frames. Throws for a missing frame.
 */
function exportedPart(
  document: RuntimeState['document'],
  { frame: id, region }: { frame?: string; region?: DocumentRect }
): {
  nodes: readonly DocumentNode[];
  layers: Layer[];
  region?: DocumentRect;
  /** Where the canvas of the opened Photoshop document lies. */
  corner?: { left: number; top: number };
  /** The frames at the root are artboards. */
  artboards?: boolean;
} {
  const { nodes, layers, psdSource } = document;
  if (id === undefined) {
    const corner = openedCorner(nodes);
    if (!hasArtboards(nodes)) {
      return { nodes, layers, region, corner };
    }

    const opened = corner && psdSource ? [{ ...corner, width: psdSource.width, height: psdSource.height }] : [];
    return { ...withArtboards(document, nodes), region: region ?? around([...opened, ...rootFrames(nodes)]), corner };
  }

  const node = document.node(id);
  if (node?.kind !== 'group' || !node.frame) {
    throw new Error('There is no such frame.');
  }

  const { left, top, width, height, psdCorner: corner } = node.frame;
  const contents = [...paperOf(node), ...frameContents(nodes, id)];
  const rect = { left, top, width, height };
  return contents.some(({ kind }) => kind !== 'group')
    ? { nodes: contents, layers: shownLayers(contents, document.effectCoverage) as Layer[], region: rect, corner }
    : { nodes, layers, region: rect, corner };
}

/** The background of `frame` as a layer for a picture or a document that is the frame's rectangle, and has no frame. */
function paperOf({ id, frame }: LayerGroup): Layer[] {
  const tiles = frameBackground(frame);
  return tiles ? [{ id: `${id}:background`, name: 'Background', visible: true, opacity: 1, blend: 'normal', tiles: new Map(tiles) }] : [];
}

/** The same for the frames `ids`, each an artboard of one document, on a canvas around all of them. */
function exportedFrames(document: RuntimeState['document'], ids: readonly string[]): ReturnType<typeof exportedPart> {
  const inside = new Set(ids.flatMap((id) => subtreeIds(document.nodes, id)));
  const wanted = new Set(ids);
  const nodes = document.nodes.flatMap((node): DocumentNode[] => {
    if (!inside.has(node.id)) {
      return [];
    }

    const { parentId: _parentId, ...root } = node;
    return [wanted.has(node.id) ? (root as DocumentNode) : node];
  });
  const frames = rootFrames(nodes);
  if (frames.length !== wanted.size) {
    throw new Error('There is no such frame.');
  }

  return { ...withArtboards(document, nodes), region: around(frames), corner: openedCorner(nodes) };
}

/** `nodes`, a tree, with the frames at its root as artboards. */
function withArtboards(document: RuntimeState['document'], tree: readonly DocumentNode[]) {
  const nodes = artboardNodes(tree);
  return { nodes, layers: shownLayers(nodes, document.effectCoverage) as Layer[], artboards: true };
}

/** Where the canvas of the opened Photoshop document lies, by the first of its frames in `nodes`. */
function openedCorner(nodes: readonly DocumentNode[]) {
  return nodes.flatMap((node) => (node.kind === 'group' && node.frame?.psdCorner) || []).at(0);
}

function rootFrames(nodes: readonly DocumentNode[]) {
  return nodes.flatMap((node) => (node.kind === 'group' && node.parentId === undefined && node.frame) || []);
}

function around(rects: readonly DocumentRect[]): DocumentRect {
  const [left, top] = [Math.min(...rects.map(({ left }) => left)), Math.min(...rects.map(({ top }) => top))];
  return {
    left, top, width: Math.max(...rects.map(({ left, width }) => left + width)) - left,
    height: Math.max(...rects.map(({ top, height }) => top + height)) - top
  };
}

/** Exports the committed document and its PSD identity after settling the current interaction. */
export async function psd(
  runtime: CoverageRuntime &
    Pick<RuntimeState, 'document' | 'frame' | 'post' | 'save' | 'transactions'>,
  command: Command<'psd'>
) {
  const { document, post, transactions } = runtime;
  await transactions.interrupt('psd');
  await finishOwnEffects(runtime);
  const name = command.name ?? 'drawing.psd';
  const { default: profileUrl } = await import('../assets/sRGB.icc?url');
  const profileResponse = await fetch(profileUrl);
  if (!profileResponse.ok) {
    throw new Error('Cannot load the document sRGB profile.');
  }

  const profile = new Uint8Array(await profileResponse.arrayBuffer());
  const identity = document.psdIdentity();
  const { nodes: exported, layers, region, corner, artboards = false } = command.frames ? exportedFrames(document, command.frames) : exportedPart(document, command);
  // Most drawings have no text, and need no canvas for it.
  const separate = (nodes: readonly DocumentNode[]) => separateTexts(nodes, (shapes, key) => (painter ??= createVectorPainter()).tile(shapes, key));
  const { nodes, texts } = separate(exported);
  const records = psdRecords(nodes);
  const layerTimes = records.map(({ node }) => identity.layers[node.id]?.time ?? Date.parse(identity.creation.when) / 1000);
  // Folders, and the layers a layer of shapes becomes for its texts, have no identity of their own: their records take
  // IDs after the layers'.
  let folderId = identity.nextLayerId;
  const saveTime = new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00');
  const context: PsdNewDocumentContext = {
    creation: identity.creation,
    save: {
      basename: name.split(/[\\/]/).at(-1)!.replace(/\.(psd|psb)$/i, ''),
      saveTime,
      exifTime: saveTime.slice(0, 19).replaceAll('-', ':').replace('T', ' '),
      instanceId: `xmp.iid:${crypto.randomUUID()}`,
      documentId: `adobe:docid:photoshop:${crypto.randomUUID()}`,
      softwareAgent: 'Paint',
      linearBlending: document.linearBlending()
    },
    // New Paint documents use 72 ppi, a 32-pixel grid and English PSD labels. These are export defaults;
    // Paint has no document resolution, guide color, proof selection or lighting controls to preserve.
    resources: {
      writerName: 'Paint',
      readerName: 'Paint',
      mergedComposite: true,
      displayUnit: 1,
      missingResolution: [72 * 65536, 1],
      missingGrid: [32 * 32, 32 * 32],
      legacyGuideColor: [255, 0, 255, 255],
      transparencyName: 'Transparency',
      taggedSrgb: true
    },
    document: {
      // The export merger is CPU-only and single-threaded. These are the PSD compatibility identifiers
      // for that policy, not a claim that Paint runs Adobe's compositor. Paint has no OCIO display/view.
      compositor: { engine: 'compCore', gpu: 'off', threads: 'off', gpuSupport: 'supported' },
      iccDisplay: '',
      iccView: '',
      newCredentialsEnabled: false
    },
    profile,
    layerIds: records.map(({ node }) => identity.layers[node.id]?.id ?? folderId++),
    layerTimes,
    globalAngle: 90,
    globalAltitude: 30,
    proofSetupName: 'Working CMYK'
  };
  const { renderer } = runtime.frame;
  const composer = renderer && regionComposer(renderer, layers);
  try {
    const blob = await writePsdFile(nodes, requireStore(runtime).read, region, document.linearBlending(), context, {
      source: document.psdSource,
      corner,
      texts,
      separate,
      pictures: document.pictures,
      keepsOutside: command.frame !== undefined || artboards,
      artboards,
      compose: composer?.compose
    });
    // Photoshop goes by the ending of the name.
    post({ type: 'download', blob, name: (await isPsb(blob)) ? name.replace(/\.psd$/i, '.psb') : name, requestId: command.requestId });
  } finally {
    composer?.release();
  }
}

/** Draws the texts of an export apart from each other. */
let painter: ReturnType<typeof createVectorPainter> | undefined;

/** Composites rectangles of the drawing on the GPU at 100%, premultiplied, in a target of its own until released. */
export function regionComposer(renderer: PaintRenderer, layers: Layer[]) {
  let target: OffscreenCanvas | undefined;
  return {
    async compose({ left, top, width, height }: DocumentRect) {
      target ??= new OffscreenCanvas(1, 1);
      const camera = { x: left + width / 2, y: top + height / 2, zoom: 1, angle: 0, mirrored: false };
      await renderer.render(layers, camera, { width, height }, 1, true, target);
      const { data } = await renderer.readComposed(target);
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    },
    release() {
      if (target) {
        renderer.releaseTarget(target);
      }
    }
  };
}

type ReplaceRuntime = Pick<
  RuntimeState,
  | 'document' | 'edit' | 'emit' | 'frame' | 'modules' | 'post' | 'selection' | 'strokeLayers' | 'transactions'
  | 'view'
>;

type ImportRuntime = ReplaceRuntime & Pick<RuntimeState, 'allocateId' | 'clock' | 'enqueue' | 'failure' | 'save'>;

/** Stages an imported drawing and replies with its settlement when the command carries a request ID. */
export async function open(runtime: ImportRuntime, command: Command<'import'>, throwFailure = false) {
  const { post, transactions } = runtime;
  const result = await attempt(() => transactions.run('import', (op) => importDrawing(runtime, command, op), command.requestId));
  if (command.requestId !== undefined) {
    post({
      type: 'imported',
      requestId: command.requestId,
      result: result.ok ? result : { ok: false, error: result.error.message }
    });
  }
  if (command.requestId === undefined || throwFailure) {
    unwrapResult(result);
  }
}

/** Opens a portable drawing using the normal import pipeline. */
export async function importDrawing(runtime: ImportRuntime, command: Command<'import'>, op: EditTransaction) {
  beginImport(runtime);
  let pictured = false;
  try {
    const next =
      'file' in command
        ? (await isPsdFile(command.file))
          ? await stagePsd(runtime, command.file, async (picture) => {
              pictured = await showSavedPicture(runtime, picture);
            })
          : await stagePaint(runtime, command.file)
        : decodeDocument(command.text);
    await requireStore(runtime).flush();
    // The opened drawing is not the one kept in a folder, if any.
    requireStore(runtime).folder?.detach();
    await replaceDrawing(runtime, next, op, pictured);
  } catch (error) {
    if (pictured) {
      // The drawing before is still there.
      runtime.frame.renderer?.dropEarlierView();
      runtime.emit({ frameDirty: true });
    }

    throw error;
  } finally {
    if (pictured) {
      runtime.post({ type: 'opening', shown: false });
    }

    endImport(runtime);
  }
}

/** Opens, links or unlinks a folder within the command's document and storage fences. */
export async function folder(runtime: ImportRuntime & Pick<RuntimeState, 'middleware'>, command: Command<'folder'>, requestId?: string) {
  const { transactions } = runtime;
  if (command.action === 'open') {
    await transactions.run('import', async (op) => {
      const folder = requireFolder(runtime);
      beginImport(runtime);
      try {
        await replaceDrawing(runtime, await folder.open(command.directory), op);
      } finally {
        endImport(runtime);
      }
    }, requestId);
    runtime.emit({ frameDirty: true });
    return false; // The replacement transaction reports whether it committed.
  }

  const folder = requireFolder(runtime);
  let updated: boolean;
  if (command.action === 'save') {
    await folder.save(command.directory);
    publishCommit(runtime);
    updated = true;
  } else if (command.action === 'unlink') {
    updated = await folder.unlink(() => liveTiles(runtime));
  } else {
    updated = await folder.access();
  }

  runtime.emit({ frameDirty: true });
  return updated;
}

function requireFolder(runtime: Pick<RuntimeState, 'save'>) {
  const folder = requireStore(runtime).folder;
  if (!folder) {
    throw new Error('This storage cannot keep drawings in folders.');
  }
  return folder;
}

/** Installs a fully staged drawing and publishes its commit before preparing renderer-derived data. */
async function replaceDrawing(
  runtime: ReplaceRuntime,
  next: ReturnType<typeof restoreDocument> & { psdOpened?: PsdOpened },
  op: EditTransaction,
  /** The view shows its flattened image, which goes on covering the layers until they are there. */
  pictured = false
) {
  const { document, emit, frame, post, transactions, view } = runtime;
  await transactions.interrupt('replace-drawing');
  changeSelection(runtime, emptySelection);
  const before = document.nodes;
  replaceDocument(runtime, next);
  op.complete('committed', dirtyDocumentLayers(before, document.nodes, [], true));
  emit({ blendingChanged: true, camera: next.camera });
  reset(runtime);
  publishCommit(runtime);
  frame.renderer?.reset(pictured);
  frame.coveredRevision = pictured ? document.layerRevision : undefined;
  await frame.renderer?.prepareOverview(document.layers);
  post({ type: 'restored', camera: view.camera, features: reportedFeatures(runtime), psdOpened: next.psdOpened });
}

/** Renders a document rectangle at 100% into its own target and encodes it as a PNG. */
async function regionPng(renderer: PaintRenderer, layers: Layer[], region: DocumentRect): Promise<Blob> {
  const target = new OffscreenCanvas(1, 1);
  const camera = { x: region.left + region.width / 2, y: region.top + region.height / 2, zoom: 1, angle: 0, mirrored: false };
  try {
    await renderer.render(layers, camera, { width: region.width, height: region.height }, 1, true, target);
    return await presentedPng(renderer, target);
  } finally {
    renderer.releaseTarget(target);
  }
}

/** Encodes the presented view from a GPU readback, since the WebGPU canvas cannot be read after presenting. */
async function presentedPng(renderer: PaintRenderer, target: OffscreenCanvas | HTMLCanvasElement): Promise<Blob> {
  const { width, height, data } = await renderer.readPresented(target);
  const image = new OffscreenCanvas(width, height);
  const context = image.getContext('2d');
  if (!context) {
    throw new Error('Could not export the canvas.');
  }
  context.putImageData(new ImageData(data, width, height), 0, 0);
  return image.convertToBlob({ type: 'image/png' });
}
