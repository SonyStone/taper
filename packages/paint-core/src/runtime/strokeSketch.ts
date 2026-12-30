import { attempt } from '../asyncResult';
import { TILE_SIZE } from '../brush';
import type { PaintStrokes } from '../composition/documentEdit';
import type { BrushStroke } from '../lineStrokes';
import { shownThrough, type PaintOnTop } from '../shownThrough';
import type { Print, PrintLook } from '../strokePrint';
import { packTile, tileCoordinates, tileHasAlpha, unpackTile, type TileData } from '../tilePixels';
import { brushErases, brushReads, paintingAs, printLook } from '../vectorBrush';
import type { VectorShape } from '../vectorShapes';
import { viewLod } from '../virtualPages';
import type { Command } from './context';
import type { RuntimeState } from './runtimeState';
import { loadTile } from './storageService';
import { strokePicture, unprinted } from './strokePicture';
import { unknownStrokes } from './strokeSources';
import { forgetPrints, movePrints, printsOf } from './strokePrints';
import { brushStroke, changesOf, largeBrush, measuredAll, paintTiles, reachOf, rememberedTiles, type Fold, type StrokeLayerRuntime } from './strokeLayerService';

/**
 * What `paintStrokes` would paint, roughly, to show a change while a pen makes it: however many strokes lie over those
 * that change, only these are painted, and show through as much as the ones over them let show. That is nearly the same
 * for strokes that paint or erase. What a stroke smeared stays as it was meanwhile, and hides what changes under it; one
 * that blurs or sharpens leaves that alone. Strokes of large brushes are painted a level coarser than the view, which is
 * hard to see on something that moves and saves most of what they take.
 *
 * Where it is not known yet what lies under and over the strokes that change, as after a drawing was opened, these show on
 * top of the drawing as it is, while `prepareStrokes` finds that out.
 */
export async function sketchStrokes(
  runtime: PreparationRuntime & StrokeLayerRuntime & Pick<RuntimeState, 'view'>, before: Parameters<PaintStrokes>[0], next: readonly VectorShape[]
): ReturnType<PaintStrokes> {
  const { shapes } = before;
  const least = Math.min(shapes.length, next.length);
  const first = shapes.findIndex((shape, index) => shape !== next[index]);
  let same = 0;
  while (same < least && shapes.at(-1 - same) === next.at(-1 - same)) {
    same++;
  }

  const sketch = sketchOf(runtime, shapes, first < 0 ? shapes.length : first, shapes.length - same);
  const strokes = await placedStrokes(runtime, shapes, next.slice(0, next.length - same));
  const change = await changesOf(runtime, sketch.old, strokes);
  // A stroke that smears or blurs also takes in what lies beside its marks.
  const read = await Promise.all(strokes.filter((stroke) => change.affected.has(stroke)).map(async (stroke) => [...(await reachOf(runtime, stroke)).reads ?? []]));
  const kept = new Set(sketch.old);
  const lod = viewLod(runtime.view.camera.zoom, runtime.view.dpr) + 1;
  const changed = strokes.filter((stroke) => !kept.has(stroke));
  // The step of a drag before this one had other strokes, which are shown no more.
  sketch.shown.filter((stroke) => !changed.includes(stroke)).forEach((stroke) => forgetPrints(runtime, stroke));
  sketch.shown = changed;
  const wanted = [...change.altered, ...read.flat()];
  sketch.blind = await isUnknown(runtime, sketch, strokes, wanted);
  if (sketch.blind) {
    schedulePreparation(runtime);
    return { shapes: [...strokes, ...sketch.over], tiles: await laidOnTop(runtime, before, changed, change.altered, lod) };
  }

  await learn(runtime, before, sketch, wanted);
  const { tiles: known } = sketch;
  const painted = await paintTiles(runtime, strokes, {
    rough: sketch.folds,
    lodOf: (stroke) => (!kept.has(stroke) && stroke.stroke.width! >= largeBrush ? lod : 0),
    ...change, before: { shapes: sketch.old, tiles: new Map([...known].flatMap(([key, { under }]) => (under ? [[key, under] as const] : []))), known }
  });
  const tiles = new Map<string, TileData | undefined>();
  for (const [key, own] of painted) {
    const { under, whole } = known.get(key)!;
    const top = sketch.tops.get(key);
    const pixels = own && (await loadTile(runtime, own));
    tiles.set(key, top ? shownThrough(whole, under && unpackTile(under), pixels && unpackTile(pixels), top) : pixels);
  }

  return { shapes: [...strokes, ...sketch.over], tiles };
}

