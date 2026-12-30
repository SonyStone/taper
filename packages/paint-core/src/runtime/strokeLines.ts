import type { LinedStrokes, PaintStrokes } from '../composition/documentEdit';
import type { BrushStroke } from '../lineStrokes';
import { packTile, unpackTile, type TileData } from '../tilePixels';
import { brushErases, brushReads, isMixer, printLook } from '../vectorBrush';
import type { VectorShape } from '../vectorShapes';
import { redrawnTiles } from '../vectorTiles';
import { viewLod } from '../virtualPages';
import type { RuntimeState } from './runtimeState';
import { loadTile } from './storageService';
import { brushStroke, largeBrush, type StrokeLayerRuntime } from './strokeLayerService';
import { foreseen, roughLayer, strokePicture, unprinted } from './strokePicture';
import { printsOf } from './strokePrints';
import { onTop, sameButPlace, schedulePreparation } from './strokeSketch';

type Layer = Parameters<PaintStrokes>[0];

/** Strokes that change, `painted` or still lines, over what the layer has `under` them: all else, or as long as that is not known, `whole` false, the layer as it is. */
export type KnownLines = LinedStrokes & {
  of: readonly VectorShape[]; changed: readonly BrushStroke[]; painted: ReadonlySet<string>;
  under: ReadonlyMap<string, Uint8Array | undefined>; whole: boolean;
};

/**
 * Shows the strokes that change from `before` to `next` as lines of their color and width, over the rest of the layer.
 * Undefined for one stroke alone, for strokes that were only moved, whose paint goes along, and for those that their
 * brushes went along fast enough the last time.
 */
export async function sketchLines(
  runtime: StrokeLayerRuntime & Pick<RuntimeState, 'enqueue'>, before: Layer, next: readonly VectorShape[]
): Promise<KnownLines | undefined> {
  const { strokeLayers } = runtime;
  const changed = changedLines(before.shapes, next);
  if (!changed || keepUp(runtime, changed)) {
    strokeLayers.lines = undefined;
    return undefined;
  }

  const last = strokeLayers.lines;
  const known = last?.of === before.shapes && last.whole && sameIds(last.changed, changed) ? last.under : await without(runtime, before, changed);
  const under = known ?? new Map<string, undefined>();
  return strokeLayers.lines = { of: before.shapes, changed, painted: new Set(), under, whole: !!known, tiles: under, lines: linesOf(changed) };
}

/**
 * The strokes that `sketchLines` shows with the brush of the stroke `id` gone along it, its paint in place of its line.
 * Undefined where it has none of its own, or was painted before, or the layer has changed since.
 */
export async function paintLine(runtime: StrokeLayerRuntime & Pick<RuntimeState, 'view'>, layer: Layer, id: string): Promise<KnownLines | undefined> {
  const { frame, strokeLayers, view } = runtime;
  const own = strokeLayers.lines;
  const stroke = own?.of === layer.shapes && !own.painted.has(id) ? own.changed.find((stroke) => stroke.id === id) : undefined;
  const printed = stroke && onTop(runtime, stroke);
  const look = printed && printLook(printed.stroke.brush);
  if (!own || !printed || !look) {
    return undefined;
  }

  const prints = [...await printsOf(runtime, printed, printed.stroke.width! >= largeBrush ? viewLod(view.camera.zoom, view.dpr) + 1 : 0)];
  const states = await frame.renderer!.layPrints(await Promise.all(prints.map(async ([key, print]) => {
    const base = own.tiles.has(key) ? own.tiles.get(key) : await pixelsOf(runtime, layer.tiles.get(key));
    return { base, prints: [{ print, look }], after: [1] };
  })));
  const painted = new Set([...own.painted, id]);
  return strokeLayers.lines = {
    ...own, painted, tiles: new Map([...own.tiles, ...prints.map(([key], index) => [key, states[index]![0]!.slice()] as const)]),
    lines: linesOf(own.changed.filter((stroke) => !painted.has(stroke.id)))
  };
}

/**
 * Has `layer` hold `next` as `sketchLines` and `paintLine` show it, without waiting for a brush: the tiles are rough and
 * have lines in place of the strokes that were not painted yet. Undefined where `sketchLines` is.
 */
