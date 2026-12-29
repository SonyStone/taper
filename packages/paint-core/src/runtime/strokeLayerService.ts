import { errorMessage } from '@taperpaint/solid-gpu/errors';
import { createBrushResources, type BrushResource } from '@taperpaint/abr-paint/resources';
import { brushImage, imageBytes } from '../brushImages';
import { dabTiles, TILE_SIZE, type Dab, type Sample } from '../brush';
import { brushStrokeRenderer } from '../composition/brushStrokeRenderer';
import type { BrushStrokeRenderer } from '../composition/contracts';
import type { PaintStrokes } from '../composition/documentEdit';
import type { Layer } from '../document';
import { isBrushStroke, lineStrokes, withoutStaleTrace, type BrushStroke } from '../lineStrokes';
import type { SelectionMask } from '../selectionMask';
import { createReplacementProcessor } from '../strokeProcessors';
import { movedDab, supportsPaintSymmetry, symmetryPoint } from '../symmetry';
import { packTile, unpackTile, type TileData } from '../tilePixels';
import { lineBrushRefusal } from '../vectorBrush';
import type { ShapeBounds, VectorShape } from '../vectorShapes';
import { reordered } from '../vectorTiles';
import type { RuntimeState } from './runtimeState';
import { loadTile } from './storageService';
import { compileStrokeContact, snapshotStrokeBrush } from './strokeExecutionPlan';

type StrokeLayerRuntime = Pick<RuntimeState, 'document' | 'frame' | 'modules' | 'resources' | 'save' | 'strokeLayers'>;

/** What painting layers of strokes keeps between edits. */
export type StrokeLayerState = {
  /** The images of the brushes of strokes. Its own, so that a stroke painted anew never evicts those of the brush in hand. */
  images: ReturnType<typeof createBrushResources>;
  /** The tiles that each stroke marks. */
  reach: WeakMap<VectorShape, ReadonlySet<string>>;
  /** What a tile held under a stroke that changed, for the next change of it, as while it is dragged. */
  under: Map<string, Fold>;
};

/** The pixels that `strokes` left in a tile, one over the other. */
type Fold = { strokes: readonly VectorShape[]; pixels: Uint8Array | undefined };

export function createStrokeLayerState(): StrokeLayerState {
  return { images: createBrushResources(), reach: new WeakMap(), under: new Map() };
}

/**
 * Paints a layer of strokes where `next` differs from the strokes it has: the tiles that a stroke reaches which came,
 * went, changed or moved over or under others, by painting those that reach them one after another, as if a pen drew
 * them. Resolves to the strokes to keep, with where each paints written down, and those tiles. Runs between strokes.
 */
