import { errorMessage } from '@taperpaint/solid-gpu/errors';
import { startSide, type MixerStart } from '@taperpaint/abr-paint/gpu/toolState';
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
import type { PrintJob } from '../gpu/strokePrints';
import { asRough, isRough, packTile, TILE_BYTES, tileCoordinates, tileHasAlpha, unpackTile, type TileData } from '../tilePixels';
import type { Print } from '../strokePrint';
import { brushReads, lineBrushRefusal, printLook, type LineBrush } from '../vectorBrush';
import type { ShapeBounds, VectorShape } from '../vectorShapes';
import { reordered } from '../vectorTiles';
import { record } from '../protocol/predicates';
import type { RuntimeState } from './runtimeState';
import { loadTile } from './storageService';
import { createSources, sameStrokes, type Sources } from './strokeSources';
import { createStrokePrints, keepLeft, leftBy, printsOf, whereDrawn, type StrokePrints } from './strokePrints';
import type { KnownLines } from './strokeLines';
import type { KnownPicture } from './strokePicture';
import type { Refinement } from './strokeRefinement';
import type { Sketch, StrokesAtHand } from './strokeSketch';
import { compileStrokeContact, snapshotStrokeBrush } from './strokeExecutionPlan';

export type StrokeLayerRuntime = Pick<RuntimeState, 'document' | 'frame' | 'modules' | 'resources' | 'save' | 'strokeLayers'>;

/** What painting layers of strokes keeps between edits. */
export type StrokeLayerState = {
  /** The images of the brushes of strokes. Its own, so that a stroke painted anew never evicts those of the brush in hand. */
  images: ReturnType<typeof createBrushResources>;
  /** What strokes paint by themselves; see `printsOf`. */
  prints: StrokePrints;
  /** Where strokes of a list take paint from; see `createSources`. */
  sources: WeakMap<readonly VectorShape[], Sources>;
  /** Where each stroke paints and what it takes from there. */
  reach: WeakMap<VectorShape, Reach>;
  /** What a tile held under a stroke that changed, for the next change of it, as while it is dragged. */
  under: Map<string, Fold>;
  /** What the latest rough look at a change found out, for the next one of the same strokes; see `sketchStrokes`. */
  sketch?: Sketch | undefined;
  /** The strokes that are likely to change next; see `setStrokesAtHand`. */
  atHand?: StrokesAtHand | undefined;
  /** Several strokes as one picture; see `strokePicture`. */
  picture?: KnownPicture | undefined;
  /** Strokes that change, shown as lines; see `sketchLines`. */
  lines?: KnownLines | undefined;
  /** How many milliseconds a brush took along each stroke the last time, by the id of the stroke. */
  took: Map<string, number>;
  /** What is left to paint in full of strokes that were changed; see `refineStrokes`. */
  refinement?: Refinement | undefined;
};

/** The tiles a stroke marks, and for one that changes the paint under it those it reads. */
type Reach = { marks: ReadonlySet<string>; reads?: ReadonlySet<string> };

/**
 * The pixels that `strokes` left in a tile, one over the other. Where one of them paints by what lies under it, this is
 * true only while the last such one takes its paint from the same `sources`, which end with it.
 */
export type Fold = { strokes: readonly VectorShape[]; sources?: readonly VectorShape[]; pixels: TileData | undefined };

/** A tile being painted: the strokes that reach it, now and as the layer has them, and how many of those now it has. */
type Work = {
  now: BrushStroke[]; had: VectorShape[]; from: Fold; done: number;
  /** The latest of those now, whose prints wait to be laid on it, and after how many of them its state is to be kept. */
  laid: BrushStroke[]; asked: number[];
};

export function createStrokeLayerState(): StrokeLayerState {
  return { images: createBrushResources(), prints: createStrokePrints(), sources: new WeakMap(), reach: new WeakMap(), under: new Map(), took: new Map() };
}

/** Lets go of all that is known of the strokes of a drawing that is no longer open. */
export function forgetStrokes({ strokeLayers }: Pick<StrokeLayerRuntime, 'strokeLayers'>) {
  strokeLayers.prints = createStrokePrints();
  strokeLayers.under.clear();
  strokeLayers.sketch = undefined;
  strokeLayers.atHand = undefined;
  strokeLayers.refinement = undefined;
  strokeLayers.picture = undefined;
  strokeLayers.lines = undefined;
  strokeLayers.took.clear();
}

