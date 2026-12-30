import type { Point } from '@taperpaint/core/camera';
import { curvePoint } from '@taperpaint/core/bezier';
import { outlineBounds, placedOutline, type TextGeometry, type VectorShape } from '@taperpaint/core/vectorShapes';
import { expect, it } from 'vitest';
import { moveWarp, moveWarpHandle, warpDocumentPoint } from '../transform';
import { createBender, type Bender } from './bendShapes';

const rect: VectorShape = { id: 'rect', geometry: { kind: 'rect', width: 200, height: 100, radius: 10 }, matrix: [1, 0, 0, 1, 100, 100], fill: '#ff0000', stroke: { color: '#000000', width: 5 } };
const circle: VectorShape = { id: 'circle', geometry: { kind: 'ellipse', width: 80, height: 80 }, matrix: [1, 0, 0, 1, 320, 60], fill: '#00ff00' };
const text: VectorShape & { geometry: TextGeometry } = {
  id: 'text', matrix: [1, 0, 0, 1, 100, 220], fill: '#0000ff',
  geometry: {
    kind: 'text', text: 'AA', font: 'sans', size: 40, lineHeight: 1.2, align: 'left', width: 80, height: 48,
    outlines: [[[0, 0, 0.25, -0.35, 0.5, -0.7, 0.75, -0.35, 1, 0, 0.5, 0, 0, 0]]], letters: [[0, 0, 0.9], [0, 1, 0.9]],
    typeset: { baseline: 0.9, rise: 0.7, faces: [{ end: 2, postScript: 'Test' }] }
  }
};
/** The upright box around `shapes`. */
function boxAround(shapes: readonly VectorShape[]): VectorShape {
  const boxes = shapes.map((shape) => (shape.geometry.kind === 'text' && !shape.geometry.line ? { left: 100, top: 220, right: 180, bottom: 268 } : outlineBounds(shape)));
  const [left, top] = [Math.min(...boxes.map(({ left }) => left)), Math.min(...boxes.map(({ top }) => top))];
  const [right, bottom] = [Math.max(...boxes.map(({ right }) => right)), Math.max(...boxes.map(({ bottom }) => bottom))];
  return { id: 'box', geometry: { kind: 'rect', width: right - left, height: bottom - top }, matrix: [1, 0, 0, 1, left, top] };
}

const bender = async (...shapes: VectorShape[]) => (await createBender(shapes, boxAround(shapes)))!;
/** The grid with its lower middle points pulled down: a belly. */
const bellied = ({ warp }: Bender) => [13, 14].reduce((grid, index) => moveWarpHandle(grid, index, { x: 0, y: 80 }), warp);

it('leaves shapes alone until the grid changes, and moves them with it', async () => {
  const own = await bender(rect, circle);
  expect(own.bend(own.warp, 0.1)).toEqual([{ id: 'rect', shapes: [rect] }, { id: 'circle', shapes: [circle] }]);
  const [moved] = own.bend(moveWarp(own.warp, { x: 30, y: -7 }), 0.1);
  const { left, top, right, bottom } = outlineBounds(moved!.shapes[0]!);
  expect([left, top, right, bottom].map((value) => Math.round(value * 100) / 100)).toEqual([130, 93, 330, 193]);
  expect(moved!.shapes[0]).toMatchObject({ id: 'rect', fill: '#ff0000', stroke: { color: '#000000', width: 5 }, geometry: { kind: 'path', subpaths: [{ closed: true }] } });
});

