import { gradientEnds, gradientMatrix, type Gradient } from '@taperpaint/core/vectorPaint';
import { geometryBox, type ShapeMatrix, type VectorShape } from '@taperpaint/core/vectorShapes';
import { describe, expect, it } from 'vitest';
import { boxPoint, dragShape, drawnShape, isLine, lineEnds } from './shapeDrag';

/** A rectangle 40 by 20 whose top left corner lies at (100, 50), turned by `angle` about it. */
function rect(angle = 0): VectorShape {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const matrix: ShapeMatrix = [cos, sin, -sin, cos, 100, 50];
  return { id: 'r', geometry: { kind: 'rect', width: 40, height: 20, radius: 4 }, matrix, fill: '#ff0000', stroke: { color: '#000000', width: 3 } };
}

const near = (point: { x: number; y: number }, x: number, y: number) => {
  expect(point.x).toBeCloseTo(x);
  expect(point.y).toBeCloseTo(y);
};

describe('drawnShape', () => {
  it('fills the box between the ends of the drag, whichever way it goes', () => {
    expect(drawnShape('rect', { x: 50, y: 60 }, { x: 10, y: 20 })).toEqual({
      geometry: { kind: 'rect', width: 40, height: 40 }, matrix: [1, 0, 0, 1, 10, 20]
    });
  });

  it('draws a square towards the pointer, and never less than a pixel', () => {
    expect(drawnShape('ellipse', { x: 50, y: 60 }, { x: 10, y: 65 }, true)).toEqual({
      geometry: { kind: 'ellipse', width: 40, height: 40 }, matrix: [1, 0, 0, 1, 10, 60]
    });
    expect(drawnShape('rect', { x: 50, y: 60 }, { x: 90, y: 60 }).geometry).toEqual({ kind: 'rect', width: 40, height: 1 });
  });

  it('puts an even line on one of the eight directions', () => {
    const line = { id: 'l', ...drawnShape('line', { x: 10, y: 10 }, { x: 50, y: 14 }, true) };
    expect(isLine(line)).toBe(true);
    near(lineEnds(line)[0], 10, 10);
    near(lineEnds(line)[1], 50, 10);
  });
});

