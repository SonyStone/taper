import { describe, expect, it } from 'vitest';
import type { LineArt } from './vectorArt';
import { shapeContours } from './vectorContours';
import { artAreas, shapeBounds, vectorShapeSchema, type VectorNode, type VectorShape } from './vectorShapes';

/** A box as a contour with straight sides. */
function box(left: number, top: number, right: number, bottom: number) {
  const corners = [[right, top], [right, bottom], [left, bottom], [left, top]];
  let from = [left, top];
  return [left, top, ...corners.flatMap((to) => { const side = [...from, ...to, ...to]; from = to; return side; })];
}

/** Two units long: a red upper half and a blue square in the lower one, at its start. */
const flag: LineArt = { length: 2, parts: [{ color: '#ff0000', contours: [box(0, -0.5, 2, 0)] }, { color: '#0000ff', contours: [box(0, 0, 0.5, 0.5)] }] };

function line(nodes: VectorNode[], art: LineArt, { closed = false, width = 10, widths }: { closed?: boolean; width?: number; widths?: { at: number; left: number; right: number }[] } = {}): VectorShape {
  return vectorShapeSchema.parse({
    id: 'a', matrix: [1, 0, 0, 1, 0, 0], geometry: { kind: 'path', subpaths: [{ closed, nodes, ...(widths && { widths }) }] }, stroke: { color: '#123456', width, art }
  });
}

const right = [{ x: 0, y: 0 }, { x: 100, y: 0 }];
const boxesOf = (shape: VectorShape, part: number) => shapeContours(shape, 0.01).fills[part]!.contours.map((points) => {
  const [xs, ys] = [points.map(({ x }) => x), points.map(({ y }) => y)];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map((value) => Math.round(value * 100) / 100);
});

describe('a drawing along a line', () => {
  it('goes from end to end once, as thick as the line, its upper side on the left', () => {
    const shape = line(right, flag);
    expect(artAreas(shape).map(({ fill }) => fill)).toEqual(['#ff0000', '#0000ff']);
    expect([boxesOf(shape, 0), boxesOf(shape, 1)]).toEqual([[[0, -5, 100, 0]], [[0, 0, 25, 5]]]);
    expect(boxesOf(line([{ x: 0, y: 0 }, { x: 0, y: 100 }], flag), 1)).toEqual([[-5, 0, 0, 25]]);
    expect(shapeContours(shape, 0.01).line).toBeUndefined();
  });

  it('repeats a whole number of times, with gaps between but not at the ends', () => {
    // Twenty pixels and ten after it: three of them need eighty, four a hundred and ten.
    const shape = line(right, { ...flag, repeats: { gap: 1 } });
    const pace = 100 / 110;
    expect(boxesOf(shape, 0)).toEqual([0, 30, 60, 90].map((start) => [start * pace, -5, (start + 20) * pace, 0].map((value) => Math.round(value * 100) / 100)));
    const square = [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 60 }, { x: 0, y: 60 }];
    expect(boxesOf(line(square, { ...flag, repeats: { gap: 1 } }, { closed: true }), 1)).toHaveLength(8);
  });

  it('bends with the line, and stays on its side of it', () => {
    const k = (4 / 3) * (Math.SQRT2 - 1) * 50;
    const quarter = [{ x: 50, y: 0, out: { x: 50, y: k } }, { x: 0, y: 50, in: { x: k, y: 50 } }];
    const shape = line(quarter, flag);
    const radii = shapeContours(shape, 0.01).fills[0]!.contours[0]!.map(({ x, y }) => Math.hypot(x, y));
    // The middle of the circle is on the right of a line that turns that way.
    expect(Math.min(...radii)).toBeCloseTo(50, 1);
    expect(Math.max(...radii)).toBeCloseTo(55, 1);
    // A few curves are enough for that.
    expect(artAreas(shape)[0]!.curves[0]!.curves.length).toBeLessThan(24);
  });

  it('gets as thick as the line is at each place, and takes its color if told to', () => {
    const shape = line(right, { ...flag, tinted: true }, { widths: [{ at: 0, left: 0, right: 1 }, { at: 1, left: 2, right: 1 }] });
    expect(artAreas(shape).map(({ fill }) => fill)).toEqual(['#123456', '#123456']);
    const upper = shapeContours(shape, 0.01).fills[0]!.contours[0]!;
    const topAt = (x: number) => Math.min(...upper.filter((point) => Math.abs(point.x - x) < 6).map(({ y }) => y));
    expect(topAt(3)).toBeGreaterThan(-2);
    expect(topAt(100)).toBeCloseTo(-10, 1);
  });

  it('is one with the fill under it where it has one color, so that both let through together', () => {
    const { fills, line: drawn } = shapeContours({ ...line(right, { ...flag, parts: flag.parts.slice(0, 1) }), fill: '#ffffff', opacity: 0.5 }, 0.01);
    expect([fills.map(({ color }) => color), drawn!.color, drawn!.contours.length]).toEqual([['#ffffff'], '#ff0000', 1]);
  });

  it('is within the bounds of its shape, also over a corner, and refuses a brush beside it', () => {
    const shape = line([{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 80 }], flag, { width: 40 });
    const { left, top, right: far, bottom } = shapeBounds(shape);
    for (const { x, y } of shapeContours(shape, 0.01).fills.flatMap(({ contours }) => contours.flat())) {
      expect(x >= left - 0.01 && x <= far + 0.01 && y >= top - 0.01 && y <= bottom + 0.01).toBe(true);
    }

    expect(vectorShapeSchema.safeParse({ ...shape, stroke: { ...shape.stroke, brush: { settings: {}, images: [], seed: 1 } } }).success).toBe(false);
  });
});
