import { expect, it } from 'vitest';
import { readPathData } from './pathData';

it('reads every command, absolute and relative, into lines of points', () => {
  expect(readPathData('M10 10h5v5H12V12l1 1L20 20')).toEqual([{ closed: false, nodes: [
    { x: 10, y: 10 }, { x: 15, y: 10 }, { x: 15, y: 15 }, { x: 12, y: 15 }, { x: 12, y: 12 }, { x: 13, y: 13 }, { x: 20, y: 20 }
  ] }]);
  // A smooth curve mirrors what pulled the one before it.
  expect(readPathData('M0 0c0-10 10-10 10 0s10 10 10 0')).toEqual([{ closed: false, nodes: [
    { x: 0, y: 0, out: { x: 0, y: -10 } }, { x: 10, y: 0, in: { x: 10, y: -10 }, out: { x: 10, y: 10 } }, { x: 20, y: 0, in: { x: 20, y: 10 } }
  ] }]);
  const [quadratic] = readPathData('M0 0Q6 6 12 0t12 0');
  expect(quadratic!.nodes).toEqual([
    { x: 0, y: 0, out: { x: 4, y: 4 } }, { x: 12, y: 0, in: { x: 8, y: 4 }, out: { x: 16, y: -4 } }, { x: 24, y: 0, in: { x: 20, y: -4 } }
  ]);
});

it('closes lines, goes on from their start, and turns arcs into curves', () => {
  expect(readPathData('M0 0h10v10L0 0zl5 5M20 20h1z')).toEqual([
    { closed: true, nodes: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] },
    { closed: false, nodes: [{ x: 0, y: 0 }, { x: 5, y: 5 }] },
    { closed: true, nodes: [{ x: 20, y: 20 }, { x: 21, y: 20 }] }
  ]);
  const [circle] = readPathData('M10 0a10 10 0 0 1-20 0a10 10 0 0110-10z');
  expect(circle).toMatchObject({ closed: true, nodes: { length: 4 } });
  expect(circle!.nodes[1]!.x).toBeCloseTo(0);
  expect(circle!.nodes[1]!.y).toBeCloseTo(10);
  for (const broken of ['M0 0 L oops', 'M0 0 L1', 'M0 0 z 5 5', 'M0 0z5 5', 'M0 0 a1 1 0 2 0 5 5', '5 5']) {
    expect(() => readPathData(broken), broken).toThrow();
  }

  // Browsers draw what comes before.
  expect(readPathData('M0 0h10 L oops M5 5h1', true)).toEqual([{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 10, y: 0 }] }]);
});

it('reads numbers written close together, and arcs of turned and too small ellipses', () => {
  expect(readPathData('M+1.5.5-1e1,-.5')).toEqual([{ closed: false, nodes: [{ x: 1.5, y: 0.5 }, { x: -10, y: -0.5 }] }]);
  // Too small for its ends, the ellipse is as large as it has to be: half of a circle around (5, 0).
  const [half] = readPathData('M0 0A1 1 0 0 1 10 0');
  expect(half!.nodes).toHaveLength(3);
  expect(half!.nodes[1]).toMatchObject({ x: expect.closeTo(5), y: expect.closeTo(-5) });
  // Of the four arcs through two points one is large and runs clockwise.
  const [large] = readPathData('M0 0A20 10 90 1 1 10 20');
  expect(large!.nodes).toHaveLength(4);
  for (const { x, y } of large!.nodes) {
    expect((x - 10) ** 2 / 100 + y ** 2 / 400).toBeCloseTo(1);
  }

  // Without a width it is a straight line, and one that ends where it starts is nothing to see.
  expect(readPathData('M0 0A0 5 0 0 1 10 0')).toEqual([{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 10, y: 0 }] }]);
  expect(readPathData('M0 0h5a5 5 0 1 1 0 0h5')[0]!.nodes).toHaveLength(3);
});