/**
 * Paints a layer of strokes where `next` differs from the strokes it has: the tiles that a stroke reaches which came,
 * went, changed or moved over or under others, by painting those that reach them one after another, as if a pen drew
 * them. A stroke that changes the paint under it hands a change on to all it reaches. Resolves to the strokes to keep,
 * with where each paints written down, and those tiles. Runs between strokes.
 */
export async function paintStrokes(
  runtime: StrokeLayerRuntime, before: Parameters<PaintStrokes>[0], next: readonly VectorShape[]
): ReturnType<PaintStrokes> {
  const strokes = await measuredAll(runtime, before.shapes, next);
  return { shapes: strokes, tiles: await paintTiles(runtime, strokes, { ...await changesOf(runtime, before.shapes, strokes), before }) };
}

/** `next` as strokes, each that is not among `before` with the box around its marks. */
export async function measuredAll(runtime: StrokeLayerRuntime, before: readonly VectorShape[], next: readonly VectorShape[]): Promise<BrushStroke[]> {
  const known = new Set(before);
  const strokes: BrushStroke[] = [];
  for (const shape of next) {
    strokes.push(known.has(shape) || runtime.strokeLayers.reach.has(shape) ? brushStroke(shape) : await measured(runtime, brushStroke(shape)));
  }

  return strokes;
}

export function brushStroke(shape: VectorShape): BrushStroke {
  if (!isBrushStroke(shape)) {
    throw new Error('A layer of strokes holds strokes of brushes only.');
  }

  return shape;
}

/**
 * Paints the tiles `altered` of a layer that holds `strokes`, by painting those that reach them one after another, from
 * the latest state that is known of each: the tiles of the layer `before`, where `known` has them if that says which are
 * right, those in `under`, or `ground` with nothing painted on it. Has `under` remember what the tiles hold below what is
 * new or `affected`, or with `keep` all of what they hold. `lodOf` says which strokes are painted fast, as for a view that
 * much smaller. What only shows about the same is remembered in `rough` instead. Resolves to these tiles, undefined where
 * nothing is painted; those that go on from a rough tile of the layer are rough too.
 */
