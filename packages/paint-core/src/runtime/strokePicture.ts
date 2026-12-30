import { TILE_SIZE } from '../brush';
import type { PaintStrokes, StrokePicture } from '../composition/documentEdit';
import type { BrushStroke } from '../lineStrokes';
import { invertMatrix, multiplyMatrix, type ShapeMatrix } from '../shapeMatrix';
import type { Print, PrintLook } from '../strokePrint';
import { packTile, tileCoordinates, tileHasAlpha, unpackTile, type TileData } from '../tilePixels';
import { printLook } from '../vectorBrush';
import { outlineBounds, type ShapeBounds, type VectorShape } from '../vectorShapes';
import { loadTile } from './storageService';
import { brushStroke, reachOf, roughTile, type StrokeLayerRuntime } from './strokeLayerService';
import { hasPrints, printsOf } from './strokePrints';
import { onTop, placedStrokes } from './strokeSketch';

type Layer = Parameters<PaintStrokes>[0];

/** A picture with what it was made of. */
export type KnownPicture = { of: readonly VectorShape[]; ids: ReadonlySet<string>; known: number; picture: StrokePicture };

/**
 * The strokes `ids` of `layer` as one picture, to be shown wherever they are put together. As long as some of them were not
 * painted yet it has the others, and it does not tell the rest of the layer.
 */
export async function strokePicture(runtime: StrokeLayerRuntime, layer: Layer, ids: ReadonlySet<string>): Promise<StrokePicture> {
  const { strokeLayers } = runtime;
  const strokes = layer.shapes.map(brushStroke);
  const all = strokes.every(({ id }) => ids.has(id));
  const { altered, needed } = await around(runtime, strokes, ids);
  const known = needed.filter(({ own }) => hasPrints(runtime, own));
  const before = strokeLayers.picture;
  if (before?.of === layer.shapes && before.known === known.length && before.ids.size === ids.size && [...ids].every((id) => before.ids.has(id))) {
    return before.picture;
  }

  const load = async (key: string) => { const tile = layer.tiles.get(key); return tile && unpackTile(await loadTile(runtime, tile)); };
  let picture: StrokePicture;
  if (all) {
    const tiles = new Map<string, Uint8Array>();
    for (const key of layer.tiles.keys()) {
      tiles.set(key, packTile((await load(key))!));
    }

    picture = { tiles, rest: new Map([...layer.tiles.keys()].map((key) => [key, undefined])) };
  } else {
    const looks = new Map<BrushStroke, { prints: ReadonlyMap<string, Print>; look: PrintLook }>();
    for (const { stroke, own } of known) {
      const prints = await printsOf(runtime, own);
      looks.set(stroke, { look: printLook(own.stroke.brush)!, prints: own === stroke ? prints : await colored(prints, load) });
    }

    const lay = async (these: readonly { stroke: BrushStroke }[]) => {
      const keys = [...altered];
      const states = await runtime.frame.renderer!.layPrints(keys.map((key) => {
        const prints = these.flatMap(({ stroke }) => { const { prints, look } = looks.get(stroke)!; const print = prints.get(key); return print ? [{ print, look }] : []; });
        return { base: undefined, prints, after: [prints.length] };
      }));
      return new Map(keys.map((key, index) => [key, tileHasAlpha(states[index]![0]!) ? packTile(states[index]![0]!) : undefined] as const));
    };
    const tiles = await lay(known.filter(({ stroke }) => ids.has(stroke.id)));
    picture = {
      tiles: new Map([...tiles].flatMap(([key, tile]) => (tile ? [[key, tile] as const] : []))),
      rest: known.length === needed.length ? await lay(known.filter(({ stroke }) => !ids.has(stroke.id))) : undefined
    };
  }

  strokeLayers.picture = { of: layer.shapes, ids: new Set(ids), known: known.length, picture };
  return picture;
}

/** The strokes that have to be painted by themselves before the picture of `ids` is complete, bottom to top. */
export async function unprinted(runtime: StrokeLayerRuntime, shapes: readonly VectorShape[], ids: ReadonlySet<string>): Promise<BrushStroke[]> {
  return (await around(runtime, shapes.map(brushStroke), ids)).needed.flatMap(({ own }) => (hasPrints(runtime, own) ? [] : [own]));
}

/**
 * The tiles that the strokes `ids` mark, and all strokes that do, each with what stands for it in a picture. Those that
 * filter what lies under them have nothing to show by themselves. All strokes together need none: they are the layer.
 */
