import { z } from 'zod';
import { packMaskTile, unpackMaskTile } from './layerMask';
import { drawsShapes, type DocumentNode, type Layer } from './document';
import type { SmartContents } from './smartObject';
import { bytesAsText, decodeDocument, restoreDocument, type SavedDocument } from './storage';
import { readAhead } from './readAhead';
import { compressTile, isCompressedTile, restoreTile, type StoredTile } from './tileCodec';
import { packTile, TILE_BYTES, unpackTile, type TileData } from './tilePixels';

/**
 * Portable binary drawing, version 5 to 26: the drawing's tiles, each stored once however many layers share it and
 * compressed by `compressTile`, then the metadata with an index of the tiles, then a trailer locating the metadata.
 * The metadata of version 5 is a version 4 document (`SavedDocument`), that of version 6 a version 5 one, written for
 * a drawing with a layer clipped to a folder, and that of version 7 a version 6 one, written for a drawing with a
 * mask (see `SavedDocument`): its `layers` are the layer tree's nodes, raster layers listing their tiles by index and
 * folders listing none, and a node's `mask` listing its coverage tiles the same way. Version 8
 * holds a version 7 document, whose `psdSource` lists its pieces as tiles too, and version 9 a version 8 one, written
 * for a drawing with frames, and version 10 a version 9 one, for a drawing with vector layers, version 11 a version 10 one, for one with
 * text, version 12 a version 11 one, for one with text in other fonts, version 13 a version 12 one, for one with
 * text that looks different in places, version 14 a version 13 one, for one with spaced letters, version 15 a
 * version 14 one, for one with shapes of a finer finish, version 16 a version 15 one, for one with lines of a
 * changing width, version 17 a version 16 one, for one with vector layers of a look of their own, version 18 a version 17 one, for one
 * with gradients on shapes, version 19 a version 18 one, for one with layers of strokes, whose
 * `brushImages` list their pieces as tiles too, version 20 a version 19 one, for one with dashed lines,
 * version 21 a version 20 one, for one with smart objects, whose `pictures` list their pieces as tiles too,
 * and version 22 a version 21 one, for one with smart objects of a Photoshop document,
 * and version 23 a version 22 one, for one with text on lines,
 * and version 24 a version 23 one, for one with smart objects that hold layers, whose `contents` list their tiles likewise,
 * version 25 a version 24 one, for one with lines made of a drawing,
 * and version 26 a version 25 one, for one with soft edges. Version 4 files had the same layout with a flat list of raster layers. Builds refuse the versions after their own. Tiles are read a few
 * at a time; each Blob part holds one tile, so no whole-document
 * buffer is built.
 */