export async function paintStrokes(
  runtime: StrokeLayerRuntime, before: Parameters<PaintStrokes>[0], next: readonly VectorShape[]
): ReturnType<PaintStrokes> {
  const { reach, under } = runtime.strokeLayers;
  const { renderer, lost } = runtime.frame;
  if (!renderer || lost) {
    throw new Error('The drawing engine is not ready.');
  }

  const known = new Set(before.shapes);
  const strokes: BrushStroke[] = [];
  for (const shape of next) {
    if (!isBrushStroke(shape)) {
      throw new Error('A layer of strokes holds strokes of brushes only.');
    }

    strokes.push(known.has(shape) ? shape : await measured(runtime, shape));
  }

  const kept = new Set<VectorShape>(strokes);
  const changed = [
    ...before.shapes.filter((shape) => !kept.has(shape)), ...strokes.filter((stroke) => !known.has(stroke)),
    ...reordered(before.shapes.filter((shape) => kept.has(shape)), strokes.filter((stroke) => known.has(stroke)))
  ];
  const dirty = new Set<string>();
  for (const shape of changed) {
    (await tilesOf(runtime, shape)).forEach((key) => dirty.add(key));
  }

  if (!dirty.size) {
    return { shapes: strokes, tiles: new Map() };
  }

  /** The strokes that reach a tile, now and as the layer has them. */
  const folds = new Map([...dirty].map((key) => [key, { now: [] as BrushStroke[], had: [] as VectorShape[], done: 0 }]));
  for (const [list, shapes] of [['now', strokes], ['had', before.shapes]] as const) {
    for (const shape of shapes) {
      if (mayReach(shape, dirty)) {
        (await tilesOf(runtime, shape)).forEach((key) => folds.get(key)?.[list].push(shape as BrushStroke));
      }
    }
  }

  const id = 'strokes';
  /** What the tiles hold so far; those on the GPU only are in `resident`. */
  const state = new Map<string, TileData>();
  const resident = new Set<string>();
  /** How many strokes of a tile are the same as before, after which its pixels are worth keeping. */
  const same = new Map<string, number>();
  for (const [key, fold] of folds) {
    const { now, had } = fold;
    const shared = now.findIndex((stroke, index) => stroke !== had[index]);
    same.set(key, shared < 0 ? now.length : shared);
    const found = [{ strokes: had, pixels: before.tiles.get(key) }, under.get(key)].find((fold) => fold && startsWith(now, fold.strokes));
    if (found) {
      fold.done = found.strokes.length;
      if (found.pixels) {
        state.set(key, found.pixels);
      }
    }
  }

  const keeps = dirty.size <= renderer.keepLimit();
  try {
    await remember();
    for (const stroke of strokes) {
      const due = [...folds].filter(([, { now, done }]) => now[done] === stroke);
      if (due.length) {
        const touched = await paintStroke(runtime, stroke, {
          layer: { id, name: '', visible: true, opacity: 1, blend: 'normal', tiles: state, ...(stroke.stroke.brush.keepsAlpha && { alphaLock: true }) },
          clip: clipTo(due.map(([key]) => key)), keeps
        });
        for (const [key, pixels] of touched) {
          resident.delete(key);
          if (pixels === 'resident') {
            resident.add(key);
          } else if (pixels) {
            state.set(key, pixels);
          } else {
            state.delete(key);
          }
        }

        due.forEach(([, fold]) => fold.done++);
        await remember(due.map(([key]) => key));
      }
    }

    await read([...resident]);
  } finally {
    renderer.releaseLayer(id);
  }

  return { shapes: strokes, tiles: new Map([...dirty].map((key) => [key, state.get(key) as Uint8Array | undefined])) };

  /** Keeps what the tiles `keys` hold where the strokes from here on are not those from before. */
  async function remember(keys: Iterable<string> = dirty) {
    const ready = [...keys].filter((key) => folds.get(key)!.done === same.get(key) && same.get(key)! < folds.get(key)!.had.length);
    await read(ready.filter((key) => resident.has(key)));
    for (const key of ready) {
      const { now, done } = folds.get(key)!;
      const pixels = state.get(key);
      under.delete(key);
      under.set(key, { strokes: now.slice(0, done), pixels: pixels && (await loadTile(runtime, pixels)) });
    }

    for (const key of under.keys()) {
      if (under.size <= rememberedTiles) {
        break;
      }

      under.delete(key);
    }
  }

  async function read(keys: string[]) {
    if (keys.length) {
      for (const [key, pixels] of await renderer!.readKept(id, keys)) {
        resident.delete(key);
        if (pixels) {
          state.set(key, pixels);
        } else {
          state.delete(key);
        }
      }
    }
  }
}

/** How many tiles are remembered under strokes that change. */
const rememberedTiles = 256;

function startsWith(list: readonly VectorShape[], start: readonly VectorShape[]) {
  return start.length <= list.length && start.every((shape, index) => shape === list[index]);
}

/** A selection of whole tiles. */
function clipTo(keys: readonly string[]): SelectionMask {
  return { outside: 0, tiles: new Map(keys.map((key) => [key, wholeTile])) };
}

const wholeTile = new Uint8Array(TILE_SIZE * TILE_SIZE).fill(255);

