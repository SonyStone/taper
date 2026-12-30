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
import { tileCoordinates, unpackTile, type TileData } from '../tilePixels';
import { brushErases, brushReads, lineBrushRefusal, paintingAs, type LineBrush } from '../vectorBrush';
import type { ShapeBounds, VectorShape } from '../vectorShapes';
import { shownThrough, type PaintOnTop } from '../shownThrough';
import { reordered } from '../vectorTiles';
import { record } from '../protocol/predicates';
import type { RuntimeState } from './runtimeState';
import { loadTile } from './storageService';
import { compileStrokeContact, snapshotStrokeBrush } from './strokeExecutionPlan';

type StrokeLayerRuntime = Pick<RuntimeState, 'document' | 'frame' | 'modules' | 'resources' | 'save' | 'strokeLayers'>;

/** What painting layers of strokes keeps between edits. */
export type StrokeLayerState = {
  /** The images of the brushes of strokes. Its own, so that a stroke painted anew never evicts those of the brush in hand. */
  images: ReturnType<typeof createBrushResources>;
  /** Where each stroke paints and what it takes from there. */
  reach: WeakMap<VectorShape, Reach>;
  /** What a tile held under a stroke that changed, for the next change of it, as while it is dragged. */
  under: Map<string, Fold>;
  /** What the latest rough look at a change found out, for the next one of the same strokes; see `sketchStrokes`. */
  sketch?: Sketch | undefined;
};

/** The tiles a stroke marks, and for one that changes the paint under it those it reads. */
type Reach = { marks: ReadonlySet<string>; reads?: ReadonlySet<string> };

/**
 * The pixels that `strokes` left in a tile, one over the other. One of them that reads other tiles makes this true only
 * for a layer that starts with `after`, all of its strokes up to the last such one.
 */
type Fold = { strokes: readonly VectorShape[]; after?: readonly VectorShape[]; pixels: TileData | undefined };

/** A tile being painted: the strokes that reach it, now and as the layer has them, and how many of those now it has. */
type Work = { now: BrushStroke[]; had: VectorShape[]; from: Fold; done: number };

export function createStrokeLayerState(): StrokeLayerState {
  return { images: createBrushResources(), reach: new WeakMap(), under: new Map() };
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
  runtime.strokeLayers.sketch = undefined;
  const strokes = await measuredAll(runtime, before.shapes, next);
  return { shapes: strokes, tiles: await paintTiles(runtime, strokes, { ...await changesOf(runtime, before.shapes, strokes), before }) };
}

/**
 * What {@link paintStrokes} would paint, roughly, to show a change while a pen makes it: however many strokes lie over
 * those that change, only these are painted, and show through as much as the ones over them let show. That is nearly the
 * same for strokes that paint or erase. What a stroke smeared stays as it was meanwhile, and hides what changes under it;
 * one that blurs or sharpens leaves that alone.
 */
export async function sketchStrokes(
  runtime: StrokeLayerRuntime, before: Parameters<PaintStrokes>[0], next: readonly VectorShape[]
): ReturnType<PaintStrokes> {
  const { strokeLayers } = runtime;
  let same = 0;
  while (same < Math.min(before.shapes.length, next.length) && before.shapes.at(-1 - same) === next.at(-1 - same)) {
    same++;
  }

  if (!same) {
    return paintStrokes(runtime, before, next);
  }

  const old = before.shapes.slice(0, before.shapes.length - same);
  const over = before.shapes.slice(before.shapes.length - same);
  const strokes = await measuredAll(runtime, old, next.slice(0, next.length - same));
  let sketch = strokeLayers.sketch;
  // Each look at a drag starts with the strokes of the drawing; only what it does to them differs.
  if (sketch?.of !== before.shapes || sketch.old.length !== old.length || sketch.tiles.size > rememberedTiles) {
    sketch = strokeLayers.sketch = { of: before.shapes, old, tiles: new Map() };
  }

  const change = await changesOf(runtime, old, strokes);
  const missing = new Set([...change.altered].filter((key) => !sketch.tiles.has(key)));
  if (missing.size) {
    const kept = new Set<VectorShape>(strokes);
    const under = await paintTiles(runtime, old.map(brushStroke), { altered: missing, affected: new Set(old.filter((stroke) => !kept.has(stroke))) });
    const tops = await paintOnTop(runtime, over.map(brushStroke), missing);
    for (const key of missing) {
      const [whole, own] = await Promise.all([before.tiles.get(key), under.get(key)].map((tile) => tile && loadTile(runtime, tile)));
      sketch.tiles.set(key, { under: own, top: tops.get(key), whole: whole && unpackTile(whole) });
    }
  }

  const { tiles: known } = sketch;
  const painted = await paintTiles(runtime, strokes, {
    ...change, before: { shapes: old, tiles: new Map([...known].flatMap(([key, { under }]) => (under ? [[key, under] as const] : []))), known }
  });
  const tiles = new Map<string, TileData | undefined>();
  for (const [key, own] of painted) {
    const { under, top, whole } = known.get(key)!;
    const pixels = own && (await loadTile(runtime, own));
    tiles.set(key, top ? shownThrough(whole, under && unpackTile(under), pixels && unpackTile(pixels), top) : pixels);
  }

  return { shapes: [...strokes, ...over], tiles };
}