export async function writePaintFile(
  snapshot: SavedDocument,
  read: (data: TileData) => Promise<Uint8Array>,
  {
    maxBytes = Infinity,
    readStored = async (data) => {
      const packed = await read(data);
      return { stored: await compressTile(packed), byteLength: packed.byteLength };
    }
  }: {
    /** Throws rather than write a larger file. Unlimited by default. */
    maxBytes?: number;
    /** A tile as `compressTile` leaves it, from storage that has it so. By default the tile is read and compressed. */
    readStored?: (data: TileData) => Promise<StoredTile>;
  } = {}
): Promise<Blob> {
  const version = (snapshot.version + 1) as 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26;
  const magic = { 5: MAGIC_V5, 6: MAGIC_V6, 7: MAGIC_V7, 8: MAGIC_V8, 9: MAGIC_V9, 10: MAGIC_V10, 11: MAGIC_V11, 12: MAGIC_V12, 13: MAGIC_V13, 14: MAGIC_V14, 15: MAGIC_V15, 16: MAGIC_V16, 17: MAGIC_V17, 18: MAGIC_V18, 19: MAGIC_V19, 20: MAGIC_V20, 21: MAGIC_V21, 22: MAGIC_V22, 23: MAGIC_V23, 24: MAGIC_V24, 25: MAGIC_V25, 26: MAGIC_V26 }[version];
  const parts: BlobPart[] = [magic];
  const index: { offset: number; length: number; byteLength: number }[] = [];
  /** Index entries by tile version: a stored reference's id, or the packed pixels themselves. */
  const entries = new Map<unknown, number>();
  let offset = magic.byteLength;
  /** `saved` tiles as index entries, storing each version the first time it appears. */
  const indexTiles = async (saved: readonly { key: string; pixels: TileData }[]) => {
    const tiles = [];
    const fresh = new Map(saved.map(({ pixels }) => [identityOf(pixels), pixels] as const));
    const next = readAhead([...fresh.keys()].filter((identity) => !entries.has(identity)), (identity) => readStored(fresh.get(identity)!));
    for (const tile of saved) {
      const identity = identityOf(tile.pixels);
      let entry = entries.get(identity);
      if (entry === undefined) {
        const { stored, byteLength } = await next(identity);
        if (offset + stored.byteLength > maxBytes) {
          throw new Error('The portable drawing exceeds the export budget.');
        }
        entry = index.length;
        entries.set(identity, entry);
        index.push({ offset, length: stored.byteLength, byteLength });
        parts.push(new Blob([stored as Uint8Array<ArrayBuffer>]));
        offset += stored.byteLength;
      }

      tiles.push({ key: tile.key, tile: entry });
    }

    return tiles;
  };
  const indexLayers = async (saved: SavedDocument['layers']) => {
    const layers = [];
    for (const layer of saved) {
      const mask = layer.mask && { ...layer.mask, tiles: await indexTiles(layer.mask.tiles) };
      if (layer.kind === 'group') {
        layers.push(mask ? { ...layer, mask } : layer);
        continue;
      }

      const tiles = await indexTiles(layer.tiles);
      layers.push(mask ? { ...layer, tiles, mask } : { ...layer, tiles });
    }

    return layers;
  };
  const indexCut = async <Cut extends { pieces: readonly TileData[] }>({ pieces, ...cut }: Cut) => ({
    ...cut, pieces: (await indexTiles(pieces.map((pixels, piece) => ({ key: `${piece}`, pixels })))).map(({ tile }) => tile)
  });
  const indexContents = async ({ layers, psdSource, ...contents }: NonNullable<SavedDocument['opened']>[number]['contents']) => ({
    ...contents, layers: await indexLayers(layers), ...(psdSource ? { psdSource: await indexCut(psdSource) } : {})
  });
  const layers = await indexLayers(snapshot.layers);
  const psdSource = snapshot.psdSource && (await indexCut(snapshot.psdSource));
  const images = [];
  for (const image of snapshot.brushImages ?? []) {
    images.push(await indexCut(image));
  }

  const pictures = [];
  for (const { contents, ...picture } of snapshot.pictures ?? []) {
    pictures.push({ ...(await indexCut(picture)), ...(contents ? { contents: await indexContents(contents) } : {}) });
  }

  const opened = [];
  for (const { contents, ...at } of snapshot.opened ?? []) {
    opened.push({ ...at, contents: await indexContents(contents) });
  }

  const header = new TextEncoder().encode(
    JSON.stringify(
      {
        ...snapshot,
        ...(psdSource ? { psdSource } : {}),
        ...(images.length ? { brushImages: images } : {}),
        ...(pictures.length ? { pictures } : {}),
        ...(opened.length ? { opened } : {}),
        version,
        layers,
        tiles: index
      },
      bytesAsText
    )
  );
  if (header.byteLength > MAX_HEADER) {
    throw new Error('Drawing metadata is too large to export.');
  }
  if (offset + header.byteLength + TRAILER_BYTES > maxBytes) {
    throw new Error('The portable drawing exceeds the export budget.');
  }

  const trailer = new Uint8Array(TRAILER_BYTES);
  const view = new DataView(trailer.buffer);
  view.setBigUint64(0, BigInt(offset), true);
  view.setUint32(8, header.byteLength, true);
  trailer.set(TRAILER_MAGIC, 12);
  parts.push(header, trailer);
  return new Blob(parts, { type: 'application/x-paint' });
}

/** What tells versions of tiles apart: a stored one's id, or the pixels themselves. */
function identityOf(pixels: TileData) {
  return pixels instanceof Uint8Array ? pixels : pixels.storageId;
}

/**
 * Reads a drawing of any version, one tile at a time, validating everything before the caller replaces the drawing.
 * `capture` may page validated pixels to disk, and gets them as `compressTile` stores them where the file has them so; a
 * tile shared by several layers is captured once and shared again.
 * `onLayer` gets every layer that shows from its tiles once these are captured, before the next.
 * Older binary and JSON files remain readable.
 */
