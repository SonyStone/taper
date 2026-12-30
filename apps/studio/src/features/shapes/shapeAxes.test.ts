import { placedOutline, type ShapeMatrix, type VectorShape } from '@taperpaint/core/vectorShapes';
import { expect, it } from 'vitest';
import { commonAxes, fittingAxes, withAxes } from './shapeAxes';
import { boxAround, boxPoint, dragShape, turnOf } from './shapeDrag';

const degree = Math.PI / 180;
const turned = (angle: number, [x, y] = [0, 0]): ShapeMatrix => [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), x, y];
const rect = (matrix: ShapeMatrix): VectorShape => ({ id: crypto.randomUUID(), geometry: { kind: 'rect', width: 40, height: 20 }, matrix, fill: '#ff0000' });
/** A rectangle 200 by 40 drawn at an angle, whose placement knows nothing of that, with a line wider on its left. */
function tilted(angle: number): VectorShape {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const nodes = [[0, 0], [200, 0], [200, 40], [0, 40]].map(([x, y]) => ({ x: x! * cos - y! * sin, y: x! * sin + y! * cos }));
  return {
    id: 'tilted', matrix: [1, 0, 0, 1, 300, 100], stroke: { color: '#000000', width: 6 },
    geometry: { kind: 'path', subpaths: [{ closed: true, nodes, widths: [{ at: 1, left: 2, right: 0.5 }] }] }
  };
}

it('takes the angle that more than half of the shapes have, whichever quarter they stand in', () => {
  const at = (angle: number) => rect(turned(angle * degree));
  expect(commonAxes([at(30), at(30), at(45)]) / degree).toBeCloseTo(30);
  expect(commonAxes([at(30), at(45)])).toBe(0);
  expect(commonAxes([at(120), at(120), at(30)]) / degree).toBeCloseTo(120);
  expect(commonAxes([at(120), at(30)]) / degree).toBeCloseTo(30);
  // A mirrored shape stands along the same axes, a skewed one along none.
  expect(commonAxes([rect([-Math.cos(0.3), -Math.sin(0.3), -Math.sin(0.3), Math.cos(0.3), 0, 0]), rect(turned(0.3))])).toBeCloseTo(0.3);
  expect(commonAxes([rect([1, 0.2, 0, 1, 0, 0])])).toBe(0);
  expect(commonAxes([])).toBe(0);
});

it('has the box of shapes that were turned together stay along them, and stretches them without a skew', () => {
  const before = [rect([1, 0, 0, 1, 0, 0]), rect([1, 0, 0, 1, 100, 60])];
  const around = boxAround(before);
  expect(around).toMatchObject({ matrix: [1, 0, 0, 1, 0, 0], geometry: { width: 140, height: 80 } });
  const start = boxPoint(around, { x: 0, y: -1 });
  const box = dragShape(around, 'turn', start, { x: 140, y: 0 });
  const after = before.map((shape) => ({ ...shape, matrix: multiplied(turnOf(around, box), shape.matrix) }));
  const again = boxAround(after);
  expect(again.geometry).toMatchObject({ width: expect.closeTo(140) as number, height: expect.closeTo(80) as number });
  again.matrix.forEach((value, index) => expect(value).toBeCloseTo(box.matrix[index]!));

  const corner = boxPoint(again, { x: 1, y: 0 });
  const wider = dragShape(again, { x: 1, y: 0 }, corner, { x: corner.x + again.matrix[0] * 140, y: corner.y + again.matrix[1] * 140 });
  const [a, b, c, d] = multiplied(turnOf(again, wider), after[1]!.matrix);
  expect([Math.hypot(a, b), Math.hypot(c, d), a * c + b * d]).toEqual([expect.closeTo(2), expect.closeTo(1), expect.closeTo(0)]);
});

it('finds the box that fits a shape drawn at an angle, and gives it that without changing it', () => {
  const shape = tilted(25 * degree);
  const angle = fittingAxes([shape]);
  expect(angle / degree).toBeCloseTo(25);
  const along = withAxes(shape, angle);
  expect(commonAxes([along])).toBeCloseTo(angle);
  expect(boxAround([along]).geometry).toMatchObject({ width: expect.closeTo(200) as number, height: expect.closeTo(40) as number });
  same(along, shape);
  expect(along.stroke).toEqual(shape.stroke);
  same(withAxes(along, 0), shape);
  // Out of a mirror its left is on the other side of it, and stays there.
  const mirrored: VectorShape = { ...shape, matrix: [-1, 0, 0, 1, 300, 100] };
  expect(withAxes(mirrored, angle).geometry).toMatchObject({ subpaths: [{ widths: [{ at: 1, left: 0.5, right: 2 }] }] });
  same(withAxes(mirrored, angle), mirrored);
});

it('leaves upright what no turned box fits better, such as a circle, and what has axes of its own', () => {
  const circle: VectorShape = { id: 'c', geometry: { kind: 'ellipse', width: 100, height: 100 }, matrix: [1, 0, 0, 1, 0, 0] };
  expect(fittingAxes([circle])).toBe(0);
  expect(fittingAxes([tilted(0)])).toBe(0);
  expect(fittingAxes([{ ...circle, geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 1, y: 1 }] }] } }])).toBe(0);
  expect(withAxes(circle, 1)).toBe(circle);
});

function same(one: VectorShape, other: VectorShape) {
  const points = (shape: VectorShape) => placedOutline(shape).flatMap(({ start, curves }) => [start, ...curves.flat()]).flatMap(({ x, y }) => [x, y]);
  expect(points(one)).toHaveLength(points(other).length);
  points(one).forEach((value, index) => expect(value).toBeCloseTo(points(other)[index]!, 6));
}

function multiplied([a, b, c, d, e, f]: ShapeMatrix, [g, h, i, j, k, l]: ShapeMatrix): ShapeMatrix {
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}
