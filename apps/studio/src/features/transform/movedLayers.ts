import { TILE_SIZE } from '@taperpaint/core/brush';
import type { Point } from '@taperpaint/core/camera';
import type { DocumentEditContext, DocumentEditResult } from '@taperpaint/core/composition/documentEdit';
import { MAX_DOCUMENT_BYTES, type DocumentNode, type LayerContent, type TileChange } from '@taperpaint/core/document';
import { packMaskTile, type LayerMask } from '@taperpaint/core/layerMask';
import { movePsdText } from '@taperpaint/core/psdText';
import type { SmartObject } from '@taperpaint/core/smartObject';
import { shiftTiles } from '@taperpaint/core/shiftTiles';
import { tileCoordinates, type TileData } from '@taperpaint/core/tilePixels';
import { multiplyProjective, type Projective } from '@taperpaint/core/resample/projective';
import { workYield } from '@taperpaint/core/resample/transformRaster';
import { moveShapeBy } from '@taperpaint/core/vectorShapes';

/**
 * The step that puts whole `nodes` of the drawing `by` whole pixels elsewhere, without a loss: their pixels, the masks
 * linked to them, and the shapes, the picture or the text that these are of. What is in a folder is a node of its own.
 */
export async function movedLayers(
  context: DocumentEditContext, nodes: readonly DocumentNode[], by: Point, how: MoveHow
): Promise<DocumentEditResult> {
  const changes: TileChange[] = [];
  const content: LayerContent[] = [];
  const overviews: NonNullable<DocumentEditResult['overviews']>[number][] = [];
  for (const node of nodes) {
    if (node.kind !== 'group') {
      const moved = await movedPixels(context, node, by, how);
      changes.push(...moved.changes);
      content.push(...moved.content);
      overviews.push(...moved.overviews);
    }

    if (node.mask?.linked) {
      changes.push(...(await movedMask(context, node.mask, by, how)));
    }
  }

  how.check?.();
  return { changes, content, overviews };
}

/**
 * How to go about it. `stage` keeps a tile that was made; see `stagedBeyondBudget` for layers of any size. `lifted` has
 * tiles that are in memory already, by what the drawing keeps of them. `check` throws where nobody wants the result any more.
 */
export type MoveHow = {
  stage: (pixels: Uint8Array) => Promise<TileData>;
  lifted?: ReadonlyMap<TileData, Uint8Array>;
  check?: () => void;
};

type Raster = Exclude<DocumentNode, { kind: 'group' }>;

async function movedPixels(context: DocumentEditContext, layer: Raster, by: Point, how: MoveHow) {
  const { id: layerId, tiles, shapes, smartObject, psd } = layer;
  if (layer.strokes && shapes) {
    const placed = shapes.map((shape) => moveShapeBy(shape, by.x, by.y));
    const drawn = await context.placeStrokes!({ shapes, tiles }, placed, new Set(shapes.map(({ id }) => id)), [1, 0, 0, 1, by.x, by.y]);
    const changes = [...drawn.tiles].map(([key, after]): TileChange => ({ layerId, key, before: tiles.get(key), after }));
    return { changes: changes.filter(({ before, after }) => before || after), content: [{ layerId, shapes: drawn.shapes }], overviews: [] };
  }

  /** The new tiles, until the coarse image is made of them. */
  const made = new Map<TileData, Uint8Array>();
  const changes = await shiftedTiles(context, { layerId, original: tiles }, by, {
    ...how,
    async stage(pixels) {
      const tile = await how.stage(pixels);
      made.set(tile, pixels);
      return tile;
    }
  });
  const loaded = new Map(changes.map(({ key, after }) => [key, after && (made.get(after) ?? how.lifted?.get(after))]));
  const overview = changes.length >= 16 ? await context.floating.prepareOverview?.(layerId, changes, how.check, (key) => loaded.get(key)) : undefined;
  const content: LayerContent[] = shapes
    ? [{ layerId, shapes: shapes.map((shape) => moveShapeBy(shape, by.x, by.y)) }]
    : smartObject
      ? [{ layerId, smartObject: placedAt(smartObject, [1, 0, by.x, 0, 1, by.y, 0, 0, 1]) }]
      : psd?.content === 'text' && psd.text
        ? [{ layerId, text: movePsdText(psd.text, [1, 0, 0, 1, by.x, by.y]) }]
        : [];
  return { changes, content, overviews: overview ? [overview] : [] };
}