export async function readPaintFile(
  file: Blob,
  capture: (pixels: Uint8Array, stored?: Uint8Array) => Promise<TileData> = async (pixels) => pixels,
  onLayer?: (layer: Layer) => Promise<void>
): Promise<ReturnType<typeof restoreDocument>> {
  const prefix = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  for (const [version, magic] of [
    [4, MAGIC_V4],
    [5, MAGIC_V5],
    [6, MAGIC_V6],
    [7, MAGIC_V7],
    [8, MAGIC_V8],
    [9, MAGIC_V9],
    [10, MAGIC_V10],
    [11, MAGIC_V11],
    [12, MAGIC_V12],
    [13, MAGIC_V13],
    [14, MAGIC_V14],
    [15, MAGIC_V15],
    [16, MAGIC_V16],
    [17, MAGIC_V17],
    [18, MAGIC_V18],
    [19, MAGIC_V19],
    [20, MAGIC_V20],
    [21, MAGIC_V21],
    [22, MAGIC_V22],
    [23, MAGIC_V23],
    [24, MAGIC_V24],
    [25, MAGIC_V25],
    [26, MAGIC_V26]
  ] as const) {
    if (magic.every((byte, index) => prefix[index] === byte)) {
      return readIndexed(file, version, capture, onLayer);
    }
  }

  if (!MAGIC_V3.every((byte, index) => prefix[index] === byte)) {
    if (file.size > 384 * 1048576) throw new Error('The legacy JSON drawing is too large.');
    return decodeDocument(await file.text());
  }

  if (prefix.length !== 12) throw new Error('Truncated drawing header.');
  const length = new DataView(prefix.buffer).getUint32(8, true);
  if (length > MAX_HEADER || length + 12 > file.size) throw new Error('Invalid drawing header size.');
  const value: unknown = JSON.parse(await file.slice(12, 12 + length).text());
  if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 3)
    throw new Error('Unsupported binary drawing version.');
  const drawing = restoreDocument(value);
  let expected = 12 + length;
  for (const layer of drawing.layers) for (const pixels of layer.tiles.values()) expected += pixels.byteLength;
  if (expected !== file.size) throw new Error('Truncated or oversized drawing payload.');
  const readRange = createRangeReader(file, file.size);
  let offset = 12 + length;
  for (const layer of drawing.layers)
    for (const [key, ref] of layer.tiles) {
      const packed = await readRange(offset, offset + ref.byteLength);
      offset += ref.byteLength;
      const pixels = packTile(unpackTile(packed));
      layer.tiles.set(key, await capture(pixels));
    }
  return drawing;
}

/**
 * Reads a version 4 to 14 drawing: the trailer, the metadata and its tile index, then each indexed tile once. Version
 * 4 metadata is a flat version 3 document, version 5 a version 4 one with folders, version 6 a version 5 one and
 * so on up to version 26, a version 25 one. A tile is validated as the plane that lists it, pixels or coverage.
 */
