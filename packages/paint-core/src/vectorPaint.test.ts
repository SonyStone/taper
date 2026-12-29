import { expect, it } from 'vitest';
import { gradientColor, gradientEnds, gradientMatrix, movedPaint, paintSchema, placedGradient, samePaint, type Gradient } from './vectorPaint';
import { moveShapeBy, placeShape, transformShape, type VectorShape } from './vectorShapes';

const gradient: Gradient = { kind: 'linear', matrix: [100, 0, 0, 100, 10, 20], stops: [{ at: 0, color: '#ff0000' }, { at: 1, color: '#0000ff', alpha: 0.5 }] };
const shape: VectorShape = {
  id: 's', geometry: { kind: 'rect', width: 100, height: 50 }, matrix: [1, 0, 0, 1, 10, 20], fill: gradient, stroke: { color: gradient, width: 4 }
};
const endsOf = ({ fill }: VectorShape) => {
  const { start, end, side } = gradientEnds(fill as Gradient);
  return [start, end, side].map(({ x, y }) => [Math.round(x), Math.round(y)]);
};

it('mixes the colors beside a place, goes on beyond the ends, and has two colors meet where they are in one place', () => {
  expect(gradientColor(gradient.stops, 0.5)).toEqual({ color: '#800080', alpha: 0.75 });
  expect([gradientColor(gradient.stops, -1).color, gradientColor(gradient.stops, 2).color]).toEqual(['#ff0000', '#0000ff']);
  const met = [{ at: 0, color: '#000000' }, { at: 0.5, color: '#404040' }, { at: 0.5, color: '#ffffff' }, { at: 1, color: '#ffffff' }];
  expect([gradientColor(met, 0.499).color, gradientColor(met, 0.5).color]).toEqual(['#404040', '#ffffff']);
});

it('goes along with a shape that is moved, turned or stretched, on its fill and on its line', () => {
  expect(endsOf(shape)).toEqual([[10, 20], [110, 20], [10, 120]]);
  expect(endsOf(moveShapeBy(shape, 5, 7))).toEqual([[15, 27], [115, 27], [15, 127]]);
  // Twice as wide from its left side on: the box takes the scale into its size, and the gradient is stretched with it.
  const wide = placeShape(shape, [2, 0, 0, 1, 10, 20]);
  expect([wide.geometry, endsOf(wide)]).toEqual([{ kind: 'rect', width: 200, height: 50 }, [[10, 20], [210, 20], [10, 120]]]);
  const turned = transformShape(shape, [0, 1, -1, 0, 0, 0]);
  expect(endsOf(turned)).toEqual([[-20, 10], [-20, 110], [-120, 10]]);
  expect(turned.stroke!.color).toEqual(turned.fill);
  expect(movedPaint('#123456', [2, 0, 0, 2, 0, 0])).toBe('#123456');
});

it('is put between two points as a whole, and anew where it had no length', () => {
  const slanted = { ...gradient, matrix: [100, 0, 50, 20, 0, 0] } satisfies Gradient;
  expect(gradientEnds(placedGradient(slanted, { x: 0, y: 0 }, { x: 0, y: 200 }))).toEqual({
    start: { x: 0, y: 0 }, end: { x: 0, y: 200 }, side: { x: expect.closeTo(-40), y: expect.closeTo(100) }
  });
  const flat = { ...gradient, matrix: [0, 0, 0, 0, 5, 5] } satisfies Gradient;
  expect(placedGradient(flat, { x: 1, y: 2 }, { x: 4, y: 6 }).matrix).toEqual(gradientMatrix({ x: 1, y: 2 }, { x: 4, y: 6 }));
});

it('is the same as another by what it shows', () => {
  expect(samePaint(gradient, { ...gradient, stops: [{ at: 0, color: '#ff0000', alpha: 1 }, gradient.stops[1]!] })).toBe(true);
  expect(samePaint(gradient, { ...gradient, matrix: [100, 0, 0, 100, 10, 21] })).toBe(false);
  expect([samePaint(gradient, '#ff0000'), samePaint('#ff0000', '#ff0000'), samePaint(undefined, undefined)]).toEqual([false, true, true]);
});

it('takes no colors out of order and no focus outside of its circle', () => {
  expect(paintSchema.safeParse(gradient).success).toBe(true);
  expect(paintSchema.safeParse({ ...gradient, stops: [...gradient.stops].reverse() }).success).toBe(false);
  expect(paintSchema.safeParse({ ...gradient, kind: 'radial', focus: { x: 1, y: 0 } }).success).toBe(false);
});