/**
 * Whether a stroke other than those that change would have to be painted to know what the tiles `keys` hold without them, or
 * `prepareStrokes` is still finding that out for more of them than it does at once.
 */
async function isUnknown(runtime: StrokeLayerRuntime, { old, hidingOver, tiles, tops }: Sketch, strokes: readonly BrushStroke[], keys: readonly string[]) {
  const staying = new Set<VectorShape>(strokes);
  const { atHand } = runtime.strokeLayers;
  if (atHand && strokes.every((stroke) => old.includes(stroke) || atHand.ids.has(stroke.id)) && new Set(keys.filter((key) => !tiles.has(key))).size > preparedAtOnce) {
    return true;
  }

  const under = keys.filter((key) => !tiles.has(key));
  const top = keys.filter((key) => !tops.has(key));
  const stays = (stroke: BrushStroke) => staying.has(stroke);
  return (under.length > 0 && (await unknownStrokes(runtime, old as readonly BrushStroke[], under, stays)).some(stays)) ||
    (top.length > 0 && (await unknownStrokes(runtime, hidingOver, top, () => true)).length > 0);
}

/** The tiles `keys` of `layer` with `strokes` on top, whatever they should lie under. */
async function laidOnTop(
  runtime: StrokeLayerRuntime, layer: Parameters<PaintStrokes>[0], strokes: readonly BrushStroke[], keys: Iterable<string>, lod: number
): Promise<Map<string, TileData | undefined>> {
  const looks = new Map<BrushStroke, { prints: ReadonlyMap<string, Print>; look: PrintLook }>();
  for (const stroke of strokes) {
    // One that smears has no paint of its own to show yet; its marks show where it goes.
    const own = onTop(runtime, stroke);
    const look = own && printLook(own.stroke.brush);
    if (own && look) {
      looks.set(stroke, { prints: await printsOf(runtime, own, own.stroke.width! >= largeBrush ? lod : 0), look });
    }
  }

  const all = [...keys];
  const jobs = await Promise.all(all.map(async (key) => {
    const tile = layer.tiles.get(key);
    const prints = [...looks.values()].flatMap(({ prints, look }) => { const print = prints.get(key); return print ? [{ print, look }] : []; });
    return { base: tile && unpackTile(await loadTile(runtime, tile)), prints, after: [prints.length] };
  }));
  const tiles = await runtime.frame.renderer!.layPrints(jobs);
  return new Map(all.map((key, index) => [key, tileHasAlpha(tiles[index]![0]!) ? packTile(tiles[index]![0]!) : undefined]));
}

/**
 * `next` as strokes: those of `shapes` as they are, those that were only moved with their prints moved along, and others
 * with where they paint.
 */
export async function placedStrokes(runtime: StrokeLayerRuntime, shapes: readonly VectorShape[], next: readonly VectorShape[]): Promise<BrushStroke[]> {
  const known = new Set(shapes);
  const byId = new Map(shapes.map((shape) => [shape.id, shape]));
  const strokes: BrushStroke[] = [];
  for (const shape of next) {
    const from = known.has(shape) ? undefined : byId.get(shape.id);
    strokes.push((from && await movedStroke(runtime, brushStroke(from), brushStroke(shape))) ?? (await measuredAll(runtime, shapes, [shape]))[0]!);
  }

  return strokes;
}

/**
 * `stroke`, if all that sets it apart from `from` is that it was moved: by whole pixels, with its grain, so that its brush
 * need not go along it again. Undefined for any other.
 */
async function movedStroke(runtime: StrokeLayerRuntime, from: BrushStroke, stroke: BrushStroke): Promise<BrushStroke | undefined> {
  if (!printLook(from.stroke.brush) || !sameButPlace(from, stroke)) {
    return undefined;
  }

  const [dx, dy] = [4, 5].map((index) => Math.round(stroke.matrix[index]! - from.matrix[index]!)) as [number, number];
  const { painted: box, moved: before = { x: 0, y: 0 }, ...brush } = from.stroke.brush;
  const moved = { x: before.x + dx, y: before.y + dy };
  const [a, b, c, d, x, y] = from.matrix;
  const own: BrushStroke = {
    ...stroke, matrix: [a, b, c, d, x + dx, y + dy],
    stroke: { ...stroke.stroke, brush: {
      ...brush, ...((moved.x || moved.y) && { moved }),
      ...(box && { painted: { left: box.left + dx, top: box.top + dy, right: box.right + dx, bottom: box.bottom + dy } })
    } }
  };
  runtime.strokeLayers.reach.set(own, { marks: movePrints(runtime, await printsOf(runtime, from), own, dx, dy) });
  return own;
}