async function readIndexed(file: Blob, version: 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26, capture: (pixels: Uint8Array, stored?: Uint8Array) => Promise<TileData>, onLayer?: (layer: Layer) => Promise<void>) {
  if (file.size < MAGIC_V4.byteLength + TRAILER_BYTES) throw new Error('Truncated drawing.');
  const trailer = new DataView(await file.slice(file.size - TRAILER_BYTES).arrayBuffer());
  const end = new Uint8Array(trailer.buffer, 12, 4);
  if (!TRAILER_MAGIC.every((byte, index) => end[index] === byte)) throw new Error('Truncated drawing.');
  const offset = Number(trailer.getBigUint64(0, true));
  const length = trailer.getUint32(8, true);
  if (length > MAX_HEADER || offset < MAGIC_V4.byteLength || offset + length + TRAILER_BYTES !== file.size)
    throw new Error('Invalid drawing header size.');
  const value: unknown = JSON.parse(await file.slice(offset, offset + length).text());
  const indexed = indexSchema.parse(value);
  if (indexed.version !== version) throw new Error('Unsupported binary drawing version.');
  for (const [entry, tile] of indexed.tiles.entries()) {
    const previous = indexed.tiles[entry - 1];
    if (
      tile.offset !== (previous ? previous.offset + previous.length : MAGIC_V4.byteLength) ||
      tile.offset + tile.length > offset
    )
      throw new Error('Truncated or oversized drawing payload.');
  }

  // Validated as a checkpoint whose tiles are references, then filled in from the index.
  const placeholder = (tile: number) => ({ storageId: PLACEHOLDER_ID, byteLength: indexed.tiles[tile]!.byteLength });
  const placeholders = (tiles: readonly { key: string; tile: number }[]) =>
    tiles.map(({ key, tile }) => ({ key, pixels: placeholder(tile) }));
  const withPlaceholders = <Cut extends { pieces: readonly number[] }>(cut: Cut) => ({ ...cut, pieces: cut.pieces.map(placeholder) });
  const layersWith = (layers: readonly IndexedLayer[]) => layers.map(({ tiles, mask, ...layer }) => ({
    ...layer, ...(tiles ? { tiles: placeholders(tiles) } : {}), ...(mask ? { mask: { ...mask, tiles: placeholders(mask.tiles) } } : {})
  }));
  const contentsWith = ({ layers, psdSource, ...contents }: IndexedContents) => ({
    ...contents, layers: layersWith(layers), ...(psdSource ? { psdSource: withPlaceholders(psdSource) } : {})
  });
  const { psdSource, brushImages, pictures, opened } = indexed;
  const drawing = restoreDocument({
    ...(value as object),
    ...(psdSource ? { psdSource: withPlaceholders(psdSource) } : {}),
    ...(brushImages ? { brushImages: brushImages.map(withPlaceholders) } : {}),
    ...(pictures ? {
      pictures: pictures.map(({ contents, ...picture }) => ({ ...withPlaceholders(picture), ...(contents ? { contents: contentsWith(contents) } : {}) }))
    } : {}),
    ...(opened ? { opened: opened.map(({ contents, ...at }) => ({ ...at, contents: contentsWith(contents) })) } : {}),
    version: version - 1,
    layers: layersWith(indexed.layers)
  });
  const readRange = createRangeReader(file, offset);
  /** Captured versions by index entry, for pixels and for coverage apart. */
  const captured = { pixels: new Map<number, TileData>(), coverage: new Map<number, TileData>() };
  const restored = async (tile: number) => {
    const { offset: start, length: size, byteLength } = indexed.tiles[tile]!;
    const stored = await readRange(start, start + size);
    const packed = await restoreTile(stored);
    if (packed.byteLength !== byteLength) throw new Error('A tile of the drawing is damaged.');
    return { packed, stored };
  };
  /** Captures `tiles` in their order, while those after each are already being inflated. */
  const loadAll = async function* (tiles: readonly number[], plane: keyof typeof captured) {
    const next = readAhead(tiles.filter((tile) => !captured[plane].has(tile)), restored);
    for (const tile of tiles) {
      let pixels = captured[plane].get(tile);
      if (!pixels) {
        const { packed, stored } = await next(tile);
        const own = plane === 'pixels' ? packTile(unpackTile(packed)) : packMaskTile(unpackMaskTile(packed));
        // Tiles of an older build may be packed or stored otherwise than this one would.
        pixels = await capture(own, isCompressedTile(stored) && sameBytes(own, packed) ? stored : undefined);
        captured[plane].set(tile, pixels);
      }

      yield pixels;
    }
  };
  const loadPlane = async (plane: Map<string, TileData>, listed: readonly { key: string; tile: number }[], kind: keyof typeof captured) => {
    let index = 0;
    for await (const pixels of loadAll(listed.map(({ tile }) => tile), kind)) {
      plane.set(listed[index++]!.key, pixels);
    }
  };
  /** Fills in `nodes`. Restoring puts them in canonical order, so the index is matched by id, which it has checked are unique. */
  const loadNodes = async (nodes: readonly DocumentNode[], layers: readonly IndexedLayer[], onLayer?: (layer: Layer) => Promise<void>) => {
    const tilesOf = new Map(layers.map((layer) => [layer.id, layer]));
    for (const node of nodes) {
      const listed = tilesOf.get(node.id)!;
      if (node.kind !== 'group') {
        await loadPlane(node.tiles, listed.tiles ?? [], 'pixels');
        // What is drawn from its shapes is shown without its pixels.
        if (node.tiles.size && !drawsShapes(node)) {
          await onLayer?.(node);
        }
      }

      if (node.mask) {
        // Coverage tiles of only `outside` are left out by `restoreDocument`; those listed are read.
        const kept = new Set(node.mask.tiles.keys());
        node.mask.tiles.clear();
        await loadPlane(node.mask.tiles, (listed.mask?.tiles ?? []).filter(({ key }) => kept.has(key)), 'coverage');
      }
    }
  };
  const loadCut = async <Cut extends { pieces: readonly TileData[] }>(cut: Cut, pieces: readonly number[]): Promise<Cut> => {
    const loaded: TileData[] = [];
    for await (const pixels of loadAll(pieces, 'pixels')) {
      loaded.push(pixels);
    }

    return { ...cut, pieces: loaded };
  };
  const loadContents = async (contents: SmartContents, listed: IndexedContents): Promise<SmartContents> => {
    await loadNodes(contents.nodes, listed.layers);
    return { ...contents, ...(contents.psdSource && { psdSource: await loadCut(contents.psdSource, listed.psdSource!.pieces) }) };
  };
  await loadNodes(drawing.nodes, indexed.layers, onLayer);
  if (drawing.psdSource) {
    drawing.psdSource = await loadCut(drawing.psdSource, psdSource!.pieces);
  }

  if (drawing.brushImages) {
    const images = new Map(drawing.brushImages);
    for (const { id, pieces } of brushImages!) {
      images.set(id, await loadCut(images.get(id)!, pieces));
    }

    drawing.brushImages = images;
  }

  if (drawing.pictures) {
    const files = new Map(drawing.pictures);
    for (const { id, pieces, contents } of pictures!) {
      const file = await loadCut(files.get(id)!, pieces);
      files.set(id, contents ? { ...file, contents: await loadContents(file.contents!, contents) } : file);
    }

    drawing.pictures = files;
  }

  for (const [index, at] of (drawing.opened ?? []).entries()) {
    at.contents = await loadContents(at.contents, opened![index]!.contents);
  }

  return drawing;
}