/** `source` where `matrix` puts it. */
export function placedAt(source: SmartObject, matrix: Projective): SmartObject {
  return { ...source, matrix: multiplyProjective(matrix, [...source.matrix]) };
}

/** The tiles of a mask moved, as changes of it. */
export async function movedMask(context: DocumentEditContext, mask: LayerMask, by: Point, how: MoveHow): Promise<TileChange[]> {
  const { id, outside, tiles } = mask;
  const keys = new Map([...tiles].map(([key, tile]) => [tile, key]));
  const read = async (tile: TileData) => how.lifted?.get(tile) ?? packMaskTile(await context.readCoverage(mask, keys.get(tile)!));
  return changesOf(id, tiles, await shiftTiles(tiles, { dx: by.x, dy: by.y, outside }, pacing(read, how.check), how.stage));
}

/** The changes that have a layer hold `tiles`, its `original` ones if not said, moved in place of the original. */
export async function shiftedTiles(
  context: DocumentEditContext,
  { layerId, original, tiles = original }: { layerId: string; original: ReadonlyMap<string, TileData>; tiles?: ReadonlyMap<string, TileData> },
  by: Point, { stage, lifted, check }: MoveHow
): Promise<TileChange[]> {
  checkReach(tiles.keys(), by);
  const read = async (tile: TileData) => lifted?.get(tile) ?? (await context.readTile(tile));
  return changesOf(layerId, original, await shiftTiles(tiles, { dx: by.x, dy: by.y }, pacing(read, check), stage));
}

/** Throws where tiles would go beyond what a place can be told exactly. */
export function checkReach(keys: Iterable<string>, by: Point) {
  for (const key of keys) {
    const [x, y] = tileCoordinates(key);
    if (!Number.isSafeInteger(x * TILE_SIZE + by.x) || !Number.isSafeInteger(y * TILE_SIZE + by.y)) {
      throw new Error('The pixels cannot move that far.');
    }
  }
}

/** Reads and leaves the thread to others once in a while. */
function pacing(read: (tile: TileData) => Promise<Uint8Array>, check: (() => void) | undefined) {
  const pause = workYield(check);
  return async (tile: TileData) => {
    check?.();
    const pixels = await read(tile);
    await pause();
    return pixels;
  };
}

function changesOf(layerId: string, before: ReadonlyMap<string, TileData>, after: ReadonlyMap<string, TileData>): TileChange[] {
  return [...new Set([...before.keys(), ...after.keys()])].map((key) => ({ layerId, key, before: before.get(key), after: after.get(key) }));
}

/**
 * Keeps tiles in memory as far as one document budget goes, from where the views can show them soonest, and the rest in
 * storage: many large layers at once need not fit.
 */
export function stagedBeyondBudget({ stageTile }: Pick<DocumentEditContext, 'stageTile'>): MoveHow['stage'] {
  let available = MAX_DOCUMENT_BYTES;
  return async (pixels) => {
    available -= pixels.byteLength;
    return available < 0 ? stageTile(pixels) : pixels;
  };
}

/**
 * Lets through what fits in memory beside `source`: one document budget more than that. The runtime commits a single
 * atomic list, so a runaway zoom would exhaust memory before the document gets to check its own limits. Paged layers can
 * already exceed the budget, so there is room for their existing size.
 */
export function resultBudget(source: ReadonlyMap<string, TileData>) {
  let available = MAX_DOCUMENT_BYTES;
  for (const tile of source.values()) {
    available += tile.byteLength;
  }

  return (tile: Uint8Array) => {
    available -= tile.byteLength;
    if (available < 0) {
      throw new Error('The transform needs too much memory. Reduce its scale.');
    }

    return tile;
  };
}
