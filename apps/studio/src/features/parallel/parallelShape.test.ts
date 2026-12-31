import { outlineBounds, placedOutline, shapeBounds, type VectorShape } from '@taperpaint/core/vectorShapes';
import { loadGeometry } from '@taperpaint/geometry';
import { expect, it } from 'vitest';
import { distanceAt, edgesOf, parallelPaint, parallelPath, type ParallelLook } from './parallelShape';

const box = (x: number, y: number, size: number, look: Partial<VectorShape> = { fill: '#000000' }): VectorShape =>
  ({ id: `${x}`, geometry: { kind: 'rect', width: size, height: size }, matrix: [1, 0, 0, 1, x, y], ...look });
const line = (nodes: { x: number; y: number }[], look: Partial<VectorShape> = { stroke: { color: '#112233', width: 4 } }): VectorShape =>
  ({ id: 'line', geometry: { kind: 'path', subpaths: [{ closed: false, nodes }] }, matrix: [1, 0, 0, 1, 0, 0], ...look });

async function beside(shapes: VectorShape[], look: Partial<ParallelLook>) {
  const geometry = await loadGeometry();
  return parallelPath(geometry, edgesOf(geometry, shapes), { distance: 10, pointed: true, around: false, ...look });
}

/** The box around a path, in whole pixels. */
const extent = (path: Awaited<ReturnType<typeof beside>>) => Object.values(outlineBounds(path!)).map(Math.round);

it('goes around all shapes together, or inside of them, where they lie on the drawing', async () => {
  expect(extent(await beside([box(100, 50, 40)], {}))).toEqual([90, 40, 150, 100]);
  expect(extent(await beside([box(100, 50, 40)], { distance: -10 }))).toEqual([110, 60, 130, 80]);
  expect(await beside([box(100, 50, 40)], { distance: -20 })).toBeUndefined();
  const pair = await beside([box(0, 0, 40), box(50, 0, 40)], {});
  expect(placedOutline(pair!)).toHaveLength(1);
  // A hole gets narrower as the shape around it grows.
  const ring: VectorShape = { ...line([]), geometry: { kind: 'path', subpaths: [square(0, 60), { ...square(20, 20), nodes: square(20, 20).nodes.reverse() }] }, fill: '#000000' };
  expect(placedOutline((await beside([ring], { distance: 5 }))!)).toHaveLength(2);
  expect(placedOutline((await beside([ring], { distance: 12 }))!)).toHaveLength(1);
});

it('runs along one side of an open line, or all around it', async () => {
  const angle = line([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }]);
  const [left] = placedOutline((await beside([angle], {}))!);
  expect(left).toMatchObject({ closed: false, start: { x: 0, y: -10 } });
  expect(extent(await beside([angle], {}))).toEqual([0, -10, 110, 100]);
  expect(extent(await beside([angle], { distance: -10 }))).toEqual([0, 10, 90, 100]);
  for (const distance of [10, -10]) {
    const around = await beside([angle], { distance, around: true });
    expect(placedOutline(around!)).toMatchObject([{ closed: true }]);
    expect(extent(around)).toEqual([-10, -10, 110, 110]);
  }

  // One that is filled is an area, whose last side leads back.
  expect(placedOutline((await beside([{ ...angle, fill: '#000000' }], {}))!)).toMatchObject([{ closed: true }]);
});

it('comes through the point it is led to', async () => {
  const geometry = await loadGeometry();
  const area = edgesOf(geometry, [box(100, 50, 40)]);
  expect([[170, 70], [135, 70], [100, 60]].map(([x, y]) => distanceAt(area, { x: x!, y: y! }, false))).toEqual([30, -5, 0].map((distance) => expect.closeTo(distance)));
  const open = edgesOf(geometry, [line([{ x: 0, y: 0 }, { x: 100, y: 0 }])]);
  expect(distanceAt(open, { x: 50, y: -20 }, false)).toBeCloseTo(20);
  expect(distanceAt(open, { x: 50, y: 20 }, false)).toBeCloseTo(-20);
  expect(distanceAt(open, { x: 50, y: 20 }, true)).toBeCloseTo(20);
  expect(distanceAt({ areas: [], lines: [] }, { x: 0, y: 0 }, false)).toBe(0);
});

it('is painted so that it shows', () => {
  const paint = { colors: ['#ffffff', '#000000'], width: 6, follows: false };
  expect(parallelPaint([box(0, 0, 10)], false, paint)).toEqual({ stroke: { color: '#000000', width: 6 } });
  expect(parallelPaint([box(0, 0, 10)], true, paint)).toEqual({ stroke: { color: '#ffffff', width: 6 } });
  expect(parallelPaint([box(0, 0, 10, { fill: '#FFFFFF' })], true, paint)).toEqual({ stroke: { color: '#000000', width: 6 } });
  const lined = { stroke: { color: '#ff0000', width: 3, join: 'miter' as const }, opacity: 0.5 };
  expect(parallelPaint([box(0, 0, 10, { ...lined, fill: '#000000' }), box(5, 5, 10)], true, paint)).toEqual(lined);
  // A brush does not repeat what the pen did on another line.
  const brush = { settings: {} as never, images: [], seed: 7, trace: { of: 'line', input: '' } };
  expect(parallelPaint([line([], { stroke: { color: '#ff0000', width: 3, brush } })], false, paint).stroke?.brush).toEqual({ settings: {}, images: [], seed: 7 });
});

it('has a drawing along the line on the side where that has it, also of a mirrored one', async () => {
  const geometry = await loadGeometry();
  const look = { distance: 30, pointed: false, around: false };
  // A bar on the upper side of the line.
  const bar = [0, -0.5, 0, -0.5, 1, -0.5, 1, -0.5, 1, -0.5, 1, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, -0.5, 0, -0.5];
  const drawn = line([{ x: 0, y: 0 }, { x: 100, y: 0 }], { stroke: { color: '#000000', width: 20, art: { length: 1, parts: [{ color: '#ff0000', contours: [bar] }] } } });
  const sideOf = (shape: VectorShape) => {
    const { top, bottom } = shapeBounds(shape);
    return Math.sign((top + bottom) / 2 - placedOutline(shape)[0]!.start.y);
  };
  const beside = (shape: VectorShape, follows: boolean) => ({
    ...parallelPath(geometry, edgesOf(geometry, [shape]), look)!, id: 'beside', ...parallelPaint([shape], false, { colors: ['#000000'], width: 1, follows })
  });
  for (const matrix of [[1, 0, 0, 1, 0, 50], [-1, 0, 0, 1, 100, 50], [1, 0, 0, -1, 0, 50]] satisfies VectorShape['matrix'][]) {
    const shape = { ...drawn, matrix };
    expect(sideOf(beside(shape, true))).toBe(sideOf(shape));
  }

  // The outline of an area goes the same way however that is mirrored.
  const areas = [box(0, 0, 40), { ...box(0, 0, 40), matrix: [-1, 0, 0, 1, 40, 0] as VectorShape['matrix'] }].map((shape) => ({ ...shape, stroke: drawn.stroke! }));
  const [plain, mirrored] = areas.map((shape) => shapeBounds(beside(shape, false)));
  expect(mirrored).toEqual(plain);
});

function square(at: number, size: number) {
  return { closed: true, nodes: [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => ({ x: at + x! * size, y: at + y! * size })) };
}
