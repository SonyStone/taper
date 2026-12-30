import { attempt } from '../asyncResult';
import { TILE_SIZE } from '../brush';
import type { PaintStrokes } from '../composition/documentEdit';
import type { BrushStroke } from '../lineStrokes';
import { shownThrough, type PaintOnTop } from '../shownThrough';
import { tileCoordinates, unpackTile, type TileData } from '../tilePixels';
import { brushErases, brushReads, paintingAs, printLook } from '../vectorBrush';
import type { VectorShape } from '../vectorShapes';
import { viewLod } from '../virtualPages';
import type { Command } from './context';
import type { RuntimeState } from './runtimeState';
import { loadTile } from './storageService';
import { forgetPrints, hasPrints, leftBy, movePrints, printsOf } from './strokePrints';
import { brushStroke, changesOf, measuredAll, paintTiles, reachOf, rememberedTiles, type StrokeLayerRuntime } from './strokeLayerService';

/**
 * What `paintStrokes` would paint, roughly, to show a change while a pen makes it: however many strokes lie over those
 * that change, only these are painted, and show through as much as the ones over them let show. That is nearly the same
 * for strokes that paint or erase. What a stroke smeared stays as it was meanwhile, and hides what changes under it; one
 * that blurs or sharpens leaves that alone. Strokes of large brushes are painted a level coarser than the view, which is
 * hard to see on something that moves and saves most of what they take.
 */
