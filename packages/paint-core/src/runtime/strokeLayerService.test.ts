import { describe, expect, it } from 'vitest';
import { dabTiles, defaultBrush, TILE_SIZE, type Dab } from '../brush';
import type { BrushEngine } from '../composition/contracts';
import type { BrushStroke } from '../lineStrokes';
import { asRough, isRough, type TileData } from '../tilePixels';
import type { VectorShape } from '../vectorShapes';
import type { PrintJob } from '../gpu/strokePrints';
import { createStrokeLayerState, paintStrokes } from './strokeLayerService';
import { changeStrokes, refineNear, refineStrokes, scheduleRefinement } from './strokeRefinement';
import { prepareStrokes, setStrokesAtHand, sketchStrokes } from './strokeSketch';

const { color: _color, size: _size, ...settings } = { ...defaultBrush(), mixing: 'classic' as const };

/** A stroke along a row of tiles, from the middle of one to that of another. */
function stroke(id: string, tool: 'PbTl' | 'ErTl' | 'SmTl' | 'BlTl', [from, to]: [number, number], row = 0, seed = 1): BrushStroke {
  const y = (row + 0.5) * TILE_SIZE;
  return {
    id, matrix: [1, 0, 0, 1, 0, 0],
    geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: (from + 0.5) * TILE_SIZE, y }, { x: (to + 0.5) * TILE_SIZE, y }] }] },
    stroke: { color: '#000000', width: 60, brush: { settings: { ...settings, engine: { id: 'abr', settings: { values: { tool: { type: tool } } } } }, images: [], seed } }
  };
}

/**
 * The service over a renderer whose tiles hold a number instead of pixels, which stands for all that was painted there: a
 * mark makes another number of it and of the stroke, and one that smears or blurs of all the tiles it reads too. With
 * `colors` it is the color of the whole tile instead, which marks cover, erase or mix as those of a brush do.
 */
