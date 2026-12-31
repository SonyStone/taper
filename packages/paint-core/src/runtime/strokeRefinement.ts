import { errorMessage } from '@taperpaint/solid-gpu/errors';
import { attempt, unwrapResult } from '../asyncResult';
import { TILE_SIZE } from '../brush';
import type { Point } from '../camera';
import type { PaintStrokes } from '../composition/documentEdit';
import type { Layer } from '../document';
import { viewBounds } from '../layersInView';
import type { BrushStroke } from '../lineStrokes';
import { isRough, tileCoordinates, type TileData } from '../tilePixels';
import type { VectorShape } from '../vectorShapes';
import type { RuntimeState } from './runtimeState';
import { loadTile } from './storageService';
import { brushStroke, changesOf, largeBrush, measured, paintStrokes, paintTiles, reachOf, roughTile, type StrokeLayerRuntime } from './strokeLayerService';
import { placeLines } from './strokeLines';
import { findOut, placedStrokes, sketchStrokes } from './strokeSketch';
import { unknownStrokes } from './strokeSources';

/** What is left to paint in full; see {@link refineStrokes}. */
export type Refinement = {
  /** The state of the drawing that was looked at last, and the layers that something was rough on in it. */
  revision: number; rough: string[];
  /** Whether `refineStrokes` is in the queue. */
  due: boolean;
  /** How many steps are left, and how many there were at most since nothing was. */
  left: number; most: number;
  /** The strokes of the layer that is worked on, those of them that a step was spent on, and whether one of them cannot be painted. */
  of?: readonly VectorShape[]; tried: WeakSet<VectorShape>; failed: boolean;
  /** The strokes of it that were put elsewhere and followed since to know where they paint. */
  followed: Map<VectorShape, BrushStroke>;
  /** Where the pointer was last. */
  near?: Point;
};

type RefinementRuntime = StrokeLayerRuntime & Pick<RuntimeState, 'edit' | 'emit' | 'enqueue' | 'failure' | 'stroke' | 'view'>;

/**
 * Has a layer of strokes hold `next`, as `paintStrokes` does, without a wait for more than the strokes that are new or
 * changed: where others would have to be painted for that too, the tiles are rough (see `isRough`) and show about the
 * same, until `refineStrokes` has painted them in full.
 */
export async function changeStrokes(
  runtime: Parameters<typeof sketchStrokes>[0], before: Parameters<PaintStrokes>[0], next: readonly VectorShape[]
): ReturnType<PaintStrokes> {
  const lined = await placeLines(runtime, before, next);
  if (lined) {
    return lined;
  }

  const known = new Set(before.shapes);
  const strokes = await placedStrokes(runtime, before.shapes, next);
  const { altered } = await changesOf(runtime, before.shapes, strokes);
  const unknown = await unknownStrokes(runtime, strokes, altered);
  if (unknown.length <= 1 && unknown.every((stroke) => !known.has(stroke) && stroke.stroke.width! < largeBrush)) {
    return paintStrokes(runtime, before, strokes);
  }

  const { shapes, tiles } = await sketchStrokes(runtime, before, strokes);
  const rough = new Map<string, TileData | undefined>();
  // Those that a stroke over the change hands it on to look as before meanwhile.
  for (const key of new Set([...tiles.keys(), ...altered])) {
    const pixels = tiles.has(key) ? tiles.get(key) : before.tiles.get(key);
    rough.set(key, roughTile(pixels && (await loadTile(runtime, pixels))));
  }

  return { shapes, tiles: rough };
}

/** Has what is rough around `at` painted before the rest, from the next step on. */
export function refineNear({ strokeLayers: { refinement } }: Pick<RefinementRuntime, 'strokeLayers'>, at: Point) {
  if (refinement) {
    refinement.near = at;
  }
}

/** Has what is rough painted in full, in between other work. Called whenever that may have been held up or become needed. */
export function scheduleRefinement({ document, enqueue, strokeLayers }: Pick<RefinementRuntime, 'document' | 'enqueue' | 'strokeLayers'>) {
  const own = strokeLayers.refinement ??= { revision: -1, rough: [], due: false, left: 0, most: 0, tried: new WeakSet(), failed: false, followed: new Map() };
  if (own.revision !== document.layerRevision) {
    own.revision = document.layerRevision;
    own.rough = document.layers.flatMap((layer) => (layer.strokes && roughKeys(layer.tiles).length > 0 ? [layer.id] : []));
    own.failed = false;
  }

  if (own.rough.length && !own.failed && !own.due) {
    own.due = true;
    enqueue({ kind: 'refine-strokes' });
  }
}

/**
 * Takes one step towards painting in full what is rough, and enqueues itself for the next: it has the brush go along one
 * stroke, or lays those it needs on a few tiles, first where the pointer is and then in the rest of the view. A pen, an undo or another change never waits for
 * more than that; what became of the drawing is then what is painted.
 */
export async function refineStrokes(runtime: RefinementRuntime) {
  const { document, edit, failure, frame, stroke, strokeLayers } = runtime;
  const own = strokeLayers.refinement!;
  own.due = false;
  // What is under way comes first, and calls for this again.
  if (stroke.strokeSession || edit.tilePreview || edit.floating || edit.carried || !frame.renderer || frame.lost) {
    return;
  }

  const stepped = await attempt(() => step(runtime, own));
  if (!stepped.ok) {
    own.failed = true;
    failure(new Error(`Some strokes show only roughly. ${errorMessage(stepped.error)}`, { cause: stepped.error }), false);
  }

  report(runtime, own, stepped.ok ? stepped.value : 0);
  scheduleRefinement({ document, enqueue: runtime.enqueue, strokeLayers });
}