/** What stays the same while strokes of a layer change: the strokes `old`, up to the topmost one of these, and each tile looked at. */
type Sketch = { of: readonly VectorShape[]; old: readonly VectorShape[]; tiles: Map<string, SketchTile> };

/**
 * A tile as the drawing has it, `whole`, and as the strokes up to the topmost one that changes left it, with the paint of
 * those over them, undefined where there are none.
 */
type SketchTile = { whole: Uint8Array | undefined; under: Uint8Array | undefined; top: PaintOnTop | undefined };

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

  /** What stands for each stroke: one that smears hides what is under it as its paint would, one that filters does nothing. */
  const own = strokes.flatMap((stroke) => {
    const reads = brushReads(stroke.stroke.brush.settings);
    return reads === 'filter' ? [] : reads ? [hiding(runtime, stroke)] : [stroke];
  });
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

/** A stroke of plain paint with the marks of `stroke`. */
function hiding({ strokeLayers: { reach } }: StrokeLayerRuntime, stroke: BrushStroke): BrushStroke {
  const { mixer: _, ...brush } = stroke.stroke.brush;
  const own = { ...stroke, stroke: { ...stroke.stroke, brush: { ...brush, settings: paintingAs(brush.settings) } } };
  reach.set(own, { marks: reach.get(stroke)!.marks });
  return own;
}

/** A tile of paint that hides all, which strokes can erase from. */
const opaque = new Uint8Array(TILE_SIZE * TILE_SIZE * 4).fill(255);

/** `next` as strokes, each that is not among `before` with the box around its marks. */
async function measuredAll(runtime: StrokeLayerRuntime, before: readonly VectorShape[], next: readonly VectorShape[]): Promise<BrushStroke[]> {
  const known = new Set(before);
  const strokes: BrushStroke[] = [];
  for (const shape of next) {
    strokes.push(known.has(shape) ? brushStroke(shape) : await measured(runtime, brushStroke(shape)));
  }

  return strokes;
}

function brushStroke(shape: VectorShape): BrushStroke {
  if (!isBrushStroke(shape)) {
    throw new Error('A layer of strokes holds strokes of brushes only.');
  }

  return shape;
}

/**
 * Paints the tiles `altered` of a layer that holds `strokes`, by painting those that reach them one after another, from
 * the latest state that is known of each: the tiles of the layer `before`, where `known` has them if that says which are
 * right, those in `under`, or `ground` with nothing painted on it. Has `under` remember what the tiles hold below what is
 * new or `affected`. Resolves to these tiles, undefined where nothing is painted.
 */