async function around(runtime: StrokeLayerRuntime, strokes: readonly BrushStroke[], ids: ReadonlySet<string>) {
  const altered = new Set<string>();
  const needed: { stroke: BrushStroke; own: BrushStroke }[] = [];
  if (strokes.every(({ id }) => ids.has(id))) {
    return { altered, needed };
  }

  for (const stroke of strokes.filter(({ id }) => ids.has(id))) {
    (await reachOf(runtime, stroke)).marks.forEach((key) => altered.add(key));
  }

  for (const stroke of strokes) {
    const own = onTop(runtime, stroke);
    if (own && [...(await reachOf(runtime, stroke)).marks].some((key) => altered.has(key))) {
      needed.push({ stroke, own });
    }
  }

  return { altered, needed };
}

/** The marks `prints` of a stroke that takes its paint from the drawing, in the colors that the drawing has there. */
async function colored(prints: ReadonlyMap<string, Print>, load: (key: string) => Promise<Uint8Array | undefined>): Promise<Map<string, Print>> {
  const own = new Map<string, Print>();
  for (const [key, { x, y, width, height, pixels }] of prints) {
    const tile = await load(key);
    if (tile) {
      const colors = new Uint8Array(width * height * 4);
      const depth = pixels.length / (width * height);
      for (let index = 0; index < width * height; index++) {
        const at = ((y + Math.floor(index / width)) * TILE_SIZE + x + (index % width)) * 4;
        const alpha = tile[at + 3]!;
        const cover = pixels[index * depth + depth - 1]!;
        if (alpha && cover) {
          for (let channel = 0; channel < 3; channel++) {
            colors[index * 4 + channel] = Math.round((tile[at + channel]! * cover) / alpha);
          }

          colors[index * 4 + 3] = cover;
        }
      }

      own.set(key, { x, y, width, height, pixels: colors });
    }
  }

  return own;
}

/**
 * Has `layer` hold `next`, in which the strokes `ids` were put elsewhere together, as `matrix` puts points of the drawing.
 * No brush goes along them for that: the tiles show their picture there, over all others, and are rough.
 */
export async function placeStrokes(
  runtime: StrokeLayerRuntime, layer: Layer, next: readonly VectorShape[], ids: ReadonlySet<string>, matrix: ShapeMatrix
): ReturnType<PaintStrokes> {
  const picture = await strokePicture(runtime, layer, ids);
  const byId = new Map(layer.shapes.map((shape) => [shape.id, shape]));
  const [a, b, c, d] = matrix;
  const growth = Math.max(1, Math.hypot(a, b), Math.hypot(c, d));
  // What is only moved keeps its paint. All others are followed again before they are painted.
  const strokes = a === 1 && !b && !c && d === 1
    ? await placedStrokes(runtime, layer.shapes, next)
    : next.map((shape) => (ids.has(shape.id) ? foreseen(brushStroke(shape), brushStroke(byId.get(shape.id)!), growth) : brushStroke(shape)));
  const placed = await placedTiles(runtime, picture.tiles, matrix);
  const { rest } = picture;
  return roughLayer(runtime, layer, strokes, ids, { under: rest ?? new Map(), whole: !!rest, over: placed });
}

/**
 * A layer that holds `strokes` instead, of which those called `ids` changed, with tiles that show nearly that: `over` on
 * top of `under`, or of what the layer has where that says nothing. `whole` says that `under` is without those strokes
 * wherever they were. All tiles that what changed comes into are rough.
 */
export async function roughLayer(runtime: StrokeLayerRuntime, layer: Layer, strokes: readonly BrushStroke[], ids: ReadonlySet<string>, { under, whole, over }: {
  under: ReadonlyMap<string, TileData | undefined>; whole: boolean; over: ReadonlyMap<string, Uint8Array>;
}): ReturnType<PaintStrokes> {
  const altered = new Set([...under.keys(), ...over.keys()]);
  if (!whole) {
    for (const shape of layer.shapes.filter(({ id }) => ids.has(id))) {
      (await reachOf(runtime, shape)).marks.forEach((key) => altered.add(key));
    }
  }

  for (const { stroke: { brush } } of strokes.filter(({ id }) => ids.has(id))) {
    tilesOf(brush.painted ?? { left: 0, top: 0, right: 0, bottom: 0 }).forEach((key) => altered.add(key));
  }

  const first = strokes.findIndex(({ id }) => ids.has(id));
  for (const stroke of strokes.slice(first).filter((stroke) => !ids.has(stroke.id) && !printLook(stroke.stroke.brush))) {
    const { marks, reads = [] } = await reachOf(runtime, stroke);
    if ([...marks, ...reads].some((key) => altered.has(key))) {
      marks.forEach((key) => altered.add(key));
    }
  }

  const keys = [...altered];
  const all = { x: 0, y: 0, width: TILE_SIZE, height: TILE_SIZE };
  const states = await runtime.frame.renderer!.layPrints(await Promise.all(keys.map(async (key) => {
    const base = under.has(key) ? under.get(key) : layer.tiles.get(key);
    const pixels = over.get(key);
    return {
      base: base && unpackTile(await loadTile(runtime, base)),
      prints: pixels ? [{ print: { ...all, pixels }, look: { mode: 'Nrml', linear: false, erases: false, keepsAlpha: false } }] : [],
      after: [pixels ? 1 : 0]
    };
  })));
  return { shapes: strokes, tiles: new Map(keys.map((key, index) => [key, roughTile(tileHasAlpha(states[index]![0]!) ? packTile(states[index]![0]!) : undefined)] as const)) };
}

