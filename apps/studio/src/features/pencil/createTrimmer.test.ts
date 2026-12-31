import { defaultBrush } from '@taperpaint/core/brush';
import type { Point } from '@taperpaint/core/camera';
import type { LineBrush } from '@taperpaint/core/vectorBrush';
import { placedOutline, type VectorShape } from '@taperpaint/core/vectorShapes';
import { expect, it } from 'vitest';
import { createTrimmer } from './createTrimmer';

const stroke = { color: '#000000', width: 2 };
const line = (id: string, ...points: [number, number][]): VectorShape => ({
  id, stroke, matrix: [1, 0, 0, 1, 0, 0],
  geometry: { kind: 'path', subpaths: [{ closed: false, nodes: points.map(([x, y]) => ({ x, y })) }] }
});
const circle: VectorShape = { id: 'circle', stroke, geometry: { kind: 'ellipse', width: 100, height: 100 }, matrix: [1, 0, 0, 1, 0, 0] };

/** What is left after sweeps, each a list of points: the ends of every line, rounded, and whether it is closed. */
async function trimmed(shapes: VectorShape[], ...sweeps: [number, number][][]) {
  let left = shapes;
  for (const sweep of sweeps) {
    const trimmer = await createTrimmer(left);
    sweep.forEach(([x, y]) => trimmer.sweep({ x, y }));
    const result = trimmer.trim();
    left = result ? [...left.filter(({ id }) => !result.ids.includes(id)), ...result.shapes] : left;
  }

  return left;
}

const round = ({ x, y }: Point) => [Math.round(x), Math.round(y)];
const course = (shape: VectorShape) => placedOutline(shape).map(({ start, curves, closed }) => ({
  closed, points: [start, ...curves.map(([, , end]) => end)].map(round)
}));

it('cuts a tail off at the crossing, and joins the two lines that then end there', async () => {
  const cross = [line('a', [0, 50], [120, 50]), line('b', [100, 0], [100, 80])];
  const once = await trimmed(cross, [[110, 40], [110, 60]]);
  expect(once.map(({ id }) => id)).toEqual(['b', 'a']);
  expect(course(once[1]!)).toEqual([{ closed: false, points: [[0, 50], [100, 50]] }]);
  const [corner, ...others] = await trimmed(cross, [[110, 40], [110, 60]], [[90, 70], [110, 70]]);
  expect(others).toEqual([]);
  const { points } = course(corner!)[0]!;
  expect(points.length).toBe(3);
  expect(points[1]).toEqual([100, 50]);
  // Both at once are the same.
  const [atOnce] = await trimmed(cross, [[110, 40], [110, 60], [110, 70], [90, 70]]);
  expect(course(atOnce!)[0]!.points).toHaveLength(3);
});

it('makes a closed shape of a frame drawn with four lines, and leaves lines that look different apart', async () => {
  const frame = [line('n', [-10, 0], [110, 0]), line('e', [100, -10], [100, 110]), line('s', [110, 100], [-10, 100]), line('w', [0, 110], [0, -10])];
  const tails: [number, number][][] = [
    [[-5, -5], [-5, 5]], [[-5, -5], [5, -5]], [[105, -5], [105, 5]], [[95, -5], [105, -5]],
    [[105, 95], [105, 105]], [[95, 105], [105, 105]], [[-5, 95], [-5, 105]], [[-5, 105], [5, 105]]
  ];
  const [closed, ...others] = await trimmed(frame, ...tails);
  expect(others).toEqual([]);
  expect(course(closed!)).toMatchObject([{ closed: true, points: { length: 5 } }]);

  const red = { ...frame[1]!, stroke: { ...stroke, color: '#ff0000' } };
  expect(await trimmed([frame[0]!, red], tails[2]!, tails[3]!)).toHaveLength(2);
});

it('closes a line whose end lies on itself, a little short of it, as its tail is cut', async () => {
  const [closed, ...others] = await trimmed([line('p', [0, 120], [0, 0], [100, 0], [100, 100], [0.001, 100])], [[-5, 110], [5, 110]]);
  expect(others).toEqual([]);
  expect(course(closed!)).toMatchObject([{ closed: true, points: { length: 5 } }]);
});

it('opens a closed line between its crossings, takes a middle piece out, and a line without crossings away', async () => {
  const chord = line('chord', [-20, 50], [120, 50]);
  const [, arc] = await trimmed([circle, chord], [[50, -10], [50, 10]]);
  expect(course(arc!)[0]!.points[0]).toEqual([100, 50]);
  expect(course(arc!)[0]!.points.at(-1)).toEqual([0, 50]);
  expect(course(arc!)[0]!.closed).toBe(false);

  const pieces = await trimmed([circle, chord], [[50, 40], [50, 60]]);
  expect(pieces).toHaveLength(3);
  expect(new Set(pieces.map(({ id }) => id)).size).toBe(3);
  expect(await trimmed([line('alone', [0, 0], [10, 0])], [[5, -5], [5, 5]])).toEqual([]);
  expect(await trimmed([line('missed', [0, 0], [10, 0])], [[15, -5], [15, 5]])).toHaveLength(1);
});