/** Whether the two strokes differ in nothing but where they lie. */
export function sameButPlace(a: BrushStroke, b: BrushStroke) {
  const look = ({ geometry, matrix, stroke: { brush: { trace, ...brush }, ...stroke } }: BrushStroke) => JSON.stringify([geometry, matrix.slice(0, 4), stroke, brush, trace?.of]);
  return a.stroke.brush.trace?.input === b.stroke.brush.trace?.input && look(a) === look(b);
}

/** Strokes of a layer that are likely to change next. */
export type StrokesAtHand = {
  layerId: string; ids: ReadonlySet<string>;
  /** Whether `prepareStrokes` is in the queue. */
  due: boolean;
  /** The strokes that were printed for them, some of which may have had to make room since. */
  printed: WeakSet<VectorShape>;
};

type PreparationRuntime = Pick<RuntimeState, 'enqueue' | 'strokeLayers'>;

/** Has the strokes that `command` names ready for `sketchStrokes`, in place of those from before. */
export function setStrokesAtHand(runtime: PreparationRuntime, { layerId, ids }: Pick<Command<'strokes-at-hand'>, 'layerId' | 'ids'>) {
  const { strokeLayers } = runtime;
  strokeLayers.atHand = ids.length ? { layerId, ids: new Set(ids), due: strokeLayers.atHand?.due ?? false, printed: new WeakSet() } : undefined;
  if (strokeLayers.atHand) {
    schedulePreparation(runtime);
  } else {
    strokeLayers.sketch = undefined;
  }
}

/** Has the strokes at hand made ready again, as after a change of the drawing. */
export function schedulePreparation({ enqueue, strokeLayers: { atHand } }: PreparationRuntime) {
  if (atHand && !atHand.due) {
    atHand.due = true;
    enqueue({ kind: 'prepare-strokes' });
  }
}

/**
 * Finds out what lies under and over the strokes at hand: first on the tiles that they paint on, then on those beside,
 * where a drag may take them. It has the brush go along one stroke there, or lays the prints of all of them on a few
 * tiles, and enqueues itself for the rest, so that a pen never waits for long.
 */
export async function prepareStrokes(runtime: StrokeLayerRuntime & PreparationRuntime & Pick<RuntimeState, 'edit' | 'stroke'>) {
  const { document, edit, frame, stroke, strokeLayers } = runtime;
  const { atHand } = strokeLayers;
  if (!atHand) {
    return;
  }

  atHand.due = false;
  const layer = document.layers.find(({ id }) => id === atHand.layerId);
  // What is under way shows first, and has them made ready again once it is kept.
  if (!layer?.strokes || !layer.shapes || stroke.strokeSession || (edit.tilePreview && !strokeLayers.sketch?.blind && (!strokeLayers.picture || !!strokeLayers.picture.picture.rest)) || !frame.renderer || frame.lost) {
    return;
  }

  const { shapes } = layer;
  const places = shapes.flatMap(({ id }, index) => (atHand.ids.has(id) ? [index] : []));
  if (!places.length) {
    return;
  }

  if (places.length > 1) {
    await preparePicture(runtime, { shapes, tiles: layer.tiles }, atHand);
    return;
  }

  const sketch = sketchOf(runtime, shapes, places[0]!, places.at(-1)! + 1);
  const own = new Set<string>();
  for (const place of places) {
    (await reachOf(runtime, shapes[place]!)).marks.forEach((key) => own.add(key));
  }

  const beside = [...own].flatMap((key) => {
    const [column, row] = tileCoordinates(key);
    return [-1, 0, 1].flatMap((down) => [-1, 0, 1].map((right) => `${column + right},${row + down}`));
  });
  const missing = [...new Set([...own, ...beside])].slice(0, rememberedTiles / 2).filter((key) => !sketch.tiles.has(key));
  if (missing.length) {
    const wanted = missing.some((key) => own.has(key)) ? missing.filter((key) => own.has(key)) : missing;
    const untried = (stroke: BrushStroke) => !atHand.printed.has(stroke);
    const under = (await unknownStrokes(runtime, sketch.below, wanted, untried)).find(untried);
    const others = [...sketch.old.slice(sketch.first).map(brushStroke).filter(({ stroke }) => printLook(stroke.brush)), ...sketch.hidingOver];
    const next = under ?? (await unknownStrokes(runtime, others, wanted, untried)).find(untried);
    if (next) {
      atHand.printed.add(next);
      if ((await attempt(() => findOut(runtime, under ? sketch.below : others, next))).ok) {
        schedulePreparation(runtime);
      }

      return;
    }

    const learned = await attempt(() => learn(runtime, { shapes, tiles: layer.tiles }, sketch, missing.slice(0, preparedAtOnce)));
    // A stroke that cannot be painted is told of once it is to change, not for being selected.
    if (learned.ok && missing.length > preparedAtOnce) {
      schedulePreparation(runtime);
    }
  }
}

