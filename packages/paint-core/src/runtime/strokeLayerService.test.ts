import { describe, expect, it } from 'vitest';
import { dabTiles, defaultBrush, TILE_SIZE, type Dab } from '../brush';
import type { BrushEngine } from '../composition/contracts';
import type { BrushStroke } from '../lineStrokes';
import type { TileData } from '../tilePixels';
import type { VectorShape } from '../vectorShapes';
import { createStrokeLayerState, paintStrokes } from './strokeLayerService';

const { color: _color, size: _size, ...settings } = defaultBrush();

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
 * mark makes another number of it and of the stroke, and one that smears or blurs of all the tiles it reads too.
 */
function mount(limit = 64) {
  const residents = new Map<string, number>();
  let layer: { id: string; tiles: ReadonlyMap<string, TileData> } | undefined;
  let clip: ReadonlySet<string> | undefined;
  let touched = new Set<string>();
  const painted: string[] = [];
  const valueOf = (key: string) => residents.get(key) ?? numberOf(layer!.tiles.get(key) as Uint8Array | undefined);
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
          residents.set(key, mixed([valueOf(key), dab.flow, dab.x, dab.y, ...reads]));
          touched.add(key);
        }
      }
    },
    preview() {},
    cancel() {},
    async finish() {
      return [...touched].map((key) => {
        const after = bytesOf(residents.get(key)!);
        residents.delete(key);
        return { layerId: layer!.id, key, before: undefined, after };
      });
    },
    keepStroke: async () => [...touched],
    keepLimit: () => limit,
    readKept: async (_id: string, keys: readonly string[]) => new Map(keys.map((key) => [key, bytesOf(residents.get(key)!)])),
    releaseLayer: () => residents.clear()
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
          return { ...dab, abr: new Set(reads) as unknown as NonNullable<Dab['abr']> };
        });
        painted.push(...(dabs.length ? [`${seed}`] : []));
        await renderer.paint(dabs);
      },
      preview() {},
      finish: () => renderer.finish(),
      cancel: () => renderer.cancel()
    };
  };
  const runtime = {
    document: { revision: 1, brushImages: new Map() }, frame: { renderer, lost: false }, modules: { engines: { abr: engine }, selectEngine: () => 'abr' },
    resources: { has: () => false }, save: {}, strokeLayers: createStrokeLayerState()
  } as unknown as Parameters<typeof paintStrokes>[0];
  return {
    painted,
    paint: (before: Parameters<typeof paintStrokes>[1], next: readonly VectorShape[]) => paintStrokes(runtime, before, next)
  };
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
  it('paints what goes over a stroke that changed, only where that reaches, and nothing under it twice', async () => {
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
    // Marks are found once and painted once; what is under it, and far from it, is not.
    expect(new Set(painted)).toEqual(new Set(['21', '3', '5']));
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

  it.each([64, 0])('is as if painted from the start after any changes, keeping up to %s tiles on the GPU', async (limit) => {
    let state = 7 + limit;
    const random = (below: number) => {
      state = (state * 48271) % 2147483647;
      return state % below;
    };
    const any = (id: string) => {
      const from = random(6);
      return stroke(id, (['PbTl', 'ErTl', 'SmTl', 'BlTl'] as const)[random(4)]!, [from, from + random(4)], random(3), 1 + random(1000));
    };
    for (let round = 0; round < 12; round++) {
      const { paint } = mount(limit);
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
          await paint(layer, shapes);
          shapes[at] = any(shapes[at].id);
        } else {
          shapes.splice(random(3) ? shapes.length : at, 0, any(`${round}-${step}`));
        }

        layer = changed(layer, await paint(layer, shapes));
        const anew = changed(blank, await mount().paint(blank, shapes));
        expect(numbers(layer), `round ${round}, step ${step}`).toEqual(numbers(anew));
      }
    }
  });
});

function numberOf(bytes: Uint8Array | undefined) {
  return bytes ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(0) : 0;
}

function bytesOf(value: number) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
}

function mixed(values: readonly number[]) {
  return values.reduce((sum, value) => Math.imul(sum ^ Math.round(value * 16), 2654435761) >>> 0, 17);
}