/**
 * Reads byte ranges of `file` below `limit` through one window of at least `RANGE_WINDOW_BYTES`, refilled from the
 * requested start whenever a range falls outside it. Every Blob read has a fixed cost, about 70 ms for a file chosen
 * on Android Chrome, so reading thousands of tiles one slice at a time took minutes; tiles are written in the order
 * they are read, so one window serves many of them. Returns a copy, so a kept tile does not retain the window.
 */
function createRangeReader(file: Blob, limit: number) {
  let windowStart = 0;
  let window = new Uint8Array(0);
  let last: Promise<unknown> = Promise.resolve();
  // One after another, however many are asked for at once: they share the window.
  return (start: number, end: number): Promise<Uint8Array> => {
    const range = last.then(() => read(start, end));
    last = range.catch(() => {});
    return range;
  };

  async function read(start: number, end: number) {
    if (start < windowStart || end > windowStart + window.byteLength) {
      windowStart = start;
      window = new Uint8Array(
        await file.slice(start, Math.min(limit, Math.max(end, start + RANGE_WINDOW_BYTES))).arrayBuffer()
      );
    }

    return window.slice(start - windowStart, end - windowStart);
  }
}

/** Whether both hold the same bytes, a word at a time: this looks at every pixel of a file that is opened. */
function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.byteLength !== b.byteLength) {
    return false;
  }

  const [one, other] = [a, b].map((bytes) => {
    const aligned = bytes.byteOffset % 4 ? bytes.slice() : bytes;
    return new Uint32Array(aligned.buffer, aligned.byteOffset, aligned.byteLength >> 2);
  }) as [Uint32Array, Uint32Array];
  for (let index = 0; index < one.length; index++) {
    if (one[index] !== other[index]) {
      return false;
    }
  }

  for (let index = one.length * 4; index < a.byteLength; index++) {
    if (a[index] !== b[index]) {
      return false;
    }
  }

  return true;
}

/** A plane's tiles in the index: each key and the index entry holding its pixels. */
const indexedTiles = z.array(z.object({ key: z.string(), tile: z.number().int().nonnegative() }));

/**
 * The version 4 to 14 tile index and the layers' references into it; the rest is validated by `restoreDocument`. A
 * folder has no `tiles`.
 */
