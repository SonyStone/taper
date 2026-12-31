import type {
  PsdAdjustmentSettings, PsdEmbeddedFile, PsdLayerDecoration, PsdLayeredDocument, PsdLayerEffect, PsdLayering, PsdPackedLayer,
  PsdPackedMaskRows, PsdPackedRows, PsdPieces
} from '../wasm/psd_codec_wasm.js';
import { loadPsd } from './index';

export type {
  PsdAdjustmentSettings,
  PsdAdjustmentTable,
  PsdContour,
  PsdCurve,
  PsdEmbeddedFile,
  PsdLayerDecoration,
  PsdLayeredDocument,
  PsdLayerEffect,
  PsdLayerNode,
  PsdLayersOutline,
  PsdNodeContents,
  PsdNodeMask,
  PsdLayering,
  PsdPackedLayer,
  PsdPackedMask,
  PsdPackedMaskRows,
  PsdPackedRows,
  PsdPieces,
  PsdSmartObject,
  PsdText,
  PsdTextRun
} from '../wasm/psd_codec_wasm.js';

/**
 * Reads a PSD or PSB of any color mode and depth as 8-bit sRGB layers and folders, with their masks and blending and
 * a list of what each node has beyond them. The document's `source` keeps the rest for {@link decoratePsdLayers}.
 * Loads the codec on first use. Throws a readable error for damaged files.
 */