export async function placeLines(runtime: StrokeLayerRuntime & Pick<RuntimeState, 'enqueue'>, layer: Layer, next: readonly VectorShape[]): Promise<Awaited<ReturnType<PaintStrokes>> | undefined> {
  const { strokeLayers } = runtime;
  const changed = changedLines(layer.shapes, next);
  if (!changed || keepUp(runtime, changed)) {
    return undefined;
  }

  const last = strokeLayers.lines;
  const shown = last?.of === layer.shapes && sameIds(last.changed, changed) && last.changed.every((stroke, index) => sameStroke(stroke, changed[index]!))
    ? last : (await sketchLines(runtime, layer, next))!;
  const over = new Map([...redrawnTiles([], shown.lines)].flatMap(([key, draw]) => { const tile = draw(); return tile ? [[key, unpackTile(tile)] as const] : []; }));
  const byId = new Map(layer.shapes.map((shape) => [shape.id, shape]));
  const ids = new Set(changed.map(({ id }) => id));
  const strokes = next.map((shape) => {
    const stroke = brushStroke(shape);
    const from = ids.has(shape.id) ? brushStroke(byId.get(shape.id)!) : undefined;
    return from ? foreseen(stroke, from, Math.max(1, stroke.stroke.width! / from.stroke.width!)) : stroke;
  });
  return roughLayer(runtime, layer, strokes, ids, {
    under: new Map([...shown.tiles].map(([key, tile]) => [key, tile && packTile(tile)])), whole: shown.whole, over
  });
}

/** The strokes of `next` that differ from those of `before`, where several do in more than their place and nothing else has changed. */
function changedLines(before: readonly VectorShape[], next: readonly VectorShape[]): BrushStroke[] | undefined {
  if (before.length !== next.length || before.some(({ id }, index) => id !== next[index]!.id)) {
    return undefined;
  }

  const pairs = next.flatMap((shape, index) => (shape === before[index] ? [] : [[brushStroke(before[index]!), brushStroke(shape)] as const]));
  return pairs.length > 1 && pairs.some(([from, to]) => !printLook(from.stroke.brush) || !sameButPlace(from, to)) ? pairs.map(([, to]) => to) : undefined;
}

/** Whether the brushes of `strokes` went along all of them within one step of a drag that looks smooth. */
function keepUp({ strokeLayers: { took } }: StrokeLayerRuntime, strokes: readonly BrushStroke[]) {
  return strokes.reduce((sum, { id }) => sum + (took.get(id) ?? Infinity), 0) <= smoothStep;
}

const smoothStep = 1000 / 30;

/** What the tiles that `strokes` mark hold without them; undefined while that is not known, which is found out for the strokes at hand. */
async function without(runtime: StrokeLayerRuntime & Pick<RuntimeState, 'enqueue'>, layer: Layer, strokes: readonly BrushStroke[]) {
  const ids = new Set(strokes.map(({ id }) => id));
  if ((await unprinted(runtime, layer.shapes, ids)).length) {
    schedulePreparation(runtime);
    return undefined;
  }

  const { rest } = await strokePicture(runtime, layer, ids);
  return rest && new Map(await Promise.all([...rest].map(async ([key, tile]) => [key, await pixelsOf(runtime, tile)] as const)));
}

async function pixelsOf(runtime: StrokeLayerRuntime, tile: TileData | undefined) {
  return tile && unpackTile(await loadTile(runtime, tile));
}

function linesOf(strokes: readonly BrushStroke[]): VectorShape[] {
  return strokes.flatMap((stroke) => lineOf(stroke) ?? []);
}

/** `stroke` as a plain line; undefined for one that lays no paint of its own, whose outline shows where it goes. */
function lineOf(stroke: BrushStroke): VectorShape | undefined {
  const { id, geometry, matrix, stroke: { color, width, brush: { settings } } } = stroke;
  if (brushErases(settings) || (brushReads(settings) && !isMixer(settings))) {
    return undefined;
  }

  let own = lines.get(stroke);
  if (!own) {
    own = { id, geometry, matrix, stroke: { color, width }, ...(settings.opacity < 1 && { opacity: settings.opacity }) };
    lines.set(stroke, own);
  }

  return own;
}

/** The line of each stroke, the same one for as long as the stroke is. */
const lines = new WeakMap<BrushStroke, VectorShape>();

function sameIds(a: readonly VectorShape[], b: readonly VectorShape[]) {
  return a.length === b.length && a.every(({ id }, index) => id === b[index]!.id);
}

function sameStroke(a: BrushStroke, b: BrushStroke) {
  return sameButPlace(a, b) && a.matrix.every((value, index) => value === b.matrix[index]);
}
