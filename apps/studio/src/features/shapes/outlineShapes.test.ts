import type { Point } from '@taperpaint/core/camera';
import type { Gradient } from '@taperpaint/core/vectorPaint';
import { shapeAt, shapeBounds, type VectorShape } from '@taperpaint/core/vectorShapes';
import { expect, it } from 'vitest';
import { canOutline, outlined } from './outlineShapes';

/** A square letter and a round one, each an em high; the outlines go around on their own, their last side left out. */
const square = [[0, 0, 0.4, 0, 0.8, 0, 0.8, -0.5, 0.8, -1, 0.4, -1, 0, -1]];
const drop = [[0, -0.5, 0, 0, 0.4, 0, 0.8, 0, 0.8, -0.5, 0.8, -1, 0.4, -1, 0, -1, 0, -0.5]];
const text: VectorShape = {
  id: 'text', matrix: [0, 1, -1, 0, 100, 50], fill: '#111111',
  geometry: {
    kind: 'text', text: 'ab a', font: 'sans', size: 20, lineHeight: 1, align: 'left', width: 80, height: 20,
    outlines: [square, drop, []], letters: [[0, 0, 1], [1, 1, 1], [2, 2, 1], [0, 3, 1]], tints: [{ from: 1, to: 2, fill: '#ff0000' }]
  }
};

it('makes a path of each letter where it was, in its own color, and none of a space', async () => {
  const letters = await outlined(text, 'letters');
  expect(letters.map(({ fill, geometry }) => [fill, geometry.kind === 'path' && geometry.subpaths.map(({ closed, nodes }) => [closed, nodes.length])]))
    .toEqual([['#111111', [[true, 4]]], ['#ff0000', [[true, 4]]], ['#111111', [[true, 4]]]]);
  // Straight sides have no handles, and round ones go on without a bend.
  const [first, second] = letters.map(({ geometry }) => (geometry.kind === 'path' ? geometry.subpaths[0]!.nodes : []));
  expect([first!.some((node) => node.in || node.out), second!.every((node) => node.in && node.out && node.smooth)]).toEqual([false, true]);
  expect(differing([text], letters, 0.3)).toEqual([]);
  expect(new Set([text, ...letters].map(({ id }) => id)).size).toBe(4);
});

it('leaves a line and an opacity to each letter, and a gradient where it lies', async () => {
  const fill: Gradient = { kind: 'linear', matrix: [0, 80, -80, 0, 100, 50], stops: [{ at: 0, color: '#ff0000' }, { at: 1, color: '#0000ff' }] };
  const letters = await outlined({ ...text, fill, opacity: 0.5, stroke: { color: '#00ff00', width: 2 } }, 'letters');
  expect(letters).toMatchObject([
    { fill, opacity: 0.5, stroke: { width: 2 } }, { fill: '#ff0000', opacity: 0.5, stroke: { width: 2 } }, { fill, opacity: 0.5, stroke: { width: 2 } }
  ]);
  // Hollow letters have only the line, and without one there is nothing of them.
  const { fill: _, ...hollow } = text;
  expect((await outlined({ ...hollow, stroke: { color: '#00ff00', width: 2 } }, 'letters')).map(({ fill }) => fill)).toEqual([undefined, '#ff0000', undefined]);
  expect(await outlined(hollow, 'letters')).toHaveLength(1);
});

it('makes a filled path of a line that covers what the line did, over the shape without it', async () => {
  const bent: VectorShape = {
    id: 'bent', matrix: [1, 0, 0, 1, 20, 20], stroke: { color: '#123456', width: 14, join: 'miter', cap: 'butt' },
    geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 60 }, { x: 40, y: 0 }, { x: 90, y: 60, in: { x: 50, y: 90 } }] }] }
  };
  const [area, ...others] = await outlined(bent, 'line');
  expect([area!.fill, area!.stroke, others]).toEqual(['#123456', undefined, []]);
  // What tells whether a line is under a point takes round ends for all, so those are left out.
  expect(differing([bent], [area!], 1).filter(({ x, y }) => Math.hypot(x - 20, y - 80) > 9 && Math.hypot(x - 110, y - 80) > 9 && Math.hypot(x - 60, y - 20) > 16)).toEqual([]);

  const filled: VectorShape = { id: 'box', matrix: [1, 0, 0, 1, 30, 30], geometry: { kind: 'ellipse', width: 60, height: 40 }, fill: '#ffffff', stroke: { color: '#000000', width: 8 } };
  const parts = await outlined(filled, 'line');
  expect(parts).toMatchObject([{ id: 'box', fill: '#ffffff', geometry: { kind: 'ellipse' } }, { fill: '#000000', geometry: { subpaths: { length: 2 } } }]);
  expect(parts[0]).not.toHaveProperty('stroke');
  const [before, after] = [filled, parts[1]!].map(shapeBounds) as [ReturnType<typeof shapeBounds>, ReturnType<typeof shapeBounds>];
  (['left', 'top', 'right', 'bottom'] as const).forEach((side) => expect(after[side]).toBeCloseTo(before[side], 1));
});