export async function readPsdLayers(bytes: ArrayBuffer | Uint8Array): Promise<PsdLayeredDocument> {
  const reading = await openPsdLayers(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  try {
    const { nodes, ...document } = reading.outline;
    const read = nodes.map((node, index) => ({ ...node, ...reading.contents(index) }));
    const source = reading.source();
    return { ...document, nodes: read, ...(source && { source }) };
  } finally {
    reading.close();
  }
}

/**
 * Opens a document as {@link readPsdLayers} does, to read its nodes one by one: the pixels of all layers together can be
 * many times the file and more than the codec has memory for. `contents` gives those of a node once, and `source`, after
 * the contents of every node, ends the reading. Throws a `PsdAllocationError`, as `contents` does, when the codec has no
 * memory for the file; it can go on with others then. Call `close` in the end, also after an error.
 */
export async function openPsdLayers(bytes: Uint8Array) {
  const codec = await loadPsd();
  const handle = codec.PsdLayersHandle.open(bytes);
  return {
    outline: handle.outline(),
    contents: (index: number) => handle.contents(index),
    source: () => handle.source(),
    close: () => handle.free()
  };
}

/**
 * Turns the output of `writePsd` into a layered document. `decorations` holds one entry per record: a folder is an
 * empty record above its contents, with another empty record below them as its end marker. With `source`, from
 * {@link readPsdLayers}, everything the caller does not edit comes back: effects, Blend If, patterns, linked files,
 * guides and the color profile, and text, smart objects, shapes, fills and mask settings where the pixels or the
 * coverage are still the ones read. A decoration with `text` makes a type layer that other programs can edit, whose
 * pixels show until they do, and one with `smartObject` a smart object, whose file `files` have where the source does
 * not. `sameCanvas` tells whether the canvas has the source's origin and size.
 */
export async function decoratePsdLayers(
  file: Uint8Array,
  decorations: readonly PsdLayerDecoration[],
  source: Uint8Array | undefined,
  sameCanvas: boolean,
  files: readonly PsdEmbeddedFile[] = []
): Promise<Uint8Array> {
  const codec = await loadPsd();
  return codec.decoratePsdLayers(file, decorations, source, sameCanvas, files);
}

/**
 * `file`, a PSD or PSB, telling how its layers blend, `linear` or in encoded values, which the format has no place for and
 * readers of the file otherwise have to take from their settings. The note is in the XMP metadata and only holds for this
 * save: `readPsdLayers` does not give the `linearBlending` of a file that another program saved since, whose layers and
 * flattened image were seen with the setting of that program.
 */
export async function markPsdBlending(file: Blob, linear: boolean): Promise<Blob> {
  const codec = await loadPsd();
  const word = async (at: number) => new DataView(await file.slice(at, at + 4).arrayBuffer()).getUint32(0);
  // The resources and their length follow the header and the color mode data with its length.
  const at = 30 + (await word(26));
  const end = at + 4 + (await word(at));
  const resources = new Uint8Array(await file.slice(at + 4, end).arrayBuffer());
  const marked = codec.psdResourcesWithBlending(resources, linear, `xmp.iid:${crypto.randomUUID()}`);
  const length = new DataView(new ArrayBuffer(4));
  length.setUint32(0, marked.length);
  return new Blob([file.slice(0, at), length, marked as Uint8Array<ArrayBuffer>, file.slice(end)], { type: file.type });
}

/** The file that smart objects of `source` name `id`, a PNG, JPEG, PSD or PSB; undefined when it has none. */
export async function psdLinkedFile(source: Uint8Array, id: string): Promise<{ name: string; bytes: Uint8Array } | undefined> {
  const codec = await loadPsd();
  return codec.psdLinkedFile(source, id);
}

/** The straight RGBA of a PSD or PSB as its flattened image shows it, such as that of a smart object's contents. */
export async function psdPicture(bytes: Uint8Array): Promise<{ width: number; height: number; pixels: Uint8Array }> {
  const codec = await loadPsd();
  return codec.psdPicture(bytes);
}

/**
 * The straight RGBA of the flattened image that a PSD or PSB was saved with, made much sooner than its layers are read.
 * Undefined for a file that does not say it has a real one, and for an image that is damaged or shows nothing.
 */
export async function psdSavedPicture(bytes: Uint8Array): Promise<{ width: number; height: number; pixels: Uint8Array } | undefined> {
  const codec = await loadPsd();
  return codec.psdSavedPicture(bytes);
}

/**
 * Compresses rows of a layer, straight RGBA, for {@link assemblePsd}, so that its pixels are never held at once. They are
 * `width` pixels wide, from (`left`, `top`) of the canvas on. A layer whose decoration has a `record` needs `shown`
 * too, which takes about as long as the rest.
 */
export async function packPsdRows(pixels: Uint8Array, width: number, left: number, top: number, shown: boolean): Promise<PsdPackedRows> {
  const codec = await loadPsd();
  return codec.packPsdRows(pixels, width, left, top, shown);
}

/** Compresses rows of a mask, a byte per pixel, as {@link packPsdRows} does those of a layer, with `outside` around them. */
export async function packPsdMaskRows(
  pixels: Uint8Array, width: number, left: number, top: number, outside: 0 | 255, shown: boolean
): Promise<PsdPackedMaskRows> {
  const codec = await loadPsd();
  return codec.packPsdMaskRows(pixels, width, left, top, outside, shown);
}

/**
 * Puts layers whose rows {@link packPsdRows} compressed into `file`, the output of `writePsd` for the same layers without
 * pixels, with what {@link decoratePsdLayers} would do. The answer is the file in pieces, between which the caller puts the
 * streams of the layers and packed masks; it is a PSB when a PSD would be larger than the 2 GB it may have.
 */
export async function assemblePsd(
  file: Uint8Array, layers: readonly (PsdPackedLayer | undefined)[], layering?: PsdLayering
): Promise<PsdPieces> {
  const codec = await loadPsd();
  return codec.assemblePsd(file, layers, layering);
}

/**
 * Samples what adjustment layer `record` of `source` makes of colors; undefined for one the codec cannot render.
 */
export async function psdAdjustmentTable(source: Uint8Array, record: number) {
  const codec = await loadPsd();
  return codec.psdAdjustmentTable(source, record);
}

/** Samples what an adjustment with `settings` makes of colors. Throws for settings out of their ranges. */
export async function psdSettingsTable(settings: PsdAdjustmentSettings) {
  const codec = await loadPsd();
  return codec.psdSettingsTable(settings);
}

/** Draws layer effects from the shape of the layer they are on. */
export type PsdEffectPainter = {
  /** How far from a pixel, in pixels along each axis, the shape can change `effect` there. */
  reach(effect: PsdLayerEffect): number;
  /**
   * The coverage of `effect`, before its opacity, in a window `width` pixels wide of a layer whose shape there, alpha
   * times mask, is `shape`. Pixels closer than `reach` to the window's edges are not the layer's own.
   */
  coverage(effect: PsdLayerEffect, shape: Uint8Array, width: number): Uint8Array;
};

/** Loads the codec on first use. The painter's methods throw for settings out of their ranges. */
export async function psdEffectPainter(): Promise<PsdEffectPainter> {
  const codec = await loadPsd();
  return { reach: codec.psdEffectReach, coverage: codec.psdEffectCoverage };
}