/** Whether `shape` can reach one of `tiles`, by the box around where it paints. */
function mayReach({ stroke }: VectorShape, tiles: ReadonlySet<string>): boolean {
  const box = stroke?.brush?.painted;
  if (!box) {
    return true;
  }

  for (const key of tiles) {
    const [column, row] = key.split(',').map(Number) as [number, number];
    if (box.left < (column + 1) * TILE_SIZE && box.right > column * TILE_SIZE && box.top < (row + 1) * TILE_SIZE && box.bottom > row * TILE_SIZE) {
      return true;
    }
  }

  return false;
}

/** The tiles that `shape` marks. */
async function tilesOf(runtime: StrokeLayerRuntime, shape: VectorShape): Promise<ReadonlySet<string>> {
  const { reach } = runtime.strokeLayers;
  let keys = reach.get(shape);
  if (!keys) {
    if (!isBrushStroke(shape)) {
      throw new Error('A layer of strokes holds strokes of brushes only.');
    }

    ({ keys } = await marksOf(runtime, shape));
    reach.set(shape, keys);
  }

  return keys;
}

/** `stroke` with the box around its marks. */
async function measured(runtime: StrokeLayerRuntime, changed: BrushStroke): Promise<BrushStroke> {
  const stroke = withoutStaleTrace(changed);
  const { keys, bounds } = await marksOf(runtime, stroke);
  const { painted: _, ...brush } = stroke.stroke.brush;
  const own = { ...stroke, stroke: { ...stroke.stroke, brush: { ...brush, ...(bounds && { painted: bounds }) } } };
  runtime.strokeLayers.reach.set(own, keys);
  return own;
}

/** Where `stroke` leaves marks, found without painting them. */
async function marksOf(runtime: StrokeLayerRuntime, stroke: BrushStroke) {
  const keys = new Set<string>();
  let bounds: ShapeBounds | undefined;
  await contacts(runtime, stroke, {
    supportsPaintRound: true,
    begin() {},
    async paint(dabs) {
      for (const dab of dabs) {
        const reach = dab.radius + 1;
        dabTiles(dab).forEach((key) => keys.add(key));
        bounds = {
          left: Math.min(bounds?.left ?? Infinity, dab.x - reach), top: Math.min(bounds?.top ?? Infinity, dab.y - reach),
          right: Math.max(bounds?.right ?? -Infinity, dab.x + reach), bottom: Math.max(bounds?.bottom ?? -Infinity, dab.y + reach)
        };
      }
    },
    preview() {},
    finish: async () => [],
    cancel() {},
    readCommittedPixel: async () => new Uint8Array(4),
    mixerCommand() {},
    async loadMixerFromCanvas() {}
  }, { layer: { id: 'marks', name: '', visible: true, opacity: 1, blend: 'normal', tiles: new Map() } });
  return { keys, bounds };
}

/** Paints `stroke` on `layer` within `clip`. Resolves to the tiles it touched, or with `keeps` leaves them on the GPU. */
async function paintStroke(
  runtime: StrokeLayerRuntime, stroke: BrushStroke, { layer, clip, keeps }: { layer: Layer; clip: SelectionMask; keeps: boolean }
): Promise<Map<string, Uint8Array | 'resident' | undefined>> {
  const renderer = runtime.frame.renderer!;
  const touched = new Map<string, Uint8Array | 'resident' | undefined>();
  await contacts(runtime, stroke, {
    ...brushStrokeRenderer(renderer),
    async finish() {
      if (keeps) {
        (await renderer.keepStroke()).forEach((key) => touched.set(key, 'resident'));
      } else {
        for (const { key, after } of await renderer.finish()) {
          touched.set(key, after as Uint8Array | undefined);
          // The next contact of this stroke goes over what this one left.
          if (after) {
            layer.tiles.set(key, after);
          } else {
            layer.tiles.delete(key);
          }
        }
      }

      return [];
    }
  }, { layer, clip });
  return touched;
}

