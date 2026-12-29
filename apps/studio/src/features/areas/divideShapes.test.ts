import { placedOutline, shapeArea, type VectorShape } from '@taperpaint/core/vectorShapes';
import { expect, it } from 'vitest';
import { divideHere } from './divideHere';
import { divideShapes } from './divideShapes';

const box = (id: string, x: number, y: number, size: number, paint: Partial<VectorShape> = { fill: '#ff0000' }): VectorShape => ({
  id, geometry: { kind: 'rect', width: size, height: size }, matrix: [1, 0, 0, 1, x, y], ...paint
});
const line = (id: string, ...points: [number, number][]): VectorShape => ({
  id, matrix: [1, 0, 0, 1, 0, 0], stroke: { color: '#000000', width: 6 },
  geometry: { kind: 'path', subpaths: [{ closed: false, nodes: points.map(([x, y]) => ({ x, y })) }] }
});
const holds = (shape: VectorShape | undefined, ...points: [number, number][]) => points.map(([x, y]) => !!shape && shapeArea(shape)({ x, y }));
const areas = (divided: Awaited<ReturnType<typeof divideShapes>>, ...points: [number, number][]) => new Set(points.map(([x, y]) => divided.at({ x, y })!));

it('fills an area under the lines around it, over what covers it, and paints that fill anew the next time', async () => {
  const lines = [line('a', [0, 20], [100, 20]), line('b', [0, 80], [100, 80]), line('c', [20, 0], [20, 100]), line('d', [80, 0], [80, 100])];
  const divided = await divideShapes(lines, 0, divideHere);
  const filled = divided.fill(areas(divided, [50, 50]), '#00ff00', [0, 1, 2, 3]);
  expect(filled).toMatchObject({ place: 0, added: { fill: '#00ff00', geometry: { subpaths: [{ closed: true, nodes: { length: 4 } }] } } });
  const { added } = filled as { added: VectorShape };
  expect(added.stroke).toBeUndefined();

  const next = [added, ...lines];
  const again = await divideShapes(next, 0, divideHere);
  expect(again.fill(areas(again, [50, 50]), '#0000ff', [0, 1, 2, 3, 4])).toEqual({ painted: { ...added, fill: '#0000ff' } });
  // Over a sheet that covers all, under the lines.
  const sheet = await divideShapes([box('sheet', -10, -10, 200), ...lines], 0, divideHere);
  expect(sheet.fill(areas(sheet, [50, 50]), '#00ff00', [0, 1, 2, 3, 4])).toMatchObject({ place: 1 });
  // On a layer without the lines, on top of what is there.
  expect(sheet.fill(areas(sheet, [50, 50]), '#00ff00', [])).toMatchObject({ place: 0 });
  // One divided since is filled in part, over the whole.
  const divides = await divideShapes([...next, line('e', [50, 0], [50, 100])], 0, divideHere);
  expect(divides.fill(areas(divides, [40, 50]), '#0000ff', [0, 1, 2, 3, 4, 5])).toMatchObject({ place: 1 });
});

it('joins the areas swept over into one shape and leaves the rest of the shapes', async () => {
  const [low, high] = [box('low', 0, 0, 60), box('high', 40, 40, 60, { fill: '#0000ff', opacity: 0.5 })];
  const divided = await divideShapes([low, high, box('far', 300, 0, 10)], 0, divideHere);
  const taken = divided.take(areas(divided, [50, 50], [90, 90]), true, {})!;
  expect(taken.ids).toEqual(['low', 'high']);
  // All of the upper one is in the new shape, and the lower one lost its corner.
  expect(taken.shapes.map(({ id }) => id)).toEqual(['low', taken.joined!.id]);
  expect(taken.joined).toMatchObject({ fill: '#0000ff', opacity: 0.5, geometry: { subpaths: [{ nodes: { length: 4 } }] } });
  expect(holds(taken.shapes[0], [20, 20], [50, 50])).toEqual([true, false]);

  const cut = divided.take(areas(divided, [50, 50]), false, {})!;
  expect([cut.shapes.map(({ id }) => id), cut.joined]).toEqual([['low', 'high'], undefined]);
  expect([holds(cut.shapes[0], [50, 50]), holds(cut.shapes[1], [50, 50], [90, 90])]).toEqual([[false], [false, true]]);
  expect(divided.take(new Set(), true, {})).toBeUndefined();
});

it('takes a hollow shape by what it goes around and an open line only as a divider', async () => {
  const divided = await divideShapes([box('ring', 0, 0, 100, { stroke: { color: '#000000', width: 4 } }), line('through', [50, -10], [50, 110])], 0, divideHere);
  const taken = divided.take(areas(divided, [25, 50]), false, {})!;
  expect(taken.ids).toEqual(['ring']);
  expect(holds(taken.shapes[0], [25, 50], [75, 50])).toEqual([false, true]);
  // Nothing covers what lies between lines alone; joined it takes the paint it is given.
  const hash = await divideShapes([line('a', [0, 20], [100, 20]), line('b', [0, 80], [100, 80]), line('c', [20, 0], [20, 100]), line('d', [80, 0], [80, 100])], 0, divideHere);
  expect(hash.take(areas(hash, [50, 50]), false, {})).toBeUndefined();
  expect(hash.take(areas(hash, [50, 50]), true, { fill: '#123456' })).toMatchObject({ ids: [], shapes: [{ fill: '#123456' }] });
});

it('keeps curves as they are where shapes are round and turned', async () => {
  const turn = (angle: number, x: number, y: number): VectorShape['matrix'] => [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), x, y];
  const one: VectorShape = { id: 'one', geometry: { kind: 'ellipse', width: 200, height: 120 }, matrix: turn(0.4, 100, 50), fill: '#ff0000' };
  const other: VectorShape = { id: 'other', geometry: { kind: 'rect', width: 160, height: 90, radius: 30 }, matrix: turn(-0.7, 80, 150), fill: '#00ff00' };
  const divided = await divideShapes([one, other], 0, divideHere);
  const samples = Array.from({ length: 400 }, (_, index) => ({ x: (index % 20) * 15 + 3.3, y: Math.floor(index / 20) * 15 + 4.7 }));
  const [inOne, inOther] = [shapeArea(one), shapeArea(other)];
  const shared = samples.filter((point) => inOne(point) && inOther(point));
  const { joined } = divided.take(new Set([divided.at(shared[0]!)!]), true, {})!;
  expect(shared.length).toBeGreaterThan(5);
  expect(samples.filter(shapeArea(joined!))).toEqual(shared);
  expect(placedOutline(joined!)[0]!.curves.length).toBeLessThan(10);
});