/** `stroke`, which was `before` and is `growth` times as thick now, with a box that has room for all its marks where it is now. */
export function foreseen(stroke: BrushStroke, before: BrushStroke, growth: number): BrushStroke {
  const { painted, foreseen: _, ...brush } = stroke.stroke.brush;
  const old = before.stroke.brush.painted;
  if (!old) {
    return { ...stroke, stroke: { ...stroke.stroke, brush } };
  }

  // Marks reach over the line by the size of the tip, and as far as it scatters them, whichever way the line turns.
  const [line, now] = [outlineBounds(before), outlineBounds(stroke)];
  const over = Math.max(line.left - old.left, line.top - old.top, old.right - line.right, old.bottom - line.bottom, 0) * growth * Math.SQRT2 + 1;
  const box = { left: now.left - over, top: now.top - over, right: now.right + over, bottom: now.bottom + over };
  return { ...stroke, stroke: { ...stroke.stroke, brush: { ...brush, painted: box, foreseen: true } } };
}

function tilesOf({ left, top, right, bottom }: ShapeBounds): string[] {
  const keys: string[] = [];
  for (let y = Math.floor(top / TILE_SIZE); y * TILE_SIZE < bottom; y++) {
    for (let x = Math.floor(left / TILE_SIZE); x * TILE_SIZE < right; x++) {
      keys.push(`${x},${y}`);
    }
  }

  return keys;
}

/** The picture `tiles` as `matrix` puts it. */
async function placedTiles(runtime: StrokeLayerRuntime, tiles: ReadonlyMap<string, Uint8Array>, matrix: ShapeMatrix): Promise<Map<string, Uint8Array>> {
  const [a, b, c, d] = matrix;
  if (tiles.size && Math.max(Math.hypot(a, b), Math.hypot(c, d)) < 0.5) {
    // The filter takes in a few tiles at most, so what gets much smaller does so in steps.
    return placedTiles(runtime, await placedTiles(runtime, tiles, [0.5, 0, 0, 0.5, 0, 0]), multiplyMatrix(matrix, [2, 0, 0, 2, 0, 0]));
  }

  const back = invertMatrix(matrix);
  const placed = new Map<string, Uint8Array>();
  if (!tiles.size || !back) {
    return placed;
  }

  const wanted = new Set<string>();
  for (const key of tiles.keys()) {
    const [column, row] = tileCoordinates(key);
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => {
      const [px, py] = [(column + x!) * TILE_SIZE, (row + y!) * TILE_SIZE];
      return [matrix[0] * px + matrix[2] * py + matrix[4], matrix[1] * px + matrix[3] * py + matrix[5]] as const;
    });
    const [xs, ys] = [corners.map(([x]) => x / TILE_SIZE), corners.map(([, y]) => y / TILE_SIZE)];
    for (let y = Math.floor(Math.min(...ys)); y < Math.max(...ys); y++) {
      for (let x = Math.floor(Math.min(...xs)); x < Math.max(...xs); x++) {
        wanted.add(`${x},${y}`);
      }
    }
  }

  const targets = new Map([...wanted].map((key) => {
    const [x, y] = tileCoordinates(key).map((at) => at * TILE_SIZE) as [number, number];
    return [key, { area: { left: x, top: y, right: x + TILE_SIZE, bottom: y + TILE_SIZE } }] as const;
  }));
  const [ia, ib, ic, id, ie, iff] = back;
  const drawn = await runtime.frame.renderer!.resampleTiles({ tiles, channels: 4 }, [ia, ic, ie, ib, id, iff, 0, 0, 1], targets, (key, pixels) => {
    if (tileHasAlpha(pixels)) {
      placed.set(key, pixels.slice());
    }
  });
  if (!drawn) {
    throw new Error('These strokes cannot be put there. Try it in smaller steps.');
  }

  return placed;
}