function mount(limit = 64, colors = false) {
  const residents = new Map<string, number>();
  let layer: { id: string; tiles: ReadonlyMap<string, TileData> } | undefined;
  let clip: ReadonlySet<string> | undefined;
  let touched = new Set<string>();
  const painted: string[] = [];
  const idOf = (key: string, id = layer!.id) => `${id}/${key}`;
  const valueOf = (key: string) => residents.get(idOf(key)) ?? numberOf(layer!.tiles.get(key) as Uint8Array | undefined);
  const renderer = {
    supportsPaintRound: true,
    clipStroke(mask?: { tiles: ReadonlyMap<string, unknown> }) {
      clip = mask && new Set(mask.tiles.keys());
    },
    begin(next: NonNullable<typeof layer>) {
      layer = next;
      touched = new Set();
    },
    async paint(dabs: readonly Dab[]) {
      for (const dab of dabs) {
        const reads = [...dab.abr as unknown as ReadonlySet<string> ?? []].map(valueOf);
        for (const key of dabTiles(dab).filter((key) => !clip || clip.has(key))) {
          const { type } = dab.abr as unknown as { type: string };
          residents.set(idOf(key), colors ? blended(valueOf(key), type, dab.flow, reads) : mixed([valueOf(key), dab.flow, dab.x, dab.y, ...reads]));
          touched.add(key);
        }
      }
    },
    preview() {},
    cancel() {},
    async finish() {
      return [...touched].map((key) => {
        const after = tileOf(residents.get(idOf(key))!);
        residents.delete(idOf(key));
        return { layerId: layer!.id, key, before: undefined, after };
      });
    },
    keepStroke: async () => [...touched],
    keepLimit: () => limit,
    readKept: async (id: string, keys: readonly string[]) => new Map(keys.map((key) => [key, tileOf(residents.get(idOf(key, id))!)])),
    restore() {}, holdPresented() {}, prepareOverview: async () => {},
    releaseLayer: (id: string) => [...residents.keys()].filter((own) => own.startsWith(`${id}/`)).forEach((own) => residents.delete(own)),
    releaseTiles: (id: string, keys: readonly string[]) => keys.forEach((key) => residents.delete(idOf(key, id))),
    layPrints: async (jobs: readonly PrintJob[]) => jobs.map(({ base, prints, after }) => {
      const states = [numberOf(base)];
      for (const { print: { color, pixels }, look } of prints) {
        const own = color ? [0, 0, 0, pixels[0]!] : [...pixels.subarray(0, 4)];
        const under = channels(states.at(-1)!);
        states.push(colors
          ? under.reduce((value, channel, index) => value * 256 + Math.round(channel * (1 - own[3]! / 255) + (look.erases ? 0 : own[index]!)), 0)
          : mixed([states.at(-1)!, ...own]));
      }

      return after.map((count) => tileOf(states[count]!));
    })
  };
  /** Marks a dab every quarter of a tile, with the tiles each reads. */
  const engine: BrushEngine = ({ brush, layer, renderer, seed, processor }) => {
    const { type } = (brush.engine!.settings as { values: { tool: { type: string } } }).values.tool;
    renderer.begin(layer, brush);
    let last = -Infinity;
    return {
      async add(samples) {
        const dabs = processor.add(samples).filter(({ x }) => x >= last + TILE_SIZE / 4 && (last = x) === x).map(({ x, y }) => {
          const dab = { x, y, radius: brush.size / 2, flow: seed! };
          const marks = dabTiles(dab);
          const reads = type === 'SmTl' ? marks : type === 'BlTl' ? marks.flatMap((key) => {
            const [column, row] = key.split(',').map(Number) as [number, number];
            return [`${column - 1},${row}`, `${column + 1},${row}`, `${column},${row - 1}`, `${column},${row + 1}`];
          }) : [];
          return { ...dab, abr: Object.assign(new Set(reads), { type }) as unknown as NonNullable<Dab['abr']> };
        });
        painted.push(...(dabs.length ? [`${seed}`] : []));
        await renderer.paint(dabs);
      },
      preview() {},
      finish: () => renderer.finish(),
      cancel: () => renderer.cancel()
    };
  };
  const queued: string[] = [];
  const document = {
    revision: 1, layerRevision: 1, brushImages: new Map(), layers: [] as { id: string; strokes: true; shapes: readonly VectorShape[]; tiles: Map<string, TileData> }[],
    settleTiles(_id: string, settled: readonly { key: string; to: TileData | undefined }[]) {
      const [layer] = document.layers;
      const tiles = new Map(layer!.tiles);
      settled.forEach(({ key, to }) => (to ? tiles.set(key, to) : tiles.delete(key)));
      document.layers = [{ ...layer!, tiles }];
      document.layerRevision++;
    }
  };
  const runtime = {
    edit: {}, stroke: {}, emit() {}, failure: (error: unknown) => { throw error; }, view: { camera: { x: 0, y: 0, zoom: 1, angle: 0, mirrored: false }, size: { width: 600, height: 300 }, dpr: 1 }, enqueue: ({ kind }: { kind: string }) => queued.push(kind), document, frame: { renderer, lost: false }, modules: { engines: { abr: engine }, selectEngine: () => 'abr' },
    resources: { has: () => false }, save: {}, strokeLayers: createStrokeLayerState()
  } as unknown as Parameters<typeof prepareStrokes>[0] & Parameters<typeof refineStrokes>[0];
  return {
    painted,
    /** Has the strokes `ids` of `layer` made ready, and tells in how many goes. */
    async atHand(layer: Painted, ...ids: string[]) {
      show(layer);
      setStrokesAtHand(runtime, { layerId: 'layer', ids });
      let goes = 0;
      for (; queued.shift(); goes++) {
        await prepareStrokes(runtime);
      }

      return goes;
    },
    /** Changes the strokes of `layer` as an edit does. */
    change: async (layer: Painted, next: readonly VectorShape[]) => changed(layer, await changeStrokes(runtime, layer, next)),
    /** Takes `steps` in the background, or all it takes, for `layer`; resolves to it and to how many were taken. */
    async refined(layer: Painted, steps = Infinity) {
      show(layer);
      scheduleRefinement(runtime);
      let taken = 0;
      while (queued.at(-1) === 'refine-strokes' && taken < steps) {
        queued.pop();
        await refineStrokes(runtime);
        taken++;
      }

      queued.length = 0;
      runtime.strokeLayers.refinement!.due = false;
      return { layer: { shapes: document.layers[0]!.shapes, tiles: document.layers[0]!.tiles }, taken, rough: runtime.strokeLayers.refinement!.rough };
    },
    near: (at: { x: number; y: number }) => refineNear(runtime, at),
    paint: (before: Parameters<typeof paintStrokes>[1], next: readonly VectorShape[]) => paintStrokes(runtime, before, next),
    sketch: (before: Parameters<typeof paintStrokes>[1], next: readonly VectorShape[]) => sketchStrokes(runtime, before, next)
  };

  function show(layer: Painted) {
    document.layers = [{ id: 'layer', strokes: true, ...layer }];
    document.layerRevision++;
  }
}