const indexedLayer = z.looseObject({
  id: z.string(),
  tiles: indexedTiles.optional(),
  mask: z.looseObject({ tiles: indexedTiles }).optional()
});
const indexedPieces = z.looseObject({ pieces: z.array(z.number().int().nonnegative()) });
const indexedContents = z.looseObject({ layers: z.array(indexedLayer), psdSource: indexedPieces.optional() });
type IndexedLayer = z.infer<typeof indexedLayer>;
type IndexedContents = z.infer<typeof indexedContents>;
const indexSchema = z
  .object({
    version: z.union([z.literal(4), z.literal(5), z.literal(6), z.literal(7), z.literal(8), z.literal(9), z.literal(10), z.literal(11), z.literal(12), z.literal(13), z.literal(14), z.literal(15), z.literal(16), z.literal(17), z.literal(18), z.literal(19), z.literal(20), z.literal(21), z.literal(22), z.literal(23), z.literal(24), z.literal(25), z.literal(26)]),
    psdSource: indexedPieces.optional(),
    brushImages: z.array(indexedPieces.extend({ id: z.string() })).optional(),
    pictures: z.array(indexedPieces.extend({ id: z.string(), contents: indexedContents.optional() })).optional(),
    opened: z.array(z.looseObject({ contents: indexedContents })).optional(),
    tiles: z.array(
      z.object({
        offset: z.number().int().nonnegative(),
        length: z.number().int().positive().max(TILE_BYTES),
        byteLength: z.number().int().min(8).max(TILE_BYTES)
      })
    ),
    layers: z.array(indexedLayer)
  })
  .refine(
    ({ tiles, layers, psdSource, brushImages = [], pictures = [], opened = [] }) => {
      const contents = [...pictures, ...opened].flatMap(({ contents }) => (contents ? [contents as IndexedContents] : []));
      const cuts = [psdSource, ...brushImages, ...pictures, ...contents.map(({ psdSource }) => psdSource)];
      return cuts.every((cut) => cut?.pieces.every((tile) => tile < tiles.length) ?? true) &&
        [layers, ...contents.map(({ layers }) => layers)].flat().every((layer) =>
          [...(layer.tiles ?? []), ...(layer.mask?.tiles ?? [])].every(({ tile }) => tile < tiles.length)
        );
    },
    {
      message: 'A layer refers to a missing tile.'
    }
  );

const MAGIC_V3 = new TextEncoder().encode('PAINT3\r\n');
const MAGIC_V4 = new TextEncoder().encode('PAINT4\r\n');
const MAGIC_V5 = new TextEncoder().encode('PAINT5\r\n');
const MAGIC_V6 = new TextEncoder().encode('PAINT6\r\n');
const MAGIC_V7 = new TextEncoder().encode('PAINT7\r\n');
const MAGIC_V8 = new TextEncoder().encode('PAINT8\r\n');
const MAGIC_V9 = new TextEncoder().encode('PAINT9\r\n');
const MAGIC_V10 = new TextEncoder().encode('PAINT10\n');
const MAGIC_V11 = new TextEncoder().encode('PAINT11\n');
const MAGIC_V12 = new TextEncoder().encode('PAINT12\n');
const MAGIC_V13 = new TextEncoder().encode('PAINT13\n');
const MAGIC_V14 = new TextEncoder().encode('PAINT14\n');
const MAGIC_V15 = new TextEncoder().encode('PAINT15\n');
const MAGIC_V16 = new TextEncoder().encode('PAINT16\n');
const MAGIC_V17 = new TextEncoder().encode('PAINT17\n');
const MAGIC_V18 = new TextEncoder().encode('PAINT18\n');
const MAGIC_V19 = new TextEncoder().encode('PAINT19\n');
const MAGIC_V20 = new TextEncoder().encode('PAINT20\n');
const MAGIC_V21 = new TextEncoder().encode('PAINT21\n');
const MAGIC_V22 = new TextEncoder().encode('PAINT22\n');
const MAGIC_V23 = new TextEncoder().encode('PAINT23\n');
const MAGIC_V24 = new TextEncoder().encode('PAINT24\n');
const MAGIC_V25 = new TextEncoder().encode('PAINT25\n');
const MAGIC_V26 = new TextEncoder().encode('PAINT26\n');
/** The metadata's offset (64 bits), its length (32 bits), then this end marker. */
const TRAILER_MAGIC = new TextEncoder().encode('P4IX');
const TRAILER_BYTES = 16;
const MAX_HEADER = 32 * 1048576;
const RANGE_WINDOW_BYTES = 8 * 1048576;
const PLACEHOLDER_ID = '00000000-0000-4000-8000-000000000000';
