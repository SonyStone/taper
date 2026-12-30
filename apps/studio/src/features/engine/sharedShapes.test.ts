import type { PaintOutputEnvelope } from '@taperpaint/core/protocol';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { expect, it } from 'vitest';
import { createShapeReceiver, createShapeSender } from './sharedShapes';

const shape = (id: string): VectorShape => ({ id, geometry: { kind: 'rect', width: 1, height: 1 }, matrix: [1, 0, 0, 1, 0, 0] });

function connect() {
  const send = createShapeSender();
  const receive = createShapeReceiver();
  /** What the page has once the engine told it `layers`, and how many shapes went over the wire for that. */
  return (layers: Record<string, readonly VectorShape[] | undefined>) => {
    const nodes = Object.entries(layers).map(([id, shapes]) => ({ id, kind: 'raster', name: id, ...(shapes && { shapes }) }));
    const event = { version: 1, generation: 1, seq: 1, channel: 'stream', payload: { type: 'state', document: { revision: 1, layers: nodes, nodes } } } as unknown as PaintOutputEnvelope;
    const wire = structuredClone(send(event));
    const { payload } = receive(wire) as { payload: { document: { nodes: { id: string; shapes?: readonly VectorShape[] }[]; layers: { shapes?: readonly VectorShape[] }[] } } };
    expect(payload).toEqual(event.payload);
    return { shapes: Object.fromEntries(payload.document.nodes.map(({ id, shapes }) => [id, shapes])), posted: JSON.stringify(wire).split('"geometry"').length - 1 };
  };
}

it('posts a shape once for as long as it stays the same, and has the page keep it as one object', () => {
  const state = connect();
  const [a, b, c] = [shape('a'), shape('b'), shape('c')];
  const all = [a, b];
  const first = state({ lines: all, pixels: undefined });
  expect(first.posted).toBe(2);
  const again = state({ lines: all, pixels: undefined });
  expect(again.posted).toBe(0);
  expect(again.shapes.lines).toBe(first.shapes.lines);
  const more = state({ lines: [a, c, b], pixels: undefined });
  expect(more.posted).toBe(1);
  expect(more.shapes.lines![0]).toBe(first.shapes.lines![0]);
  // A copy of the layer has the same shapes, and one that moved to another layer is still known.
  expect(state({ lines: [a], copy: [a, c, b] }).posted).toBe(0);
});

it('posts a shape again that was gone in between, as after an undo', () => {
  const state = connect();
  const [a, b] = [shape('a'), shape('b')];
  state({ lines: [a, b] });
  expect(state({ lines: [a] }).posted).toBe(0);
  expect(state({ lines: [a, b] }).posted).toBe(1);
  expect(state({ pixels: undefined }).posted).toBe(0);
  expect(state({ lines: [a, b] }).posted).toBe(2);
});

it('keeps the page the same as the engine however shapes go between layers', () => {
  const state = connect();
  let seed = 7;
  const next = (below: number) => (seed = (seed * 16807) % 2147483647) % below;
  const all = Array.from({ length: 12 }, (_, index) => shape(`s${index}`));
  let layers: Record<string, readonly VectorShape[] | undefined> = {};
  let before = new Set<VectorShape>();
  for (let step = 0; step < 300; step++) {
    const id = `layer-${next(4)}`;
    const { [id]: _changed, ...others } = layers;
    layers = next(5) ? { ...layers, [id]: all.filter(() => !next(3)) } : others;
    const has = new Set(Object.values(layers).flatMap((shapes) => shapes ?? []));
    expect(state(layers).posted).toBe([...has].filter((one) => !before.has(one)).length);
    before = has;
  }
});

it('does not go through the shapes of layers that stayed as they were', () => {
  const send = createShapeSender();
  let reads = 0;
  const large = new Proxy(Array.from({ length: 50 }, (_, index) => shape(`s${index}`)), {
    get(target, key, own) {
      reads += Number(typeof key === 'string' && /^\d+$/.test(key));
      return Reflect.get(target, key, own);
    }
  });
  const states = [[], [shape('a')], [shape('a'), shape('b')]].map((lines) => {
    const nodes = [{ id: 'large', shapes: large }, { id: 'lines', shapes: lines }];
    return { payload: { type: 'state', document: { layers: nodes, nodes } } } as unknown as PaintOutputEnvelope;
  });
  send(states[0]!);
  expect(reads).toBe(50);
  states.slice(1).forEach(send);
  expect(reads).toBe(50);
});
