import { curvePoint, nearestOnCurve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import { alongCurve } from '@taperpaint/core/vectorWidths';
import { expect, it } from 'vitest';
import { curveCount, evenCurve, openPath, type PathLine } from '../pen';
import { heldStretches, holdLines, pushLine, sampleLines } from './pushLines';

const square: PathLine = { closed: true, nodes: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }] };
const circle = openPath({ id: 'c', geometry: { kind: 'ellipse', width: 200, height: 200 }, matrix: [1, 0, 0, 1, 0, 0] })!.lines[0]!;

/** `line` with a push at `center` by `by`. */
function push(line: PathLine, center: Point, by: Point, radius = 60, on = 8) {
  const [held] = holdLines(sampleLines([line], 2), { center, radius }, on);
  return { held: held!, line: pushLine(held!, by, tolerance) };
}

const tolerance = 0.2;

it('takes the pressed point along all the way and the rest less, down to nothing at the edge of the push', () => {
  const { line } = push(square, { x: 100, y: 0 }, { x: 0, y: -30 });
  expect(off(line, { x: 100, y: -30 })).toBeLessThan(tolerance * 2);
  // Half way out it is (1 − ¼)² of the push.
  expect(off(line, { x: 130, y: -30 * 0.5625 })).toBeLessThan(tolerance * 2);
  expect(off(line, { x: 161, y: 0 })).toBeLessThan(tolerance * 2);
  // The corners are the same points, those of the other sides without a handle.
  const corners = line.nodes.filter(({ smooth }) => !smooth);
  expect(corners.map(({ x, y }) => ({ x, y }))).toEqual(expect.arrayContaining([...square.nodes]));
  expect(corners).toHaveLength(4);
  expect(line.nodes).toEqual(expect.arrayContaining(square.nodes.slice(2)));
  expect(line.nodes.length).toBeLessThan(12);
});

it('leaves a round line without a bend, wherever it is pushed', () => {
  for (const [center, by] of [[{ x: 200, y: 100 }, { x: 35, y: 10 }], [{ x: 30, y: 30 }, { x: 20, y: 20 }], [{ x: 100, y: 100 }, { x: 40, y: 0 }]] as const) {
    const { line } = push(circle, center, by, center.x === 100 ? 160 : 70);
    for (let index = 0; index < curveCount(line); index++) {
      const [end, start] = [alongCurve(evenCurve(line, index), 1), alongCurve(evenCurve(line, (index + 1) % curveCount(line)), 0)];
      expect(end.x * start.x + end.y * start.y).toBeGreaterThan(0.9995);
    }

    expect(line.nodes.length).toBeLessThan(14);
  }
});

it('keeps bends as bends, their rounds along with them', () => {
  const rounded = { ...square, nodes: square.nodes.with(0, { x: 0, y: 0, corner: { radius: 20, kind: 'round' } }) };
  const { line } = push(rounded, { x: 0, y: 0 }, { x: -30, y: -20 });
  const corner = line.nodes.find(({ corner }) => corner)!;
  expect([corner.x, corner.y, corner.smooth]).toEqual([-30, -20, undefined]);
  expect(line.nodes.filter(({ smooth }) => !smooth)).toHaveLength(4);
});

it('pushes the pressed side of a thin shape alone, and both from between them', () => {
  const thin: PathLine = { closed: true, nodes: [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 30 }, { x: 0, y: 30 }] };
  const side = push(thin, { x: 150, y: 0 }, { x: 0, y: -20 });
  expect(heldStretches([side.held])).toHaveLength(1);
  expect(off(side.line, { x: 150, y: 30 })).toBeLessThan(1e-6);
  const both = push(thin, { x: 150, y: 15 }, { x: 0, y: -20 });
  expect(heldStretches([both.held])).toHaveLength(2);
  const weight = (1 - (15 / 60) ** 2) ** 2;
  expect(off(both.line, { x: 150, y: 30 - 20 * weight })).toBeLessThan(tolerance * 2);
  expect(off(both.line, { x: 150, y: -20 * weight })).toBeLessThan(tolerance * 2);
});

it('changes nothing where the push does not reach, and does not gather points as it is used again', () => {
  expect(push(square, { x: 100, y: 100 }, { x: 5, y: 5 }).line).toBe(square);
  let line = circle;
  for (let round = 0; round < 12; round++) {
    line = push(line, { x: 200 + round, y: 100 }, { x: round % 2 ? 12 : -10, y: 4 }).line;
  }

  expect(line.nodes.length).toBeLessThan(20);
});

it('leaves the widths of a line where they were on it', () => {
  const line: PathLine = {
    closed: false, nodes: [{ x: 0, y: 0 }, { x: 100, y: 0, smooth: true, in: { x: 60, y: 0 }, out: { x: 140, y: 0 } }, { x: 200, y: 0 }],
    widths: [{ at: 0, left: 0, right: 0 }, { at: 1, left: 2, right: 2 }, { at: 1.9, left: 1, right: 1 }]
  };
  const { line: pushed } = push(line, { x: 100, y: 0 }, { x: 0, y: 40 });
  const [, middle, end] = pushed.widths!;
  const place = (at: number) => curvePoint(evenCurve(pushed, Math.min(curveCount(pushed) - 1, Math.floor(at))), at - Math.min(curveCount(pushed) - 1, Math.floor(at)));
  expect(place(middle!.at).x).toBeCloseTo(100, -0.5);
  expect(place(middle!.at).y).toBeCloseTo(40, 0);
  expect(place(end!.at).x).toBeGreaterThan(180);
  expect(pushed.widths!.map(({ left }) => left)).toEqual([0, 2, 1]);
});

/** How far `point` is from `line`. */
function off(line: PathLine, point: Point) {
  return Math.min(...Array.from({ length: curveCount(line) }, (_, index) => nearestOnCurve(evenCurve(line, index), point).distance));
}