/**
 * Paints all that is rough in full, for what takes the pixels of the drawing as they are. A preview is of the drawing as it
 * was, so it is left alone while there is one.
 */
export async function finishRefinement(runtime: RefinementRuntime) {
  if (runtime.edit.tilePreview || runtime.edit.floating || runtime.edit.carried || !runtime.frame.renderer || runtime.frame.lost) {
    return;
  }

  scheduleRefinement({ ...runtime, enqueue: () => {} });
  const own = runtime.strokeLayers.refinement!;
  own.due = false;
  while (own.rough.length) {
    report(runtime, own, unwrapResult(await attempt(() => step(runtime, own))));
    scheduleRefinement({ ...runtime, enqueue: () => {} });
    own.due = false;
  }
}

/** One step; resolves to how many are left, about. */
async function step(runtime: RefinementRuntime, own: Refinement): Promise<number> {
  const { document, frame, view } = runtime;
  const layer = document.layers.find((layer) => layer.strokes && roughKeys(layer.tiles).length > 0);
  if (!layer) {
    return 0;
  }

  const shapes = layer.shapes!;
  if (own.of !== shapes) {
    own.of = shapes;
    own.tried = new WeakSet();
    own.followed = new Map();
  }

  const strokes = shapes as readonly BrushStroke[];
  const keys = roughKeys(layer.tiles);
  const astray = strokes.filter((stroke) => stroke.stroke.brush.foreseen && !own.followed.has(stroke));
  if (astray.length) {
    own.followed.set(astray[0]!, await measured(runtime, astray[0]!));
    return strokes.length + astray.length - 1 + Math.ceil(keys.length / tilesAtOnce);
  }

  if (own.followed.size) {
    await settleFollowed(runtime, layer, own);
    return strokes.length + Math.ceil(keys.length / tilesAtOnce);
  }

  const { left, top, width, height } = viewBounds(view.camera, view.size);
  const seen = keys.filter((key) => {
    const [x, y] = tileCoordinates(key).map((at) => at * TILE_SIZE) as [number, number];
    return x < left + width && x + TILE_SIZE > left && y < top + height && y + TILE_SIZE > top;
  });
  const { x, y } = own.near && own.near.x >= left && own.near.x < left + width && own.near.y >= top && own.near.y < top + height ? own.near : view.camera;
  const away = (key: string) => {
    const [column, row] = tileCoordinates(key).map((at) => (at + 0.5) * TILE_SIZE) as [number, number];
    return Math.hypot(column - x, row - y);
  };
  // Only the strokes that these few tiles need are waited for before they are done.
  const batch = (seen.length ? seen : keys).toSorted((a, b) => away(a) - away(b)).slice(0, tilesAtOnce);
  const untried = (stroke: BrushStroke) => !own.tried.has(stroke);
  const all = (await unknownStrokes(runtime, strokes, keys)).filter(untried);
  const next = (await unknownStrokes(runtime, strokes, batch)).find(untried);
  const leftNow = all.length + Math.ceil(keys.length / tilesAtOnce);
  if (next) {
    own.tried.add(next);
    await findOut(runtime, strokes, next);
    return leftNow - 1;
  }

  const exact = new Map([...layer.tiles].filter(([, tile]) => !isRough(tile)));
  const tiles = await paintTiles(runtime, strokes, { altered: new Set(batch), affected: new Set(), before: { shapes, tiles: exact, known: exact } });
  const settled = batch.map((key) => ({ key, from: layer.tiles.get(key)!, to: tiles.get(key) }));
  document.settleTiles(layer.id, settled);
  runtime.emit({ captureCommit: true, statusChanged: true, saveDue: true, observersChanged: true });
  frame.renderer!.restore(settled.map(({ key, from, to }) => ({ layerId: layer.id, key, before: from, after: to })), document.layers);
  // The rough ones show until these are there.
  frame.renderer!.holdPresented();
  await frame.renderer!.prepareOverview(document.layers);
  runtime.emit({ frameDirty: true });
  return leftNow - 1;
}

/** Has the drawing say where the strokes that were followed paint; where that was not foreseen, it is to be painted too. */
async function settleFollowed(runtime: RefinementRuntime, layer: Layer, { followed }: Refinement) {
  const shapes = layer.shapes!;
  const missed = new Set<string>();
  for (const stroke of followed.values()) {
    for (const key of (await reachOf(runtime, stroke)).marks) {
      const tile = layer.tiles.get(key);
      if (!tile || !isRough(tile)) {
        missed.add(key);
      }
    }
  }

  const tiles = await Promise.all([...missed].map(async (key) => {
    const from = layer.tiles.get(key);
    return { key, from, to: roughTile(from && (await loadTile(runtime, from))) };
  }));
  runtime.document.settleTiles(layer.id, tiles, { from: shapes, to: shapes.map((shape) => followed.get(shape) ?? shape) });
  runtime.emit({ captureCommit: true, statusChanged: true, saveDue: true, observersChanged: true });
}

/** On how many tiles strokes are laid before other work has its turn. */
const tilesAtOnce = 4;

function report(runtime: RefinementRuntime, own: Refinement, left: number) {
  const before = own.left;
  own.left = left;
  own.most = left ? Math.max(own.most, left) : 0;
  if (before !== left) {
    runtime.emit({ statusChanged: true });
  }
}

function roughKeys(tiles: ReadonlyMap<string, TileData>) {
  return [...tiles].flatMap(([key, tile]) => (isRough(tile) ? [key] : []));
}