it('leaves the lines as wide as they were, also where two become one', async () => {
  const tapered: VectorShape = { ...line('a'), geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 50 }, { x: 200, y: 50 }], widths: [{ at: 0, left: 0, right: 0 }, { at: 1, left: 2, right: 1 }] }] } };
  const [one] = await trimmed([tapered, line('b', [100, 0], [100, 80])], [[150, 40], [150, 60]]);
  const widths = (shape: VectorShape) => (shape.geometry.kind === 'path' ? shape.geometry.subpaths[0]!.widths : undefined);
  const cut = (await trimmed([tapered, line('b', [100, 0], [100, 80])], [[150, 40], [150, 60]])).find(({ id }) => id === 'a')!;
  expect(one).toBeDefined();
  expect(widths(cut)).toEqual([{ at: 0, left: 0, right: 0 }, { at: 1, left: expect.closeTo(1, 1), right: expect.closeTo(0.5, 1) }]);
  const [both] = await trimmed([tapered, line('b', [100, 0], [100, 80])], [[150, 40], [150, 60]], [[90, 70], [110, 70]]);
  // The other line was even; at the corner the two go into each other.
  expect(widths(both!)!.map(({ at }) => at)).toEqual([0, 1, 2]);
  expect([widths(both!)![0]!.left, widths(both!)![2]!.left].sort()).toEqual([0, 1]);
});

it('cuts a loop out of a line that crosses itself', async () => {
  const loop: VectorShape = { ...line('loop'), geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0, out: { x: 200, y: 100 } }, { x: 100, y: 0, in: { x: -100, y: 100 } }] }] } };
  const [left, ...others] = await trimmed([loop], [[50, 60], [50, 80]]);
  expect(others).toEqual([]);
  // The two ends of what is left meet where the line crossed itself.
  expect(course(left!)[0]!.points).toHaveLength(3);
});

it('picks the nearest piece to a tap, and leaves out what has no line', async () => {
  const filled: VectorShape = { id: 'filled', fill: '#ff0000', geometry: { kind: 'rect', width: 50, height: 50 }, matrix: [1, 0, 0, 1, 0, 0] };
  const trimmer = await createTrimmer([filled, line('a', [0, 50], [120, 50]), line('b', [100, 0], [100, 80])]);
  trimmer.touch({ x: 25, y: 0 }, 5);
  expect(trimmer.trim()).toBeUndefined();
  trimmer.touch({ x: 112, y: 53 }, 5);
  expect(trimmer.picked()).toHaveLength(1);
  expect(trimmer.trim()).toMatchObject({ ids: ['a'], shapes: [{ id: 'a' }] });
});

it('takes a line whole where its curves only follow each other, whatever pulls them', async () => {
  // Some points have no handle on one side, and one curve comes in along the way the next one leaves.
  const drop: VectorShape = { ...line('drop'), geometry: { kind: 'path', subpaths: [{ closed: true, nodes: [
    { x: 0, y: 0, out: { x: 60, y: 0 } }, { x: 100, y: 40 }, { x: 60, y: 90, in: { x: 90, y: 90 }, out: { x: 20, y: 90 } }, { x: 0, y: 60, in: { x: 0, y: 60 } }
  ] }] } };
  expect(await trimmed([drop], [[95, 60], [105, 60], [80, 60]])).toEqual([]);
});

it('cuts a line whose last point misses the first by what rounding leaves, and leaves out one without a length', async () => {
  // The sides of a turned square, added up, end a little off.
  const [cos, sin] = [Math.cos(Math.PI / 180) * 30, Math.sin(Math.PI / 180) * 30];
  const nodes = [[0, 0], [cos, sin], [-sin, cos], [-cos, -sin], [sin, -cos]].reduce<Point[]>((points, [dx, dy]) => {
    const { x, y } = points.at(-1) ?? { x: 20, y: 30 };
    return [...points, { x: x + dx!, y: y + dy! }];
  }, []);
  expect(nodes[4]).not.toEqual(nodes[0]);
  const square: VectorShape = { ...line('square'), geometry: { kind: 'path', subpaths: [{ closed: true, nodes }] } };
  const left = await trimmed([square, line('across', [35, 0], [35, 100]), line('dot', [40, 40], [40, 40])], [[45, 45], [55, 45]]);
  expect(left.map(({ id }) => id).sort()).toEqual(['across', 'dot', 'square']);
  expect(course(left.find(({ id }) => id === 'square')!)).toMatchObject([{ closed: false }]);
});

it('joins only lines that look the same', async () => {
  const joined = async (look: Partial<VectorShape>) => {
    const cross = [line('a', [0, 50], [120, 50]), { ...line('b', [100, 0], [100, 80]), ...look }];
    return (await trimmed(cross, [[110, 40], [110, 60]], [[90, 70], [110, 70]])).length === 1;
  };
  expect(await Promise.all([{}, { soft: 3 }, { opacity: 0.5 }, { stroke: { ...stroke, dash: { pattern: [2, 1] } } }].map(joined))).toEqual([true, false, false, false]);
});

it('joins strokes of a brush only with those of the same one', async () => {
  const settings = { ...lineSettings, tool: 'brush' as const };
  const joined = async (look: Partial<LineBrush>) => {
    const painted = (brush: LineBrush): Partial<VectorShape> => ({ stroke: { ...stroke, brush } });
    const cross = [
      { ...line('a', [0, 50], [120, 50]), ...painted({ settings, images: [], seed: 1 }) }, { ...line('b', [100, 0], [100, 80]), ...painted({ settings, images: [], seed: 2, ...look }) }
    ];
    return (await trimmed(cross, [[110, 40], [110, 60]], [[90, 70], [110, 70]])).length === 1;
  };
  // What drew a stroke is not how it looks, but an eraser would paint.
  expect(await Promise.all([{}, { duration: 300 }, { settings: { ...settings, tool: 'eraser' as const } }, { keepsAlpha: true as const }].map(joined))).toEqual([true, true, false, false]);
});

const { color: _color, size: _size, ...lineSettings } = defaultBrush();