/** Has the picture of several strokes ready, which shows wherever they are put together; one more of them with each call. */
async function preparePicture(runtime: StrokeLayerRuntime & PreparationRuntime, layer: Parameters<PaintStrokes>[0], atHand: StrokesAtHand) {
  const next = (await unprinted(runtime, layer.shapes, atHand.ids)).find((stroke) => !atHand.printed.has(stroke));
  if (!next) {
    await attempt(() => strokePicture(runtime, layer, atHand.ids));
    return;
  }

  atHand.printed.add(next);
  if ((await attempt(() => printsOf(runtime, next))).ok) {
    schedulePreparation(runtime);
  }
}

/** Has the brush go along `stroke`, one of `strokes`, for what painting them needs to know of it; see `unknownStrokes`. */
export async function findOut(runtime: StrokeLayerRuntime, strokes: readonly BrushStroke[], stroke: BrushStroke) {
  if (printLook(stroke.stroke.brush)) {
    await printsOf(runtime, stroke);
  } else {
    await paintTiles(runtime, strokes.slice(0, strokes.indexOf(stroke) + 1), { altered: (await reachOf(runtime, stroke)).marks, affected: new Set() });
  }
}

/** On how many tiles strokes are made ready before other work has its turn. */
const preparedAtOnce = 4;

/**
 * What stays the same while strokes of a layer change that lie between the place `first` and the end of `old`: the
 * strokes `of` the layer, those up to the topmost one that changes, `old`, and those `over` them, with their paint.
 */
export type Sketch = {
  of: readonly VectorShape[]; first: number; old: readonly VectorShape[]; tiles: Map<string, SketchTile>;
  /** What tiles held below strokes that change, roughly. */
  folds: Map<string, Fold>;
  /** Whether it was not known then what lies under and over them. */
  blind: boolean;
  /** The strokes that the latest look at a change showed in place of others. */
  shown: readonly BrushStroke[];
  /** The strokes below the first that changes, and what stands for those over the last; see `onTop`. */
  below: readonly BrushStroke[]; hidingOver: readonly BrushStroke[];
  over: readonly VectorShape[]; tops: Map<string, PaintOnTop | undefined>;
};

/** A tile as the drawing has it, `whole`, and as the strokes up to the topmost one that changes left it. */
type SketchTile = { whole: Uint8Array | undefined; under: Uint8Array | undefined };

/** What is known for a change of the strokes from the place `first` up to `end`, going on from what was before. */
function sketchOf(runtime: StrokeLayerRuntime, shapes: readonly VectorShape[], first: number, end: number): Sketch {
  const { strokeLayers } = runtime;
  const known = strokeLayers.sketch;
  const over = shapes.slice(end);
  const alike = known?.over.length === over.length && over.every((shape, index) => shape === known.over[index]);
  if (known && alike && known.of === shapes && known.tiles.size <= rememberedTiles) {
    if (first < known.first) {
      known.first = first;
      known.below = shapes.slice(0, first).map(brushStroke);
    }

    return known;
  }

  // One of those shown last may be in the drawing now.
  known?.shown.filter((stroke) => !shapes.includes(stroke)).forEach((stroke) => forgetPrints(runtime, stroke));
  // Once a change is kept, the strokes over it are the same for the next one.
  const tops = alike && known!.tops.size <= rememberedTiles ? known!.tops : new Map<string, PaintOnTop | undefined>();
  return strokeLayers.sketch = {
    below: shapes.slice(0, first).map(brushStroke), hidingOver: alike ? known!.hidingOver : over.flatMap((stroke) => onTop(runtime, brushStroke(stroke)) ?? []),
    of: shapes, first, old: shapes.slice(0, end), tiles: new Map(), folds: new Map(), blind: false, shown: [], over, tops
  };
}

