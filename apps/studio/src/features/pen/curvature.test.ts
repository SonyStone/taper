import { expect, it } from 'vitest';
import { combOf, evenedHandle, withReach } from './curvature';
import { distanceBetween, reversed, type PathLine } from './pathEdit';

const reach = 100 * (4 / 3) * (Math.SQRT2 - 1);
/** Over the top of a circle of radius 100 around (100, 100), from its left to its right. */
const arch: PathLine = {
  closed: false,
  nodes: [
    { x: 0, y: 100, out: { x: 0, y: 100 - reach } },
    { x: 100, y: 0, in: { x: 100 - reach, y: 0 }, out: { x: 100 + reach, y: 0 }, smooth: true },
    { x: 200, y: 100, in: { x: 200, y: 100 - reach } }
  ]
};

it('has teeth as long as the line bends on the screen, away from the side it bends to', () => {
  for (const line of [arch, reversed(arch)]) {
    const { teeth, jumps } = combOf(line, 1);
    expect(jumps).toEqual([]);
    for (let index = 0; index < teeth.length; index += 2) {
      // Half of the longest for a radius of 100, outside of the circle.
      expect(distanceBetween(teeth[index + 1]!, { x: 100, y: 100 })).toBeCloseTo(136, -0.5);
    }
  }

  const [from, to] = combOf(arch, 0.5).teeth as [typeof arch.nodes[0], typeof arch.nodes[0]];
  expect(distanceBetween(from, to) * 0.5).toBeCloseTo(48, 0);
});

it('shows a jump where the line bends more at once, but not at corners', () => {
  const straightOn: PathLine = { closed: false, nodes: [{ x: -100, y: 0 }, { x: 0, y: 0, out: { x: reach, y: 0 }, smooth: true }, { x: 100, y: 100, in: { x: 100, y: 100 - reach } }] };
  const { jumps, teeth } = combOf(straightOn, 1);
  expect(jumps).toEqual([{ x: expect.closeTo(0), y: expect.closeTo(0) }, { x: expect.closeTo(0, 1), y: expect.closeTo(-36, 0) }]);
  // The straight line has none.
  expect(Math.min(...teeth.map(({ x }) => x))).toBeGreaterThan(-1);
  const square: PathLine = { closed: true, nodes: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] };
  expect(combOf(square, 1)).toEqual({ teeth: [], crest: [], jumps: [] });
  // A round corner goes on from its sides without a corner, and bends at once.
  const rounded = { ...square, nodes: square.nodes.map((node) => ({ ...node, corner: { radius: 20, kind: 'round' as const } })) };
  expect(combOf(rounded, 1).jumps).toHaveLength(16);
});

it('finds the length of a handle with which the line bends evenly through its point', () => {
  const uneven = withReach(arch, 1, 'out', { x: 130, y: 0 });
  expect(combOf(uneven, 1).jumps).toHaveLength(2);
  for (const line of [uneven, reversed(uneven)]) {
    const side = line === uneven ? 'out' : 'in';
    const handle = evenedHandle(line, 1, side)!;
    expect(handle).toEqual({ x: expect.closeTo(100 + reach), y: expect.closeTo(0) });
    expect(combOf(withReach(line, 1, side, handle), 1).jumps).toEqual([]);
  }

  // The curves on both sides may be of any size, and the handles of any slant.
  const slanted: PathLine = { closed: true, nodes: [
    { x: 0, y: 0, in: { x: -40, y: -30 }, out: { x: 20, y: 15 }, smooth: true }, { x: 90, y: 160, in: { x: 100, y: 120 }, out: { x: 60, y: 190 } }, { x: -170, y: 40, in: { x: -160, y: 80 } , out: { x: -160, y: 10 } }
  ] };
  expect(combOf(slanted, 1).jumps.length).toBeGreaterThan(0);
  const evened = withReach(slanted, 0, 'in', evenedHandle(slanted, 0, 'in')!);
  const at = (jumps: ReturnType<typeof combOf>['jumps']) => jumps.filter(({ x, y }) => Math.hypot(x, y) < 80);
  expect([at(combOf(slanted, 1).jumps).length, at(combOf(evened, 1).jumps).length]).toEqual([2, 0]);
});

it('finds none next to a straight line, at an end, and where the line goes over to bend the other way', () => {
  const wave: PathLine = { closed: false, nodes: [
    { x: 0, y: 0, out: { x: 30, y: -40 } }, { x: 100, y: 0, in: { x: 70, y: -40 }, out: { x: 130, y: 40 }, smooth: true }, { x: 200, y: 0, in: { x: 170, y: 40 } }
  ] };
  const bent = { ...wave, nodes: wave.nodes.with(2, { x: 200, y: 0, in: { x: 190, y: 90 } }) };
  expect(evenedHandle(bent, 1, 'out')).toBeUndefined();
  expect(evenedHandle(arch, 0, 'out')).toBeUndefined();
  expect(evenedHandle({ closed: false, nodes: [{ x: 0, y: 0 }, { x: 100, y: 0, out: { x: 150, y: 0 } }, { x: 200, y: 100 }] }, 1, 'out')).toBeUndefined();
});

it('says that a line without a handle at its end bends there as much as teeth show', () => {
  const { teeth } = combOf({ closed: false, nodes: [{ x: 0, y: 0 }, { x: 100, y: 100, in: { x: 100, y: 0 } }] }, 1);
  const lengths = teeth.flatMap((from, index) => (index % 2 ? [] : [distanceBetween(from, teeth[index + 1]!)]));
  expect(Math.max(...lengths)).toBeLessThanOrEqual(72);
  expect(lengths[0]).toBeGreaterThan(70);
});