async function paintTiles(runtime: StrokeLayerRuntime, strokes: readonly BrushStroke[], { altered, affected, before, under = runtime.strokeLayers.under, ground }: {
  altered: ReadonlySet<string>;
  affected: ReadonlySet<VectorShape>;
  before?: Parameters<PaintStrokes>[0] & { known?: ReadonlyMap<string, unknown> };
  under?: Map<string, Fold>;
  ground?: Uint8Array;
}): Promise<Map<string, TileData | undefined>> {
  const { renderer, lost } = runtime.frame;
  if (!renderer || lost) {
    throw new Error('The drawing engine is not ready.');
  }

  if (!altered.size) {
    return new Map();
  }

  const nothing: Fold = { strokes: [], pixels: ground };
  const place = new Map(strokes.map((stroke, index) => [stroke, index]));
  const work = new Map<string, Work>();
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

      const layer: Layer = { id, name: '', visible: true, opacity: 1, blend: 'normal', tiles: state, ...(stroke.stroke.brush.keepsAlpha && { alphaLock: true }) };
      // One that reads its tiles has all of them due, and is faster without a clip.
      const clip = brushReads(stroke.stroke.brush.settings) ? undefined : clipTo(due);
      for (const [key, pixels] of await paintStroke(runtime, stroke, { layer, clip, keeps })) {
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
    }

    await read([...resident].filter((key) => altered.has(key)));
  } finally {
    renderer.releaseLayer(id);
  }

  return new Map([...altered].map((key) => [key, state.get(key)]));

  /**
   * Has the tile `key` painted, from the pixels that are known to have the most of its strokes, but no more than
   * `most` of them.
   */
  async function take(key: string, most = Infinity) {
    let own = work.get(key);
    if (!own) {
      const now = await reaching(strokes, key);
      own = { now, had: before ? await reaching(before.shapes, key) : now, from: nothing, done: 0 };
      work.set(key, own);
    }

    const { now, had } = own;
    const left = before && (before.known?.has(key) ?? true) ? foldOf(had, before.shapes, before.tiles.get(key)) : undefined;
    const folds = [left, under.get(key), nothing].flatMap((fold) => (
      fold && fold.strokes.length <= most && startsWith(now, fold.strokes) && startsWith(strokes, fold.after ?? []) ? [fold] : []
    ));
    own.from = folds.reduce((best, fold) => (fold.strokes.length > best.strokes.length ? fold : best));
    own.done = own.from.strokes.length;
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
    const ready = [...keys].filter((key) => {
      const { now, had, done } = work.get(key)!;
      const same = now.findIndex((stroke, index) => stroke !== had[index] || affected.has(stroke));
      return altered.has(key) && done === (same < 0 ? now.length : same) && done < had.length;
    });
    await read(ready.filter((key) => resident.has(key)));
    for (const key of ready) {
      const { now, done } = work.get(key)!;
      const pixels = state.get(key);
      under.delete(key);
      under.set(key, foldOf(now.slice(0, done), strokes, pixels && (await loadTile(runtime, pixels))));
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

/** Stands for a tile whose pixels are on the GPU, where all that asks for them finds them first. */
const onGpu = Uint8Array.of(1);
/** How many tiles are remembered under strokes that change. */
const rememberedTiles = 256;

/** `strokes` of a tile of the layer that has `all`, with the pixels they left. */
function foldOf(strokes: readonly VectorShape[], all: readonly VectorShape[], pixels: TileData | undefined): Fold {
  const last = strokes.findLast(({ stroke }) => stroke?.brush && brushReads(stroke.brush.settings));
  return { strokes, pixels, ...(last && { after: all.slice(0, all.indexOf(last) + 1) }) };
}

function startsWith(list: readonly VectorShape[], start: readonly VectorShape[]) {
  return start.length <= list.length && start.every((shape, index) => shape === list[index]);
}

/**
 * The tiles that show something else once a layer holds `next` in place of `before`, and the strokes that paint
 * otherwise: those that are new, and those that read a tile which a stroke under them changed.
 */
async function changesOf(runtime: StrokeLayerRuntime, before: readonly VectorShape[], next: readonly BrushStroke[]) {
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
async function reachOf(runtime: StrokeLayerRuntime, shape: VectorShape): Promise<Reach> {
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
async function measured(runtime: StrokeLayerRuntime, changed: BrushStroke): Promise<BrushStroke> {
  const stroke = withoutStaleTrace(changed);
  const { reach, bounds } = await marksOf(runtime, stroke);
  const { painted: _, ...brush } = stroke.stroke.brush;
  const own = { ...stroke, stroke: { ...stroke.stroke, brush: { ...brush, ...(bounds && { painted: bounds }) } } };
  runtime.strokeLayers.reach.set(own, reach);
  return own;
}

/** Where `stroke` leaves marks, found without painting them. */
async function marksOf(runtime: StrokeLayerRuntime, stroke: BrushStroke) {
  const marks = new Set<string>();
  const reads = brushReads(stroke.stroke.brush.settings);
  const read = new Set<string>();
  let bounds: ShapeBounds | undefined;
  await contacts(runtime, stroke, {
    supportsPaintRound: true,
    begin() {},
    async paint(dabs) {
      for (const dab of dabs) {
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
  runtime: StrokeLayerRuntime, stroke: BrushStroke, { layer, clip, keeps }: { layer: Layer; clip: SelectionMask | undefined; keeps: boolean }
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
  }, { layer, clip });
  return touched;
}

/** Moves the brush of `stroke` along it, with a contact for each of its lines, over `renderer`. */
async function contacts(
  runtime: StrokeLayerRuntime, stroke: BrushStroke, renderer: BrushStrokeRenderer, { layer, clip }: { layer: Layer; clip?: SelectionMask | undefined }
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