export async function sketchStrokes(
  runtime: StrokeLayerRuntime & Pick<RuntimeState, 'view'>, before: Parameters<PaintStrokes>[0], next: readonly VectorShape[]
): ReturnType<PaintStrokes> {
  const { shapes } = before;
  const least = Math.min(shapes.length, next.length);
  const first = shapes.findIndex((shape, index) => shape !== next[index]);
  let same = 0;
  while (same < least && shapes.at(-1 - same) === next.at(-1 - same)) {
    same++;
  }

  const sketch = sketchOf(runtime, shapes, first < 0 ? shapes.length : first, shapes.length - same);
  const strokes: BrushStroke[] = [];
  for (const shape of next.slice(0, next.length - same)) {
    strokes.push(await shifted(runtime, shapes, shape) ?? (await measuredAll(runtime, sketch.old, [shape]))[0]!);
  }

  const change = await changesOf(runtime, sketch.old, strokes);
  // A stroke that smears or blurs also takes in what lies beside its marks.
  const read = await Promise.all(strokes.filter((stroke) => change.affected.has(stroke)).map(async (stroke) => [...(await reachOf(runtime, stroke)).reads ?? []]));
  await learn(runtime, before, sketch, [...change.altered, ...read.flat()]);
  const { tiles: known } = sketch;
  const kept = new Set(sketch.old);
  const lod = viewLod(runtime.view.camera.zoom, runtime.view.dpr) + 1;
  const painted = await paintTiles(runtime, strokes, {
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

  // The next step of a drag has other strokes.
  strokes.filter((stroke) => !kept.has(stroke)).forEach((stroke) => forgetPrints(runtime, stroke));
  return { shapes: [...strokes, ...sketch.over], tiles };
}

/** `shape`, if it is a stroke of `shapes` that was only moved, with its print moved there; undefined for any other. */
async function shifted(runtime: StrokeLayerRuntime, shapes: readonly VectorShape[], shape: VectorShape): Promise<BrushStroke | undefined> {
  const from = shapes.find(({ id }) => id === shape.id);
  if (!from || from === shape || !printLook(brushStroke(from).stroke.brush) || !sameButPlace(brushStroke(from), brushStroke(shape))) {
    return undefined;
  }

  const [dx, dy] = [4, 5].map((index) => Math.round(shape.matrix[index]! - from.matrix[index]!));
  const stroke = brushStroke({ ...shape });
  const { painted: box } = stroke.stroke.brush;
  if (box) {
    // Its prints are where its box says, a pixel more or less.
    stroke.stroke = { ...stroke.stroke, brush: { ...stroke.stroke.brush, painted: { left: box.left + dx! - 1, top: box.top + dy! - 1, right: box.right + dx! + 1, bottom: box.bottom + dy! + 1 } } };
  }

  runtime.strokeLayers.reach.set(stroke, { marks: movePrints(runtime, await printsOf(runtime, brushStroke(from)), stroke, dx!, dy!) });
  return stroke;
}

function sameButPlace(a: BrushStroke, b: BrushStroke) {
  const look = ({ geometry, matrix, stroke: { brush: { trace, ...brush }, ...stroke } }: BrushStroke) => JSON.stringify([geometry, matrix.slice(0, 4), stroke, brush, trace?.of]);
  return a.stroke.brush.trace?.input === b.stroke.brush.trace?.input && look(a) === look(b);
}

/** The width in pixels from which a brush covers a large part of a tile with each mark. */
const largeBrush = TILE_SIZE / 2;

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
  if (!layer?.strokes || !layer.shapes || stroke.strokeSession || edit.tilePreview || !frame.renderer || frame.lost) {
    return;
  }

  const { shapes } = layer;
  const places = shapes.flatMap(({ id }, index) => (atHand.ids.has(id) ? [index] : []));
  if (!places.length) {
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
    // Those that paint by what lies under them come first, from the bottom up, each with what the one before it left.
    const unpainted = sketch.old.slice(0, sketch.first).findIndex((shape) => !printLook(brushStroke(shape).stroke.brush) && !leftBy(runtime, shape) && !atHand.printed.has(shape));
    if (unpainted >= 0) {
      const strokes = sketch.old.slice(0, unpainted + 1).map(brushStroke);
      const last = strokes.at(-1)!;
      atHand.printed.add(last);
      const { marks } = await reachOf(runtime, last);
      if ((await attempt(() => paintTiles(runtime, strokes, { altered: marks, affected: new Set() }))).ok) {
        schedulePreparation(runtime);
      }

      return;
    }

    const unprinted = await firstUnprinted(runtime, [...sketch.old, ...sketch.over.map((stroke) => onTop(runtime, brushStroke(stroke)))], wanted);
    if (unprinted) {
      atHand.printed.add(unprinted);
      if ((await attempt(() => printsOf(runtime, unprinted))).ok) {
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

/** The first of `strokes` on one of the tiles `keys` that still has to be printed. */
async function firstUnprinted(runtime: StrokeLayerRuntime, strokes: readonly (VectorShape | undefined)[], keys: readonly string[]): Promise<BrushStroke | undefined> {
  for (const shape of strokes) {
    if (shape && printLook(brushStroke(shape).stroke.brush) && !hasPrints(runtime, shape) && !runtime.strokeLayers.atHand!.printed.has(shape)) {
      const { marks } = await reachOf(runtime, shape);
      if (keys.some((key) => marks.has(key))) {
        return brushStroke(shape);
      }
    }
  }

  return undefined;
}

/** On how many tiles strokes are made ready before other work has its turn. */
const preparedAtOnce = 4;

/**
 * What stays the same while strokes of a layer change that lie between the place `first` and the end of `old`: the
 * strokes `of` the layer, those up to the topmost one that changes, `old`, and those `over` them, with their paint.
 */
export type Sketch = {
  of: readonly VectorShape[]; first: number; old: readonly VectorShape[]; tiles: Map<string, SketchTile>;
  over: readonly VectorShape[]; tops: Map<string, PaintOnTop | undefined>;
};

/** A tile as the drawing has it, `whole`, and as the strokes up to the topmost one that changes left it. */
type SketchTile = { whole: Uint8Array | undefined; under: Uint8Array | undefined };

/** What is known for a change of the strokes from the place `first` up to `end`, going on from what was before. */
function sketchOf({ strokeLayers }: StrokeLayerRuntime, shapes: readonly VectorShape[], first: number, end: number): Sketch {
  const known = strokeLayers.sketch;
  const over = shapes.slice(end);
  const alike = known?.over.length === over.length && over.every((shape, index) => shape === known.over[index]);
  if (known && alike && known.of === shapes && known.tiles.size <= rememberedTiles) {
    known.first = Math.min(known.first, first);
    return known;
  }

  // Once a change is kept, the strokes over it are the same for the next one.
  const tops = alike && known!.tops.size <= rememberedTiles ? known!.tops : new Map<string, PaintOnTop | undefined>();
  return strokeLayers.sketch = { of: shapes, first, old: shapes.slice(0, end), tiles: new Map(), over, tops };
}

/** Has `sketch` know the tiles `keys` of the layer `layer`. */
async function learn(runtime: StrokeLayerRuntime, layer: Parameters<PaintStrokes>[0], { first, old, over, tiles, tops }: Sketch, keys: readonly string[]) {
  const altered = new Set(keys.filter((key) => !tiles.has(key)));
  if (!altered.size) {
    return;
  }

  // What lies under the strokes that change is remembered, so that only these are painted from now on.
  await paintTiles(runtime, old.slice(0, first).map(brushStroke), { altered, affected: new Set(), keep: true });
  const under = over.length ? await paintTiles(runtime, old.map(brushStroke), { altered, affected: new Set() }) : layer.tiles;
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
function onTop(runtime: StrokeLayerRuntime, stroke: BrushStroke): BrushStroke | undefined {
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