type Painted = { shapes: readonly VectorShape[]; tiles: Map<string, TileData> };
const blank: Painted = { shapes: [], tiles: new Map() };

/** The layer once `change` was made to it. */
function changed({ tiles }: Painted, change: Awaited<ReturnType<typeof paintStrokes>>): Painted {
  const next = new Map(tiles);
  change.tiles.forEach((pixels, key) => (pixels ? next.set(key, pixels) : next.delete(key)));
  return { shapes: change.shapes, tiles: next };
}

const numbers = ({ tiles }: Painted) => Object.fromEntries([...tiles].map(([key, pixels]) => [key, numberOf(pixels as Uint8Array)] as const).sort());

describe('a layer of strokes', () => {
  it('paints a stroke that changed where it reaches, and no other one twice', async () => {
    const { paint, painted } = mount();
    const [a, b, c, far] = [stroke('a', 'PbTl', [0, 1], 0, 1), stroke('b', 'PbTl', [1, 2], 0, 2), stroke('c', 'ErTl', [1, 1], 0, 3), stroke('far', 'PbTl', [8, 9], 0, 4)];
    const first = changed(blank, await paint(blank, [a, b, c, far]));
    expect(Object.keys(numbers(first))).toEqual(['0,0', '1,0', '2,0', '8,0', '9,0']);

    painted.length = 0;
    // One more on top is painted alone, over what is there.
    const more = changed(first, await paint(first, [...first.shapes, stroke('d', 'PbTl', [2, 2], 0, 5)]));
    expect(new Set(painted)).toEqual(new Set(['5']));
    // Each step of a drag starts from what lies under the stroke.
    const drag = async (from: Painted, seed: number) => paint(from, from.shapes.map((shape) => (shape.id === 'b' ? stroke('b', 'PbTl', [1, 2], 0, seed) : shape)));
    await drag(more, 20);
    painted.length = 0;
    await drag(more, 21);
    // Its brush goes along it alone: what others paint is known from before.
    expect(new Set(painted)).toEqual(new Set(['21']));
  });

  it('hands a change on through strokes that smear, as far as they carry it', async () => {
    const { paint, painted } = mount();
    const layer = changed(blank, await paint(blank, [
      stroke('base', 'PbTl', [0, 5], 0, 6), stroke('a', 'PbTl', [0, 0], 0, 1), stroke('smudge', 'SmTl', [0, 3], 0, 2), stroke('next', 'SmTl', [3, 5], 0, 3), stroke('beside', 'SmTl', [0, 5], 2, 4)
    ]));
    const { tiles } = await paint(layer, layer.shapes.map((shape) => (shape.id === 'a' ? stroke('a', 'PbTl', [0, 0], 0, 9) : shape)));
    expect([...tiles.keys()].sort()).toEqual(['0,0', '1,0', '2,0', '3,0', '4,0', '5,0']);
    // The next step of a drag does not paint again what lies under all of that.
    painted.length = 0;
    await paint(layer, layer.shapes.map((shape) => (shape.id === 'a' ? stroke('a', 'PbTl', [0, 0], 0, 10) : shape)));
    expect(new Set(painted)).toEqual(new Set(['10', '2', '3']));
    // One under it that ends before leaves the smear as it was.
    const under = await paint(layer, [stroke('new', 'PbTl', [5, 5], 0, 7), ...layer.shapes]);
    expect([...under.tiles.keys()].sort()).toEqual(['3,0', '4,0', '5,0']);
  });

  it('shows a stroke under others while it is dragged without painting those again, much as it will be', async () => {
    const { paint, sketch, painted } = mount(64, true);
    const layer = changed(blank, await paint(blank, [
      stroke('base', 'PbTl', [0, 3], 0, 6), stroke('a', 'PbTl', [0, 1], 0, 1), stroke('over', 'PbTl', [1, 2], 0, 2), stroke('eraser', 'ErTl', [1, 1], 0, 3), stroke('top', 'PbTl', [1, 1], 0, 4)
    ]));
    const drag = (to: [number, number], seed: number) => layer.shapes.map((shape) => (shape.id === 'a' ? stroke('a', 'PbTl', to, 0, seed) : shape));
    await sketch(layer, drag([0, 2], 10));
    painted.length = 0;
    const shown = await sketch(layer, drag([0, 2], 11));
    expect(new Set(painted)).toEqual(new Set(['11']));
    expect([...shown.tiles.keys()].sort()).toEqual(['0,0', '1,0', '2,0']);

    const exact = await paint(layer, drag([0, 2], 11));
    expect([...exact.tiles.keys()].sort()).toEqual(['0,0', '1,0', '2,0']);
    for (const [key, pixels] of exact.tiles) {
      const [rough, right, before] = [shown.tiles.get(key), pixels, layer.tiles.get(key)].map((tile) => channels(numberOf(tile as Uint8Array)));
      expect(right, key).not.toEqual(before);
      right!.forEach((channel, index) => expect(Math.abs(channel - rough![index]!), key).toBeLessThanOrEqual(3));
    }
  });

  it('shows a stroke that is only moved without its brush going along it, and paints it once it is put down', async () => {
    const { paint, sketch, painted } = mount(64, true);
    const layer = changed(blank, await paint(blank, [stroke('base', 'PbTl', [0, 5], 0, 6), stroke('a', 'PbTl', [0, 1], 0, 1), stroke('over', 'PbTl', [0, 5], 0, 2)]));
    const moved = layer.shapes.map((shape) => (shape.id === 'a' ? structuredClone({ ...shape, matrix: [1, 0, 0, 1, 2 * TILE_SIZE, 0] as const }) as unknown as VectorShape : shape));
    painted.length = 0;
    const shown = changed(layer, await sketch(layer, moved));
    expect(painted).toEqual([]);
    const exact = changed(layer, await paint(layer, moved));
    expect(new Set(painted)).toEqual(new Set(['1']));
    for (const key of ['0,0', '2,0', '3,0']) {
      const [rough, right] = [shown, exact].map(({ tiles }) => channels(numberOf(tiles.get(key) as Uint8Array)));
      right!.forEach((channel, index) => expect(Math.abs(channel - rough![index]!), key).toBeLessThanOrEqual(3));
    }
  });

  it('has a dragged stroke that blurs read what lies beside it, under others too', async () => {
    const { paint, sketch, painted } = mount(64, true);
    const layer = changed(blank, await paint(blank, [
      stroke('base', 'PbTl', [0, 1], 0, 6), stroke('beside', 'PbTl', [3, 4], 0, 8), stroke('blur', 'BlTl', [2, 2], 0, 1), stroke('over', 'PbTl', [2, 2], 0, 2)
    ]));
    await sketch(layer, layer.shapes.map((shape) => (shape.id === 'blur' ? stroke('blur', 'BlTl', [2, 2], 0, 10) : shape)));
    painted.length = 0;
    const next = layer.shapes.map((shape) => (shape.id === 'blur' ? stroke('blur', 'BlTl', [2, 2], 0, 9) : shape));
    const looks = [await sketch(layer, next)];
    // What it reads is there from the step before.
    expect(new Set(painted)).toEqual(new Set(['9']));
    const [shown, exact] = [...looks, await paint(layer, next)].map(({ tiles }) => channels(numberOf(tiles.get('2,0') as Uint8Array)));
    exact!.forEach((channel, index) => expect(Math.abs(channel - shown![index]!)).toBeLessThanOrEqual(3));
  });

  it('paints only the stroke itself from the first step of a drag on, once it was at hand', async () => {
    const { paint, sketch, painted, atHand } = mount(64, true);
    let layer = changed(blank, await paint(blank, [
      stroke('base', 'PbTl', [0, 5], 0, 6), stroke('a', 'PbTl', [0, 1], 0, 1), stroke('blur', 'BlTl', [0, 5], 0, 2), stroke('top', 'PbTl', [0, 5], 0, 4)
    ]));
    const drag = (to: [number, number], seed: number) => layer.shapes.map((shape) => (shape.id === 'a' ? stroke('a', 'PbTl', to, 0, seed) : shape));
    // The two tiles it is on, and those around them, a few at a time.
    expect(await atHand(layer, 'a')).toBe(3);
    painted.length = 0;
    await sketch(layer, drag([0, 2], 10));
    expect(new Set(painted)).toEqual(new Set(['10']));

    // Kept, it is ready for the next drag without painting anything.
    layer = changed(layer, await paint(layer, drag([0, 1], 11)));
    painted.length = 0;
    await atHand(layer, 'a');
    expect(painted).toEqual([]);
    painted.length = 0;
    await sketch(layer, drag([0, 1], 12));
    expect(new Set(painted)).toEqual(new Set(['12']));
    // The topmost one has only what lies under it to know.
    await atHand(layer, 'top');
    painted.length = 0;
    await sketch(layer, layer.shapes.map((shape) => (shape.id === 'top' ? stroke('top', 'PbTl', [0, 5], 0, 13) : shape)));
    expect(new Set(painted)).toEqual(new Set(['13']));
    expect(await atHand(layer)).toBe(0);
  });

  it('leaves what smears over a dragged stroke as it is until the stroke is put down', async () => {
    const { paint, sketch, painted, atHand } = mount(64, true);
    const layer = changed(blank, await paint(blank, [stroke('a', 'PbTl', [0, 0], 0, 1), stroke('smudge', 'SmTl', [0, 3], 0, 2), stroke('blur', 'BlTl', [0, 4], 0, 3)]));
    await atHand(layer, 'a');
    painted.length = 0;
    const next = [stroke('a', 'PbTl', [0, 1], 0, 9), ...layer.shapes.slice(1)];
    const shown = await sketch(layer, next);
    expect([...shown.tiles.keys()].sort()).toEqual(['0,0', '1,0']);
    // Four marks of the smudge, each of which lets 135 of 255 through, leave a twelfth of a change to see.
    for (const key of ['0,0', '1,0']) {
      const [now, before] = [shown, layer].map(({ tiles }) => channels(numberOf(tiles.get(key) as Uint8Array)));
      now!.forEach((channel, index) => expect(Math.abs(channel - before![index]!), key).toBeLessThanOrEqual(255 / 12));
    }

    // Nothing over it is painted for the next step.
    painted.length = 0;
    await sketch(layer, [stroke('a', 'PbTl', [0, 1], 0, 10), ...layer.shapes.slice(1)]);
    expect(new Set(painted)).toEqual(new Set(['10']));
    expect(numbers(changed(layer, await paint(layer, next)))).toEqual(numbers(changed(blank, await mount(64, true).paint(blank, next))));
  });

  it.each([[64, false], [0, false], [64, true]])('is as if painted from the start after any changes, keeping up to %s tiles on the GPU, and after rough looks: %s', async (limit, colors) => {
    let state = 7 + limit;
    const random = (below: number) => {
      state = (state * 48271) % 2147483647;
      return state % below;
    };
    const any = (id: string) => {
      const from = random(6);
      return stroke(id, (['PbTl', 'ErTl', 'SmTl', 'BlTl'] as const)[random(4)]!, [from, from + random(4)], random(3), 1 + random(1000));
    };
    for (let round = 0; round < (colors ? 4 : 12); round++) {
      const { paint, sketch } = mount(limit, colors);
      let layer = blank;
      for (let step = 0; step < 25; step++) {
        const shapes = [...layer.shapes];
        const at = random(shapes.length + 1);
        const kind = random(5);
        if (kind === 0 && shapes[at]) {
          shapes.splice(at, 1);
        } else if (kind === 1 && shapes[at]) {
          shapes.splice(random(shapes.length), 0, ...shapes.splice(at, 1));
        } else if (kind < 4 && shapes[at]) {
          shapes[at] = any(shapes[at].id);
          // Shown first, as a drag is, and changed in the drawing after.
          await (colors ? sketch : paint)(layer, shapes);
          shapes[at] = any(shapes[at].id);
        } else {
          shapes.splice(random(3) ? shapes.length : at, 0, any(`${round}-${step}`));
        }

        layer = changed(layer, await paint(layer, shapes));
        const anew = changed(blank, await mount(64, colors).paint(blank, shapes));
        expect(numbers(layer), `round ${round}, step ${step}`).toEqual(numbers(anew));
      }
    }
  });

  it('has only the brush of a dragged stroke go along it in a drawing that was just opened', async () => {
    const before = mount(64, true);
    const all = [stroke('a', 'PbTl', [0, 1], 0, 1), stroke('mix', 'SmTl', [0, 3], 0, 2), ...Array.from({ length: 6 }, (_, index) => stroke(`${index}`, 'PbTl', [0, 4], 0, 10 + index))];
    const layer = changed(blank, await before.paint(blank, all));
    const { sketch, atHand, painted } = mount(64, true);
    const drag = (seed: number) => layer.shapes.map((shape) => (shape.id === 'a' ? stroke('a', 'PbTl', [1, 2], 0, seed) : shape));
    // To find where strokes reach, they are followed without painting.
    painted.length = 0;
    const shown = await sketch(layer, drag(5));
    const once = painted.length;
    expect([...shown.tiles.keys()].sort()).toEqual(['0,0', '1,0', '2,0']);
    expect(shown.tiles.get('1,0')).not.toEqual(layer.tiles.get('1,0'));
    await atHand(layer, 'a');
    painted.length = 0;
    await sketch(layer, drag(6));
    expect(new Set(painted)).toEqual(new Set(['6']));
    expect(once).toBeGreaterThan(painted.length);
  });

  it('shows a change at once, and paints it in full step by step, also where another change came in between', async () => {
    const { change, refined, painted } = mount(64, true);
    const [low, smudge, high] = [stroke('low', 'PbTl', [0, 1], 0, 1), stroke('smudge', 'SmTl', [0, 3], 0, 2), stroke('high', 'PbTl', [1, 4], 0, 3)];
    let layer = blank;
    for (const next of [low, smudge, high]) {
      layer = await change(layer, [...layer.shapes, next]);
    }

    // Nothing else has to be painted for strokes on top.
    expect([...layer.tiles.values()].some(isRough)).toBe(false);
    painted.length = 0;
    layer = await change(layer, layer.shapes.map((shape) => (shape.id === 'low' ? stroke('low', 'PbTl', [0, 1], 0, 9) : shape)));
    expect(painted).not.toContain('3');
    expect([...layer.tiles.values()].some(isRough)).toBe(true);
    const first = await refined(layer, 1);
    expect(first.rough).toEqual(['layer']);
    layer = await change(first.layer, [...layer.shapes, stroke('last', 'PbTl', [0, 5], 0, 4)]);
    expect([...layer.tiles.values()].some(isRough)).toBe(true);
    const { layer: exact, taken, rough } = await refined(layer);
    expect(taken).toBeGreaterThan(1);
    expect(rough).toEqual([]);
    expect([...exact.tiles.values()].some(isRough)).toBe(false);
    expect(numbers(exact)).toEqual(numbers(changed(blank, await mount(64, true).paint(blank, exact.shapes))));
  });

  it('paints in full first what is around the pointer, without waiting for the strokes elsewhere', async () => {
    const { refined, near } = mount(64, true);
    // Two strokes over each other on each of the eight tiles that the view shows, all rough.
    const shapes = Array.from({ length: 16 }, (_, index) => stroke(`${index}`, 'PbTl', [(index >> 2) - 2, (index >> 2) - 2], ((index >> 1) & 1) - 1, index + 1));
    const { tiles } = changed(blank, await mount(64, true).paint(blank, shapes));
    const rough = { shapes, tiles: new Map([...tiles].map(([key, tile]) => [key, asRough((tile as Uint8Array).slice())])) };
    const exact = (layer: typeof rough) => [...layer.tiles].filter(([, tile]) => !isRough(tile)).map(([key]) => key).sort();
    await refined(rough, 0);
    near({ x: 250, y: 10 });
    const { layer: some, taken } = await refined(rough, 9);
    expect(taken).toBe(9);
    expect(exact(some as typeof rough)).toEqual(['0,-1', '0,0', '1,-1', '1,0']);
    const { layer: all } = await refined(some as typeof rough);
    expect(exact(all as typeof rough)).toHaveLength(8);
  });

  it.each([1, 2, 3])('ends up as if painted from the start after any changes that did not wait for each other: %s', async (start) => {
    let state = 1000 + start;
    const random = (below: number) => {
      state = (state * 48271) % 2147483647;
      return state % below;
    };
    const any = (id: string) => {
      const from = random(6);
      return stroke(id, (['PbTl', 'ErTl', 'SmTl', 'BlTl'] as const)[random(4)]!, [from, from + random(4)], random(3), 1 + random(1000));
    };
    let layer = blank;
    let engine = mount(random(2) ? 64 : 0, true);
    for (let round = 0; round < 40; round++) {
      if (!random(8)) {
        // The drawing is opened again, with nothing known of its strokes.
        engine = mount(random(2) ? 64 : 0, true);
      }

      const { change, refined, sketch } = engine;
      const shapes = [...layer.shapes];
      const at = random(shapes.length + 1);
      const kind = random(6);
      if (kind === 0 && shapes[at]) {
        shapes.splice(at, 1);
      } else if (kind === 1 && shapes[at]) {
        shapes.splice(random(shapes.length), 0, ...shapes.splice(at, 1));
      } else if (kind === 2 && shapes[at]) {
        // By whole tiles, as this renderer has one color for each.
        const [a, b, c, d, x, y] = shapes[at].matrix;
        shapes[at] = { ...shapes[at], matrix: [a, b, c, d, x + (random(3) - 1) * TILE_SIZE, y + (random(3) - 1) * TILE_SIZE] };
        await sketch(layer, shapes);
      } else if (kind === 3 && shapes[at]) {
        shapes[at] = any(shapes[at].id);
        await sketch(layer, shapes);
      } else {
        shapes.push(any(`${start}-${round}`));
      }

      layer = await change(layer, shapes);
      ({ layer } = await refined(layer, random(6)));
    }

    ({ layer } = await engine.refined(layer));
    expect([...layer.tiles.values()].some(isRough)).toBe(false);
    expect(numbers(layer)).toEqual(numbers(changed(blank, await mount(64, true).paint(blank, layer.shapes))));
  });
});