export async function paintTiles(runtime: StrokeLayerRuntime, strokes: readonly BrushStroke[], { altered, affected, before, under = runtime.strokeLayers.under, ground, keep = false, rough, lodOf = () => 0 }: {
  altered: ReadonlySet<string>;
  affected: ReadonlySet<VectorShape>;
  before?: Parameters<PaintStrokes>[0] & { known?: ReadonlyMap<string, unknown> };
  under?: Map<string, Fold>;
  ground?: Uint8Array;
  keep?: boolean;
  rough?: Map<string, Fold>;
  lodOf?: (stroke: BrushStroke) => number;
}): Promise<Map<string, TileData | undefined>> {
  const { renderer, lost } = runtime.frame;
  if (!renderer || lost) {
    throw new Error('The drawing engine is not ready.');
  }

  if (!altered.size) {
    return new Map();
  }

  const nothing: Fold = { strokes: [], pixels: ground };
  const sources = createSources(runtime, strokes);
  const sourcesBefore = before && createSources(runtime, before.shapes);
  const place = new Map(strokes.map((stroke, index) => [stroke, index]));
  const work = new Map<string, Work>();
  /** The tiles that hold something rough. */
  const inexact = new Set<string>();
  for (const key of altered) {
    await take(key);
  }

  await takeAllRead();
  const id = 'strokes';
  /** What the tiles hold so far; those whose pixels are on the GPU only are in `resident`. */
  const state = new Map<string, TileData>();
  const resident = new Set<string>();
  for (const [key, { from }] of work) {
    if (from.pixels) {
      state.set(key, from.pixels);
    }
  }

  const keeps = work.size <= renderer.keepLimit();
  try {
    await remember(work.keys());
    for (const stroke of strokes) {
      const due = [...work].filter(([, { now, done }]) => now[done] === stroke).map(([key]) => key);
      if (!due.length) {
        continue;
      }

      if (printLook(stroke.stroke.brush)) {
        // Its print goes on later, with those of the strokes after it.
        for (const key of due) {
          const own = work.get(key)!;
          own.done++;
          own.laid.push(stroke);
          if (isRemembered(key)) {
            own.asked.push(own.laid.length);
          }
        }

        continue;
      }

      // It takes in what lies under it, which has to be there now.
      const taken = [...due, ...(await reachOf(runtime, stroke)).reads ?? []];
      await lay(taken);
      if (taken.some((key) => inexact.has(key))) {
        due.forEach((key) => inexact.add(key));
      }

      const layer: Layer = { id, name: '', visible: true, opacity: 1, blend: 'normal', tiles: state, ...(stroke.stroke.brush.keepsAlpha && { alphaLock: true }) };
      // One that reads its tiles has all of them due, and is faster without a clip.
      const clip = brushReads(stroke.stroke.brush.settings) ? undefined : clipTo(due);
      for (const [key, pixels] of await paintStroke(runtime, stroke, { layer, clip, keeps, lod: lodOf(stroke) })) {
        resident.delete(key);
        if (pixels === 'resident') {
          resident.add(key);
          state.set(key, onGpu);
        } else if (pixels) {
          state.set(key, pixels);
        } else {
          state.delete(key);
        }
      }

      due.forEach((key) => work.get(key)!.done++);
      await remember(due);
      if (!ground && !rough && !due.some((key) => inexact.has(key))) {
        // Unlike a print, painting it again would take all that it takes in.
        await read(due.filter((key) => resident.has(key)));
        keepLeft(runtime, stroke, new Map(await Promise.all(due.map(async (key) => {
          const { now, done } = work.get(key)!;
          const pixels = state.get(key);
          return [key, await foldOf(now.slice(0, done), sources, pixels && (await loadTile(runtime, pixels)))] as const;
        }))));
      }
    }

    await lay(altered);
    await read([...resident].filter((key) => altered.has(key)));
  } finally {
    renderer.releaseLayer(id);
  }

  return new Map([...altered].map((key) => [key, inexact.has(key) && !rough ? roughTile(state.get(key)) : state.get(key)]));

  /**
   * Has the tile `key` painted, from the pixels that are known to have the most of its strokes, but no more than
   * `most` of them.
   */
  async function take(key: string, most = Infinity) {
    let own = work.get(key);
    if (!own) {
      const now = await reaching(strokes, key);
      own = { now, had: before ? await reaching(before.shapes, key) : now, from: nothing, done: 0, laid: [], asked: [] };
      work.set(key, own);
    }

    const { now, had } = own;
    const left = before && (before.known?.has(key) ?? true) ? await foldOf(had, sourcesBefore!, before.tiles.get(key)) : undefined;
    // The topmost stroke without a print after which it is known what the tile held.
    const known = ground ? [] : now.slice(0, most).flatMap((stroke) => leftBy(runtime, stroke)?.get(key) ?? []);
    own.from = nothing;
    for (const fold of [left, rough?.get(key), under.get(key), ...known.reverse()]) {
      if (fold && fold.strokes.length > own.from.strokes.length && fold.strokes.length <= most && await fits(fold, now)) {
        own.from = fold;
      }
    }

    own.done = own.from.strokes.length;
    if (own.from === left && isRough(before!.tiles.get(key) ?? nothingThere)) {
      inexact.add(key);
    } else {
      inexact.delete(key);
    }
  }

  /** Whether a tile that the strokes `now` reach held `fold` on the way. */
  async function fits({ strokes: own, sources: from }: Fold, now: readonly VectorShape[]) {
    return startsWith(now, own) && (!from || sameStrokes(await sources.of(from.at(-1)!), from));
  }

  /** Has every tile painted that a stroke reads which is, up to what it held as that stroke was painted. */
  async function takeAllRead() {
    for (let grew = true; grew;) {
      grew = false;
      for (const stroke of strokes) {
        const { marks, reads } = brushReads(stroke.stroke.brush.settings) ? await reachOf(runtime, stroke) : {};
        if (!reads || ![...marks!].some((key) => { const own = work.get(key); return !!own && own.now.indexOf(stroke) >= own.done; })) {
          continue;
        }

        for (const key of new Set([...marks!, ...reads])) {
          const now = work.get(key)?.now ?? await reaching(strokes, key);
          const over = now.findIndex((other) => place.get(other)! >= place.get(stroke)!);
          const most = over < 0 ? now.length : over;
          if (!work.has(key) || work.get(key)!.done > most) {
            await take(key, most);
            grew = true;
          }
        }
      }
    }
  }

  async function reaching<Shape extends VectorShape>(shapes: readonly Shape[], key: string): Promise<Shape[]> {
    const found: Shape[] = [];
    for (const shape of shapes) {
      if (mayReach(shape, key) && (await reachOf(runtime, shape)).marks.has(key)) {
        found.push(shape);
      }
    }

    return found;
  }

  /** Keeps what the tiles `keys` hold where what comes next is not as it was before. */
  async function remember(keys: Iterable<string>) {
    const ready = [...keys].filter(isRemembered);
    await read(ready.filter((key) => resident.has(key)));
    for (const key of ready) {
      const { now, done } = work.get(key)!;
      const pixels = state.get(key);
      await keepUnder(key, now.slice(0, done), pixels && (await loadTile(runtime, pixels)));
    }

    forgetOldest();
  }

  /** Whether what the tile `key` holds now is what a later change of the layer will start from. */
  function isRemembered(key: string) {
    const { now, had, done } = work.get(key)!;
    const same = keep ? -1 : now.findIndex((stroke, index) => stroke !== had[index] || affected.has(stroke));
    return altered.has(key) && done === (same < 0 ? now.length : same) && (keep || done < had.length);
  }

  async function keepUnder(key: string, own: readonly VectorShape[], pixels: TileData | undefined) {
    if (rough) {
      rough.set(key, await foldOf(own, sources, pixels));
    } else if (!inexact.has(key)) {
      under.delete(key);
      under.set(key, await foldOf(own, sources, pixels));
    }
  }

  function forgetOldest() {
    for (const key of under.keys()) {
      if (under.size <= rememberedTiles) {
        break;
      }

      under.delete(key);
    }
  }

  /** Lays the prints that wait on those of the tiles `keys` that are worked on. */
  async function lay(keys: Iterable<string>) {
    const waiting = [...new Set(keys)].filter((key) => work.get(key)?.laid.length);
    if (!waiting.length) {
      return;
    }

    const printsBy = new Map<BrushStroke, ReadonlyMap<string, Print>>();
    for (const stroke of new Set(waiting.flatMap((key) => work.get(key)!.laid))) {
      printsBy.set(stroke, await printsOf(runtime, stroke, lodOf(stroke)));
    }

    await read(waiting.filter((key) => resident.has(key)));
    const jobs = await Promise.all(waiting.map(async (key) => {
      const { laid, asked } = work.get(key)!;
      const pixels = state.get(key);
      /** How many prints lie on the tile once this many strokes went over it, as some of them may have left it alone. */
      const count = [0];
      const prints: PrintJob['prints'][number][] = [];
      for (const stroke of laid) {
        const print = printsBy.get(stroke)!.get(key);
        if (print) {
          prints.push({ print, look: printLook(stroke.stroke.brush)! });
        }

        count.push(prints.length);
      }

      const states = asked.map((strokes) => count[strokes]!);
      return { base: pixels && unpackTile(await loadTile(runtime, pixels)), prints, states, after: [...new Set([...states, prints.length])].sort((a, b) => a - b) };
    }));
    const tiles = await renderer!.layPrints(jobs);
    // What the GPU has of them is from before.
    renderer!.releaseTiles(id, waiting);
    for (const [index, key] of waiting.entries()) {
      const own = work.get(key)!;
      const { after, states, prints } = jobs[index]!;
      const packed = tiles[index]!.map((tile) => (tileHasAlpha(tile) ? packTile(tile) : undefined));
      const before = own.done - own.laid.length;
      for (const [at, strokes] of own.asked.entries()) {
        await keepUnder(key, own.now.slice(0, before + strokes), packed[after.indexOf(states[at]!)]);
      }

      const pixels = packed[after.indexOf(prints.length)];
      if (pixels) {
        state.set(key, pixels);
      } else {
        state.delete(key);
      }

      own.laid = [];
      own.asked = [];
    }
    forgetOldest();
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

const nothingThere = new Uint8Array(0);

/** `tile` marked as rough; one that holds nothing has to say so too. */
export function roughTile(tile: TileData | undefined): TileData {
  if (tile && isRough(tile)) {
    return tile;
  }

  // The same pixels may be held elsewhere as what they are in full.
  return asRough(tile ? (tile as Uint8Array).slice() : packTile(new Uint8Array(TILE_BYTES)));
}

/** Stands for a tile whose pixels are on the GPU, where all that asks for them finds them first. */
const onGpu = Uint8Array.of(1);
/** The width in pixels from which a brush covers a large part of a tile with each mark. */
export const largeBrush = TILE_SIZE / 2;
/** How many tiles are remembered under strokes that change. */
export const rememberedTiles = 256;

/** `strokes` of a tile, with the pixels they left. */
async function foldOf(strokes: readonly VectorShape[], sources: Sources, pixels: TileData | undefined): Promise<Fold> {
  const last = strokes.findLast((stroke) => stroke.stroke?.brush && !printLook(stroke.stroke.brush));
  return { strokes, pixels, ...(last && { sources: await sources.of(last) }) };
}

function startsWith(list: readonly VectorShape[], start: readonly VectorShape[]) {
  return start.length <= list.length && start.every((shape, index) => shape === list[index]);
}

/**
 * The tiles that show something else once a layer holds `next` in place of `before`, and the strokes that paint
 * otherwise: those that are new, and those that read a tile which a stroke under them changed.
 */
export async function changesOf(runtime: StrokeLayerRuntime, before: readonly VectorShape[], next: readonly BrushStroke[]) {
  const altered = new Set<string>();
  const affected = new Set<VectorShape>();
  const kept = new Set<VectorShape>(next);
  const known = new Set(before);
  const moved = new Set(reordered(before.filter((shape) => kept.has(shape)), next.filter((stroke) => known.has(stroke))));
  const alter = async (shape: VectorShape) => (await reachOf(runtime, shape)).marks.forEach((key) => altered.add(key));
  const [old, own] = [before.values(), next.values()];
  // Both go on together from one stroke that stayed where it was to the next, and what lies between came or went.
  for (const stroke of [...next.filter((stroke) => known.has(stroke) && !moved.has(stroke)), undefined]) {
    for (let { value } = old.next(); value && value !== stroke; { value } = old.next()) {
      await alter(value);
    }

    for (let { value } = own.next(); value && value !== stroke; { value } = own.next()) {
      affected.add(value);
      await alter(value);
    }

    const reads = stroke && brushReads(stroke.stroke.brush.settings) && altered.size ? (await reachOf(runtime, stroke)).reads : undefined;
    if (stroke && reads && [...reads].some((key) => altered.has(key))) {
      affected.add(stroke);
      await alter(stroke);
    }
  }

  return { altered, affected };
}

/** A selection of whole tiles. */
function clipTo(keys: readonly string[]): SelectionMask {
  return { outside: 0, tiles: new Map(keys.map((key) => [key, wholeTile])) };
}

const wholeTile = new Uint8Array(TILE_SIZE * TILE_SIZE).fill(255);

/** Whether `shape` can reach the tile `key`, by the box around where it paints. */
function mayReach({ stroke }: VectorShape, key: string): boolean {
  const box = stroke?.brush?.painted;
  if (!box) {
    return true;
  }

  const [column, row] = tileCoordinates(key);
  return box.left < (column + 1) * TILE_SIZE && box.right > column * TILE_SIZE && box.top < (row + 1) * TILE_SIZE && box.bottom > row * TILE_SIZE;
}

/** Where `shape` paints. */
export async function reachOf(runtime: StrokeLayerRuntime, shape: VectorShape): Promise<Reach> {
  const { reach } = runtime.strokeLayers;
  let own = reach.get(shape);
  if (!own) {
    if (!isBrushStroke(shape)) {
      throw new Error('A layer of strokes holds strokes of brushes only.');
    }

    ({ reach: own } = await marksOf(runtime, shape));
    reach.set(shape, own);
  }

  return own;
}

/** `stroke` with the box around its marks. */
export async function measured(runtime: StrokeLayerRuntime, changed: BrushStroke): Promise<BrushStroke> {
  const stroke = withoutStaleTrace(changed);
  const { reach, bounds } = await marksOf(runtime, stroke);
  const { painted: _, foreseen: _foreseen, ...brush } = stroke.stroke.brush;
  const own = { ...stroke, stroke: { ...stroke.stroke, brush: { ...brush, ...(bounds && { painted: bounds }) } } };
  runtime.strokeLayers.reach.set(own, reach);
  return own;
}

/** Where `stroke` leaves marks, found without painting them. */
async function marksOf(runtime: StrokeLayerRuntime, stroke: BrushStroke) {
  const { stroke: drawn, by = { x: 0, y: 0 } } = whereDrawn(stroke);
  const marks = new Set<string>();
  const reads = brushReads(stroke.stroke.brush.settings);
  const read = new Set<string>();
  let bounds: ShapeBounds | undefined;
  await contacts(runtime, drawn, {
    supportsPaintRound: true,
    begin() {},
    async paint(dabs) {
      for (const dab of dabs.map((dab) => ({ ...dab, x: dab.x + by.x, y: dab.y + by.y }))) {
        const reach = dab.radius + 1;
        dabTiles(dab).forEach((key) => marks.add(key));
        if (reads === 'smear') {
          // It picks up a square, whose corners reach further than its round mark.
          for (let row = Math.floor((dab.y - reach) / TILE_SIZE); row <= Math.floor((dab.y + reach) / TILE_SIZE); row++) {
            for (let column = Math.floor((dab.x - reach) / TILE_SIZE); column <= Math.floor((dab.x + reach) / TILE_SIZE); column++) {
              read.add(`${column},${row}`);
            }
          }
        }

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
  if (reads === 'filter') {
    // Every pixel is mixed with those beside it, also over the edge of its tile.
    for (const key of marks) {
      const [column, row] = tileCoordinates(key);
      [-1, 0, 1].forEach((down) => [-1, 0, 1].forEach((right) => read.add(`${column + right},${row + down}`)));
    }
  }

  const reach: Reach = { marks, ...(reads && { reads: read }) };
  return { reach, bounds };
}

/** Paints `stroke` on `layer` within `clip`. Resolves to the tiles it touched, or with `keeps` leaves them on the GPU. */
async function paintStroke(
  runtime: StrokeLayerRuntime, stroke: BrushStroke, { layer, clip, keeps, lod }: { layer: Layer; clip: SelectionMask | undefined; keeps: boolean; lod: number }
): Promise<Map<string, Uint8Array | 'resident' | undefined>> {
  const renderer = runtime.frame.renderer!;
  const touched = new Map<string, Uint8Array | 'resident' | undefined>();
  await contacts(runtime, stroke, {
    ...brushStrokeRenderer(renderer),
    begin(layer, brush, solver, settings, firstUse) {
      const mixer = record(settings) && record(settings.mixer) ? settings.mixer : undefined;
      return renderer.begin(layer, brush, solver, mixer ? { ...(settings as object), mixer: { ...mixer, start: mixerStart(runtime, stroke) } } : settings, firstUse);
    },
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
  }, { layer, clip, lod });
  return touched;
}

/** Moves the brush of `stroke` along it, with a contact for each of its lines, over `renderer`. */
export async function contacts(
  runtime: StrokeLayerRuntime, stroke: BrushStroke, renderer: BrushStrokeRenderer, { layer, clip, lod = 0 }: { layer: Layer; clip?: SelectionMask | undefined; lod?: number }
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
          processorId: 'none', seed: (seed + index) >>> 0, clip, brushLod: lod, adaptiveQuality: lod > 0,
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

/** The paint that the Mixer Brush of `stroke` begins with, or null for that of a brush that was just chosen. */
function mixerStart({ strokeLayers }: StrokeLayerRuntime, { stroke: { brush: { mixer } } }: BrushStroke): MixerStart | null {
  if (!mixer) {
    return null;
  }

  const { wells, ...start } = mixer;
  if (!wells) {
    return start;
  }

  const scope = strokeLayers.images.open();
  try {
    return { ...start, wells: scope.get(wells).pixels };
  } finally {
    scope.release();
  }
}

/**
 * The paint the Mixer Brush in hand had as its latest stroke began, as that stroke keeps it, with the image it needs
 * for that; nothing for the paint of a brush that was just chosen.
 */
export async function latestMixerStart(runtime: StrokeLayerRuntime, imageId: string): Promise<Pick<LineBrush, 'mixer' | 'images'>> {
  const start = await runtime.frame.renderer!.mixerStart();
  if (!start) {
    return { images: [] };
  }

  const { wells, reservoir, ...mixer } = start;
  if (wells) {
    const width = startSide * 4;
    runtime.strokeLayers.images.put({ id: imageId, width, height: wells.length / width, format: 'r8unorm', pixels: wells });
  }

  return { mixer: { ...mixer, ...(reservoir && { reservoir: [...reservoir] }), ...(wells && { wells: imageId }) }, images: wells ? [imageId] : [] };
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