it('makes a path with a part for each dash of a dashed line', async () => {
  const ring: VectorShape = {
    id: 'ring', matrix: [1, 0, 0, 1, 20, 20], geometry: { kind: 'ellipse', width: 80, height: 80 }, stroke: { color: '#123456', width: 8, cap: 'butt', dash: { pattern: [2, 2], fits: true } }
  };
  const [area] = await outlined(ring, 'line');
  const parts = area!.geometry.kind === 'path' ? area!.geometry.subpaths : [];
  expect(parts).toHaveLength(8);
  const inside = (angle: number) => !!shapeAt([area!], { x: 60 + 40 * Math.cos(angle), y: 60 + 40 * Math.sin(angle) }, 0);
  // A sixteenth of the round is a dash and the next one a gap.
  expect(Array.from({ length: 16 }, (_, index) => inside(((index + 0.5) * Math.PI) / 8))).toEqual(Array.from({ length: 16 }, (_, index) => index % 2 === 0));
});

it('cuts the line out of the fill of a see-through shape, so that neither shows through the other', async () => {
  const filled: VectorShape = { id: 'box', matrix: [1, 0, 0, 1, 30, 30], geometry: { kind: 'rect', width: 60, height: 40 }, fill: '#ffffff', opacity: 0.5, stroke: { color: '#000000', width: 10 } };
  const [rest, area] = await outlined(filled, 'line');
  expect([rest!.id, rest!.opacity, area!.opacity]).toEqual(['box', 0.5, 0.5]);
  const { left, top, right, bottom } = shapeBounds(rest!);
  [left, top, right, bottom].forEach((side, index) => expect(side).toBeCloseTo([35, 35, 85, 65][index]!, 1));
  await expect(outlined({ ...text, opacity: 0.5, stroke: { color: '#000000', width: 2 } }, 'line')).rejects.toThrow('Make paths of these letters first');
});

it('makes paths of a drawing along a line, one for each of its colors, over the fill', async () => {
  const square = (left: number, right: number) => [left, -0.5, left, -0.5, right, -0.5, right, -0.5, right, -0.5, right, 0.5, right, 0.5, right, 0.5, left, 0.5, left, 0.5];
  const art = { length: 2, repeats: { gap: 0 }, parts: [{ color: '#ff0000', contours: [square(0, 1)] }, { color: '#0000ff', contours: [square(1, 2)] }] };
  const drawn: VectorShape = {
    id: 'line', matrix: [1, 0, 0, 1, 0, 0], geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 50 }, { x: 80, y: 50 }] }] }, fill: '#00ff00',
    stroke: { color: '#000000', width: 20, art }
  };
  const [rest, red, blue, ...others] = await outlined(drawn, 'line');
  expect([rest!.id, rest!.stroke, red!.fill, blue!.fill, others.length]).toEqual(['line', undefined, '#ff0000', '#0000ff', 0]);
  expect([10, 30, 50, 70].map((x) => shapeAt([red!, blue!], { x, y: 45 }, 0)?.fill)).toEqual(['#ff0000', '#0000ff', '#ff0000', '#0000ff']);
  await expect(outlined({ ...drawn, opacity: 0.5 }, 'line')).rejects.toThrow('full opacity');
});

it('is there for letters and for lines', () => {
  expect([canOutline(text, 'letters'), canOutline(text, 'line'), canOutline({ ...text, stroke: { color: '#000000', width: 1 } }, 'line')]).toEqual([true, false, true]);
});

/** Points of the drawing that one of the two shows and the other does not, those within `near` of an edge left out. */
function differing(before: readonly VectorShape[], after: readonly VectorShape[], near: number): Point[] {
  const letters = (shape: VectorShape) => (shape.geometry.kind === 'text' ? { ...shape, geometry: { ...shape.geometry, tints: [] } } : shape);
  return Array.from({ length: 40 * 40 }, (_, index) => ({ x: (index % 40) * 3 + 0.37, y: Math.floor(index / 40) * 3 + 0.41 })).filter((point) => {
    const edge = near && after.some(({ fill: _, stroke: __, ...shape }) => shapeAt([shape], point, near));
    const [was, is] = [before.map(letters), after].map((shapes) => shapes.some((shape) => covers(shape, point)));
    return !edge && was !== is;
  });
}

function covers(shape: VectorShape, point: Point): boolean {
  if (shape.geometry.kind !== 'text') {
    return !!shapeAt([shape], point, 0);
  }

  // Text counts as its box, so here its two letters are told by hand: turned by a quarter about (100, 50).
  const [x, y] = [(point.y - 50) / 20, (100 - point.x) / 20];
  const inSquare = (from: number) => x > from && x < from + 0.8 && y > 0 && y < 1;
  const [u, v] = [Math.abs(x - 1.4) / 0.4, Math.abs(y - 0.5) / 0.5];
  // The quarter of a parabola from one middle of a side to the next.
  return inSquare(0) || inSquare(3) || (u < 1 && v < 1 && Math.sqrt(1 - u) + Math.sqrt(1 - v) > 1);
}