describe('dragShape', () => {
  it('moves only the dragged corner of a turned box, and leaves its line and its round corners as they are', () => {
    const before = rect(Math.PI / 6);
    const corner = boxPoint(before, { x: 1, y: 1 });
    const after = dragShape(before, { x: 1, y: 1 }, corner, { x: corner.x + 7, y: corner.y + 11 });
    near(boxPoint(after, { x: 1, y: 1 }), corner.x + 7, corner.y + 11);
    near(boxPoint(after, { x: -1, y: -1 }), 100, 50);
    expect(after.stroke).toEqual(before.stroke);
    expect(after.geometry).toMatchObject({ kind: 'rect', radius: 4 });
  });

  it('has a stroke of a brush get as thick as it gets large, but not as it is turned', () => {
    const stroke = {
      id: 's', geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 10, y: 10 }, { x: 50, y: 30 }] }] }, matrix: [1, 0, 0, 1, 0, 0],
      stroke: { color: '#000000', width: 12, brush: { settings: {}, images: [], seed: 1 } }
    } as unknown as VectorShape;
    expect(dragShape(stroke, { x: 1, y: 1 }, { x: 50, y: 30 }, { x: 90, y: 50 }).stroke?.width).toBeCloseTo(24);
    expect(dragShape(stroke, 'turn', { x: 50, y: 30 }, { x: 50, y: 60 }).stroke?.width).toBe(12);
  });

  it('keeps the proportions of text, whose letters grow with the box', () => {
    const text: VectorShape = {
      id: 't', matrix: [1, 0, 0, 1, 0, 0], fill: '#000000',
      geometry: { kind: 'text', text: 'A', font: 'sans', size: 10, lineHeight: 1, align: 'left', width: 40, height: 10, outlines: [], letters: [] }
    };
    const after = dragShape(text, { x: 1, y: 1 }, { x: 40, y: 10 }, { x: 80, y: 20 });
    expect(after.geometry).toMatchObject({ size: 20, width: 80, height: 20 });
    expect(after.matrix).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it('moves a side along its own direction only', () => {
    const after = dragShape(rect(), { x: 1, y: 0 }, { x: 140, y: 60 }, { x: 160, y: 95 });
    expect(after.geometry).toMatchObject({ width: 60, height: 20 });
    near(boxPoint(after, { x: -1, y: -1 }), 100, 50);
  });

  it('keeps the proportions when even', () => {
    const dragged = (x: number, y: number) => dragShape(rect(), { x: 1, y: 1 }, { x: 140, y: 70 }, { x, y }, true).geometry;
    expect(dragged(180, 90)).toMatchObject({ width: 80, height: 40 });
    // Beside the diagonal the corner is where the pointer is nearest to it, on the way in as on the way out.
    expect(dragged(178, 94)).toMatchObject({ width: 80, height: 40 });
    expect(dragged(115, 70)).toMatchObject({ width: 20, height: 10 });
  });

  it('comes back from a corner dragged onto and past the opposite one', () => {
    const flat = dragShape(rect(), { x: 1, y: 1 }, { x: 140, y: 70 }, { x: 100, y: 50 });
    expect(geometryBox(flat.geometry).right).toBeGreaterThan(0);
    const past = dragShape(rect(), { x: 1, y: 1 }, { x: 140, y: 70 }, { x: 80, y: 40 });
    near(boxPoint(past, { x: 1, y: 1 }), 80, 40);
    near(boxPoint(past, { x: -1, y: -1 }), 100, 50);
    const again = dragShape(flat, { x: 1, y: 1 }, boxPoint(flat, { x: 1, y: 1 }), { x: 140, y: 70 });
    near(boxPoint(again, { x: 1, y: 1 }), 140, 70);
  });

  it('turns about the middle, by steps of the angle the shape comes to', () => {
    const before = rect(0.1);
    const middle = boxPoint(before, { x: 0, y: 0 });
    const from = { x: middle.x, y: middle.y - 50 };
    const turned = dragShape(before, 'turn', from, { x: middle.x + 50, y: middle.y });
    near(boxPoint(turned, { x: 0, y: 0 }), middle.x, middle.y);
    expect(Math.atan2(turned.matrix[1], turned.matrix[0])).toBeCloseTo(0.1 + Math.PI / 2);
    const upright = dragShape(before, 'turn', from, { x: middle.x + 1, y: middle.y - 50 }, true);
    expect(Math.atan2(upright.matrix[1], upright.matrix[0])).toBeCloseTo(0);
  });

  it('moves one end of a line and leaves the other', () => {
    const line = { id: 'l', ...drawnShape('line', { x: 10, y: 10 }, { x: 50, y: 40 }), stroke: { color: '#000000', width: 2 } };
    const after = dragShape(line, { end: 0 }, { x: 12, y: 10 }, { x: 22, y: 30 });
    near(lineEnds(after)[0], 20, 30);
    near(lineEnds(after)[1], 50, 40);
    expect(after.stroke).toEqual(line.stroke);

    // A gradient that ran all along the line does so still.
    const color: Gradient = { kind: 'linear', matrix: gradientMatrix(...lineEnds(line)), stops: [{ at: 0, color: '#ff0000' }, { at: 1, color: '#0000ff' }] };
    const shaded = dragShape({ ...line, stroke: { ...line.stroke, color } }, { end: 0 }, { x: 12, y: 10 }, { x: 22, y: 30 });
    const { start, end } = gradientEnds(shaded.stroke!.color as Gradient);
    near(start, 20, 30);
    near(end, 50, 40);
  });
});