/** Has `sketch` know the tiles `keys` of the layer `layer`. */
async function learn(runtime: StrokeLayerRuntime, layer: Parameters<PaintStrokes>[0], { below, old, over, tiles, tops }: Sketch, keys: readonly string[]) {
  const altered = new Set(keys.filter((key) => !tiles.has(key)));
  if (!altered.size) {
    return;
  }

  // What lies under the strokes that change is remembered, so that only these are painted from now on.
  await paintTiles(runtime, below, { altered, affected: new Set(), keep: true });
  const under = over.length ? await paintTiles(runtime, old as readonly BrushStroke[], { altered, affected: new Set() }) : layer.tiles;
  const paint = await paintOnTop(runtime, over.map(brushStroke), new Set([...altered].filter((key) => !tops.has(key))));
  for (const key of altered) {
    const [whole, own] = await Promise.all([layer.tiles.get(key), under.get(key)].map((tile) => tile && loadTile(runtime, tile)));
    tiles.set(key, { under: own, whole: whole && unpackTile(whole) });
    if (!tops.has(key)) {
      tops.set(key, paint.get(key));
    }
  }
}

/** The paint of `strokes` on the tiles `keys`, without those that none of them reaches. */
async function paintOnTop(runtime: StrokeLayerRuntime, strokes: readonly BrushStroke[], keys: ReadonlySet<string>): Promise<Map<string, PaintOnTop>> {
  /** The tiles that strokes reach, those of them that erase, and those that smear or blur, which cannot be told apart from what is under them. */
  const [altered, erased, mixed] = [new Set<string>(), new Set<string>(), new Set<string>()];
  /** Those that a stroke reaches which mixes colors as they are encoded. */
  const classic = new Set<string>();
  for (const stroke of strokes) {
    const { settings } = stroke.stroke.brush;
    for (const key of (await reachOf(runtime, stroke)).marks) {
      if (keys.has(key)) {
        altered.add(key);
        if (brushReads(settings)) {
          mixed.add(key);
        } else if (brushErases(settings)) {
          erased.add(key);
        }

        if (settings.mixing !== 'linear') {
          classic.add(key);
        }
      }
    }
  }

  const own = strokes.flatMap((stroke) => onTop(runtime, stroke) ?? []);
  // Paint covers what is under it by its own alpha. What an eraser leaves is seen only on something to erase.
  const covers = await paintTiles(runtime, own, { altered, affected: new Set(), under: new Map() });
  const left = await paintTiles(runtime, own, { altered: erased, affected: new Set(), under: new Map(), ground: opaque });
  const tops = new Map<string, PaintOnTop>();
  for (const key of altered) {
    const [cover, rest] = await Promise.all([covers.get(key), left.get(key)].map(async (tile) => tile && unpackTile(await loadTile(runtime, tile))));
    const through = Uint8Array.from({ length: TILE_SIZE * TILE_SIZE }, (_, pixel) => (
      Math.max(0, (erased.has(key) ? rest?.[pixel * 4 + 3] ?? 0 : 255) - (cover?.[pixel * 4 + 3] ?? 0))
    ));
    tops.set(key, { cover, through, linear: !classic.has(key), more: mixed.has(key) });
  }

  return tops;
}

/**
 * What stands for `stroke` where it lies over a change: one that smears hides what is under it as paint would, and one
 * that filters does nothing.
 */
export function onTop(runtime: StrokeLayerRuntime, stroke: BrushStroke): BrushStroke | undefined {
  const reads = brushReads(stroke.stroke.brush.settings);
  if (reads !== 'smear') {
    return reads ? undefined : stroke;
  }

  const { reach } = runtime.strokeLayers;
  let own = hiding.get(stroke);
  if (!own) {
    const { mixer: _, ...brush } = stroke.stroke.brush;
    own = { ...stroke, stroke: { ...stroke.stroke, brush: { ...brush, settings: paintingAs(brush.settings) } } };
    hiding.set(stroke, own);
  }

  const { marks } = reach.get(stroke) ?? {};
  if (marks && !reach.has(own)) {
    reach.set(own, { marks });
  }

  return own;
}

/** Strokes of plain paint with the marks of those that smear. */
const hiding = new WeakMap<BrushStroke, BrushStroke>();

/** A tile of paint that hides all, which strokes can erase from. */
const opaque = new Uint8Array(TILE_SIZE * TILE_SIZE * 4).fill(255);
