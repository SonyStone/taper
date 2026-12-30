import { describe, expect, it } from 'vitest';
import type { Point } from './camera';
import { geometryBox, outline, placeShape, shapeAt, shapeBounds, transformShape, vectorShapeSchema, type TextGeometry, type VectorShape } from './vectorShapes';
import { flippedText, lineRuler, textCourse } from './vectorTextLine';

const k = (4 / 3) * (Math.SQRT2 - 1) * 100;
/** A circle of radius 100 around (0, 0), from its left over its top. */
const circle = {
  closed: true,
  nodes: [
    { x: -100, y: 0, in: { x: -100, y: k }, out: { x: -100, y: -k } }, { x: 0, y: -100, in: { x: -k, y: -100 }, out: { x: k, y: -100 } },
    { x: 100, y: 0, in: { x: 100, y: -k }, out: { x: 100, y: k } }, { x: 0, y: 100, in: { x: k, y: 100 }, out: { x: -k, y: 100 } }
  ]
};
const straight = { closed: false, nodes: [{ x: 10, y: 50 }, { x: 210, y: 50 }] };

describe('text on a line', () => {
  it('stands on it, the first baseline on the line and what is over that on its left', () => {
    const { place } = textCourse(text({ line: { ...straight, at: 0.5 } }));
    near(place({ x: 0, y: 16 }), { x: 110, y: 50 });
    near(place({ x: 30, y: 6 }), { x: 140, y: 40 });
    // The top of a circle, a quarter of the way round.
    const top = textCourse(text({ line: { ...circle, at: 0.25 } }));
    near(top.place({ x: 0, y: 6 }), { x: 0, y: -110 });
    near(top.place({ x: (Math.PI * 100) / 2, y: 16 }), { x: 100, y: 0 });
    near(top.place({ x: (-Math.PI * 100) / 2, y: 26 }), { x: -90, y: 0 });
  });

  it('is held by its start, middle or end as it is aligned, and stands off the line by its lift', () => {
    for (const [align, x] of [['left', 0], ['center', 20], ['right', 40]] as const) {
      near(textCourse(text({ align, line: { ...straight, at: 0.5, lift: 7 } })).place({ x, y: 16 }), { x: 110, y: 43 });
    }
  });

  it('goes on straight beyond the ends of an open line, and round a closed one', () => {
    const open = textCourse(text({ line: { closed: false, nodes: [{ x: 0, y: 0 }, { x: 0, y: 10 }], at: 0 } }));
    near(open.place({ x: 25, y: 16 }), { x: 0, y: 25 });
    near(open.place({ x: -5, y: 6 }), { x: 10, y: -5 });
    const round = textCourse(text({ line: { ...circle, at: 0.25 } }));
    near(round.place({ x: Math.PI * 200, y: 16 }), { x: 0, y: -100 });
  });

  it('finds the way back from anywhere, and beside the text rather than a turn away', () => {
    for (const line of [{ ...straight, at: 1 }, { ...circle, at: 0.99 }, { ...circle, at: 0.01, flipped: true }, { ...circle, at: 0.5, lift: -4 }]) {
      const { place, straighten } = textCourse(text({ line }));
      for (const point of [{ x: 0, y: 0 }, { x: 13, y: 16 }, { x: 40, y: 24 }, { x: 55, y: 10 }, { x: -9, y: 20 }]) {
        near(straighten(place(point)), point);
      }
    }
  });

  it('keeps the form of letters, which turn about their middles, and bends what has none', () => {
    const line = { ...circle, at: 0.25 };
    // Two letters like a bar 1 em wide on the baseline, and the same without a middle.
    const [letter] = outline(text({ line, letters: [[0, 0, 0.8, 0.5]] }));
    const [bent] = outline(text({ line, letters: [[0, 0, 0.8]] }));
    const corners = ({ start, curves }: NonNullable<typeof letter>) => [start, ...curves.map(([, , end]) => end)];
    const [a, b, c] = corners(letter!) as [Point, Point, Point];
    expect(distance(a, b)).toBeCloseTo(20);
    expect(distance(b, c)).toBeCloseTo(4);
    // Its middle is on the circle, its ends a little outside; those of the bent one are both on it.
    expect(Math.hypot(a.x, a.y)).toBeGreaterThan(100.3);
    for (const corner of corners(bent!).slice(0, 2)) {
      expect(Math.hypot(corner.x, corner.y)).toBeCloseTo(100, 1);
    }
  });

  it('turns over to the other side above the same part of the line, and back', () => {
    for (const align of ['left', 'center', 'right'] as const) {
      const before = text({ align, line: { ...circle, at: 0.25 } });
      const after = flippedText(before);
      near(textCourse(after).place({ x: 20, y: 16 }), textCourse(before).place({ x: 20, y: 16 }));
      near(textCourse(after).place({ x: 0, y: 16 }), textCourse(before).place({ x: 40, y: 16 }));
      expect(distance(textCourse(after).place({ x: 20, y: 0 }), { x: 0, y: 0 })).toBeLessThan(100);
      expect(flippedText(after).line).toMatchObject({ at: expect.closeTo(0.25) as number, nodes: circle.nodes });
      expect(flippedText(after).line).not.toHaveProperty('flipped');
    }
  });

  it('grows with its line, keeping its place on it, and has a box around both', () => {
    const own = shape(text({ line: { ...circle, at: 0.25, lift: 3 }, letters: [[0, 0, 0.8, 0.5]] }));
    const twice = placeShape(own, [2, 0, 0, 2, 5, 7]);
    expect(twice.matrix).toEqual([1, 0, 0, 1, 5, 7]);
    expect(twice.geometry).toMatchObject({ size: 40, line: { lift: 6, at: 0.25, nodes: [{ x: -200, y: 0 }, {}, {}, {}] } });
    const [small, large, grown] = [shapeBounds(own), shapeBounds(twice), shapeBounds(transformShape(own, [2, 0, 0, 2, 5, 7]))];
    for (const box of [large, grown]) {
      expect(box.left).toBeCloseTo(small.left * 2 + 5);
      expect(box.bottom).toBeCloseTo(small.bottom * 2 + 7);
    }

    expect(geometryBox(own.geometry)).toMatchObject({ left: expect.closeTo(-100, 1) as number, bottom: expect.closeTo(100, 1) as number });
    expect(geometryBox(own.geometry).top).toBeLessThan(-103);
  });

  it('is found where its letters are and not inside of its line', () => {
    const shapes = [shape(text({ line: { ...circle, at: 0.25 } }))];
    expect(shapeAt(shapes, { x: 15, y: -108 }, 1)).toBeDefined();
    expect(shapeAt(shapes, { x: 0, y: 0 }, 1)).toBeUndefined();
    expect(shapeAt(shapes, { x: -100, y: 0 }, 1)).toBeUndefined();
  });

  it('is no line without a length, and must say where its baseline is', () => {
    const dot = text({ line: { closed: true, nodes: [{ x: 3, y: 4 }, { x: 3, y: 4 }], at: 0 } });
    near(textCourse(dot).place({ x: 5, y: 16 }), { x: 8, y: 4 });
    near(textCourse(dot).straighten({ x: 8, y: 4 }), { x: 5, y: 16 });
    expect(vectorShapeSchema.safeParse(shape(dot)).success).toBe(true);
    const { typeset: _, ...without } = dot;
    expect(vectorShapeSchema.safeParse(shape(without)).success).toBe(false);
  });
});