it('bends all of them by one grid, close to what it does to every point of their outlines, and with few points', async () => {
  const own = await bender({ ...rect, geometry: { kind: 'rect', width: 200, height: 100 } }, circle);
  const warp = bellied(own);
  const box = { left: 100, top: 60, right: 400, bottom: 200 };
  own.bend(warp, 0.1).forEach(({ shapes: [bent] }, index) => {
    const expected = dense([rect, circle][index]!, index === 0).map((point) => warpDocumentPoint(box, warp, point));
    const actual = dense(bent!);
    for (const point of expected) {
      expect(Math.min(...actual.map((other) => Math.hypot(other.x - point.x, other.y - point.y)))).toBeLessThan(0.6);
    }

    expect(bent!.geometry.kind === 'path' && bent!.geometry.subpaths[0]!.nodes.length).toBeLessThan(20);
  });
  // The corners of the rectangle stay corners.
  const bent = own.bend(warp, 0.1)[0]!.shapes[0]!;
  expect(bent.geometry.kind === 'path' && bent.geometry.subpaths[0]!.nodes.filter(({ smooth }) => !smooth)).toHaveLength(4);
});

it('makes a path of every letter, but bends the line of text that stands on one and leaves it text', async () => {
  const own = await bender(text);
  const { shapes } = own.bend(bellied(own), 0.1)[0]!;
  expect(shapes.map(({ geometry, fill }) => [geometry.kind, fill])).toEqual([['path', '#0000ff'], ['path', '#0000ff']]);

  const standing: VectorShape = { ...text, geometry: { ...text.geometry, line: { closed: false, nodes: [{ x: 0, y: 40 }, { x: 80, y: 40 }], at: 0 } } };
  const on = await bender(standing);
  const bent = on.bend(bellied(on), 0.1)[0]!.shapes[0]!;
  expect(bent.geometry).toMatchObject({ kind: 'text', text: 'AA', line: { at: 0, closed: false } });
  expect(outlineBounds(bent).bottom).toBeGreaterThan(outlineBounds(standing).bottom + 5);
});

it('bends along a turned box, takes gradients along, and gives a straight line room', async () => {
  const [cos, sin] = [Math.cos(0.5), Math.sin(0.5)];
  const turned: VectorShape = {
    ...rect, matrix: [cos, sin, -sin, cos, 100, 100],
    fill: { kind: 'linear', matrix: [200, 0, 0, 200, 100, 100], stops: [{ at: 0, color: '#ff0000' }, { at: 1, color: '#0000ff' }] }
  };
  const own = (await createBender([turned], turned))!;
  expect(own.warp[3]).toEqual({ x: expect.closeTo(100 + 200 * cos) as number, y: expect.closeTo(100 + 200 * sin) as number });
  const moved = own.bend(moveWarp(own.warp, { x: 11, y: 5 }), 0.1)[0]!.shapes[0]!;
  const paint = moved.fill as Extract<VectorShape['fill'], object>;
  expect(paint.matrix.map((value) => Math.round(value * 100) / 100 + 0)).toEqual([200, 0, 0, 200, 111, 105]);

  const line: VectorShape = { id: 'line', geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 80, y: 0 }] }] }, matrix: [1, 0, 0, 1, 0, 0], stroke: { color: '#000000', width: 1 } };
  const flat = await bender(line);
  const arc = flat.bend([4, 5, 6, 7, 8, 9, 10, 11].reduce((grid, index) => moveWarpHandle(grid, index, { x: 0, y: -40 }), flat.warp), 0.1)[0]!.shapes[0]!;
  expect(outlineBounds(arc).top).toBeLessThan(-10);
  expect(await createBender([], { ...rect, geometry: { kind: 'rect', width: 0, height: 0 } })).toBeUndefined();
});

/** Points along the outline of `shape` close to each other. */
function dense(shape: VectorShape, square = false): Point[] {
  const geometry = square ? { kind: 'rect' as const, width: 200, height: 100 } : shape.geometry;
  return placedOutline({ ...shape, geometry }).flatMap(({ start, curves }) => {
    let from = start;
    return curves.flatMap(([out, into, to]) => {
      const curve = [from, out, into, to] as const;
      from = to;
      return Array.from({ length: 200 }, (_, step) => curvePoint(curve, step / 200));
    });
  });
}