/** Moves the brush of `stroke` along it, with a contact for each of its lines, over `renderer`. */
async function contacts(
  runtime: StrokeLayerRuntime, stroke: BrushStroke, renderer: BrushStrokeRenderer, { layer, clip }: { layer: Layer; clip?: SelectionMask }
) {
  const { document, frame, modules } = runtime;
  const { name, seed } = stroke.stroke.brush;
  try {
    const { brush, contacts, turned } = lineStrokes(stroke);
    const refusal = lineBrushRefusal(brush);
    if (refusal) {
      throw new Error(refusal);
    }

    await loadImages(runtime, stroke);
    const engineId = brush.engine?.id ?? modules.selectEngine(brush);
    const engine = Object.hasOwn(modules.engines, engineId) ? modules.engines[engineId] : undefined;
    if (!engine) {
      throw new Error(`There is no engine “${engineId}”.`);
    }

    // Only engines whose marks can be mirrored have marks that can be turned.
    const turns = turned && supportsPaintSymmetry(brush) ? turned : undefined;
    const target = turns ? { ...renderer, paint: (dabs: Parameters<typeof renderer.paint>[0]) => renderer.paint(dabs.map((dab) => movedDab(dab as Dab, turns))) } : renderer;
    const placed = (samples: readonly Sample[]) => (turned && !turns ? samples.map((sample) => ({ ...sample, ...symmetryPoint(sample, turned) })) : samples);
    for (const [index, contact] of contacts.entries()) {
      const { contact: plan, session } = compileStrokeContact(
        {
          target: Object.freeze({ type: 'pixels', id: layer.id }), documentRevision: document.revision, brush: snapshotStrokeBrush(brush), engineId,
          processorId: 'none', seed: (seed + index) >>> 0, clip, brushLod: 0, adaptiveQuality: false,
          view: Object.freeze({ x: 0, y: 0, zoom: 1, angle: 0, mirrored: false }), modifiers: undefined, features: Object.freeze({})
        },
        { layer, layers: [layer], historySource: undefined }, engine, createReplacementProcessor(), target,
        (mask) => frame.renderer!.clipStroke(mask), runtime.strokeLayers.images.open()
      );
      try {
        for (const step of contact) {
          if ('rest' in step) {
            await session.idle?.(step.rest);
            continue;
          }

          for (let offset = 0; offset < step.samples.length; offset += packet) {
            await session.add(placed(step.samples.slice(offset, offset + packet)));
          }
        }

        await session.finish();
      } finally {
        plan.release();
      }
    }
  } catch (error) {
    throw new Error(`A stroke${name === undefined ? '' : ` of the brush “${name}”`} cannot be painted. ${errorMessage(error)}`, { cause: error });
  }
}

/** How many samples an engine gets at once, as a pen's come in packets too. */
const packet = 64;

/** Makes the images of the brush of `stroke` ready: those the drawing keeps, or those of the brush in hand. */
async function loadImages(runtime: StrokeLayerRuntime, { stroke }: BrushStroke) {
  const { images } = runtime.strokeLayers;
  for (const id of stroke.brush.images) {
    if (!images.has(id)) {
      const kept = runtime.document.brushImages.get(id);
      const image = kept
        ? { id, width: kept.width, height: kept.height, format: 'r8unorm' as const, pixels: await imageBytes(kept, (tile) => loadTile(runtime, tile)) }
        : borrowed(runtime, id);
      if (!image) {
        throw new Error('Its images are not in this drawing. Give the stroke another brush.');
      }

      images.put(image);
    }
  }
}

function borrowed({ resources }: StrokeLayerRuntime, id: string): BrushResource | undefined {
  if (!resources.has(id)) {
    return undefined;
  }

  const scope = resources.open();
  try {
    return scope.get(id);
  } finally {
    scope.release();
  }
}

/** Has the drawing keep the images of the brushes of `strokes`, which were painted, so that they can be painted anew. */
export function keepBrushImages(runtime: StrokeLayerRuntime, strokes: readonly VectorShape[]) {
  const { document, strokeLayers } = runtime;
  const missing = new Set(strokes.flatMap(({ stroke }) => stroke?.brush?.images ?? []).filter((id) => !document.brushImages.has(id)));
  if (missing.size) {
    const scope = strokeLayers.images.open();
    try {
      document.keepBrushImages(new Map([...missing].map((id) => [id, brushImage(scope.get(id))])));
    } finally {
      scope.release();
    }
  }
}