function numberOf(bytes: Uint8Array | undefined) {
  return bytes ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(0) : 0;
}

function fourBytes(value: number) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
}

function mixed(values: readonly number[]) {
  // The last byte is the alpha, and a tile without any holds nothing.
  return (values.reduce((sum, value) => Math.imul(sum ^ Math.round(value * 16), 2654435761) >>> 0, 17) | 1) >>> 0;
}

/** A tile with `value` in every pixel. */
function tileOf(value: number) {
  const tile = new Uint8Array(TILE_SIZE * TILE_SIZE * 4);
  tile.set(fourBytes(value));
  for (let size = 4; size < tile.length; size *= 2) {
    tile.copyWithin(size, 0, size);
  }

  return tile;
}

/** The premultiplied color `under` once a mark of the stroke `seed` went over it, which takes `reads` along if it mixes. */
function blended(under: number, type: string, seed: number, reads: readonly number[]) {
  const own = type === 'ErTl' ? [0, 0, 0, 0] : [seed * 53 % 120, seed * 91 % 120, seed * 17 % 120, 120];
  return channels(under).reduce((value, channel, index) => {
    const next = type === 'PbTl' || type === 'ErTl' ? channel * (1 - 120 / 255) + own[index]!
      : reads.reduce((sum, read) => sum + channels(read)[index]!, channel) / (reads.length + 1);
    return value * 256 + Math.round(next);
  }, 0);
}

const channels = (value: number) => [24, 16, 8, 0].map((shift) => (value >>> shift) & 255);