it('measures round corners as part of a line', () => {
  const corner = { radius: 10, kind: 'round' as const };
  const nodes = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }].map((node) => ({ ...node, corner }));
  const { whole, at } = lineRuler({ closed: true, nodes });
  expect(whole).toBeCloseTo(320 + 20 * Math.PI, 1);
  for (let step = 0; step < 50; step++) {
    const { point: { x, y }, along } = at((whole * step) / 50);
    expect(Math.hypot(along.x, along.y)).toBeCloseTo(1);
    // Over the edge or on one of the rounds.
    const off = Math.hypot(Math.max(Math.abs(x - 50) - 40, 0), Math.max(Math.abs(y - 50) - 40, 0));
    expect(off).toBeCloseTo(10, 1);
  }
});

/** 40 by 24 pixels of text with letters of 20, its baseline 16 down, with one letter a bar one em wide. */
function text(patch: Partial<TextGeometry>): TextGeometry {
  return {
    kind: 'text', text: 'ab', font: 'sans', size: 20, lineHeight: 1.2, align: 'left', width: 40, height: 24,
    outlines: [[[0, 0, 0.5, 0, 1, 0, 1, -0.1, 1, -0.2, 0.5, -0.2, 0, -0.2, 0, -0.1, 0, 0]]], letters: [],
    typeset: { baseline: 0.8, rise: 0.7, faces: [{ end: 2, postScript: 'Test' }] }, ...patch
  };
}

function shape(geometry: TextGeometry): VectorShape {
  return { id: 'text', geometry, matrix: [1, 0, 0, 1, 0, 0], fill: '#000000' };
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** A circle of curves is off by 0.03% and its ruler by less than that. */
function near(actual: Point, expected: Point) {
  expect(distance(actual, expected), JSON.stringify([actual, expected])).toBeLessThan(0.1);
}
