import { expect, it } from 'vitest';
import { readPathData } from './pathData';

it('reads every command, absolute and relative, into lines of points', async () => {
  expect(await readPathData('M10 10h5v5H12V12l1 1L20 20')).toEqual([{ closed: false, nodes: [
    { x: 10, y: 10 }, { x: 15, y: 10 }, { x: 15, y: 15 }, { x: 12, y: 15 }, { x: 12, y: 12 }, { x: 13, y: 13 }, { x: 20, y: 20 }
  ] }]);
  // A smooth curve mirrors what pulled the one before it.
  expect(await readPathData('M0 0c0-10 10-10 10 0s10 10 10 0')).toEqual([{ closed: false, nodes: [
    { x: 0, y: 0, out: { x: 0, y: -10 } }, { x: 10, y: 0, in: { x: 10, y: -10 }, out: { x: 10, y: 10 } }, { x: 20, y: 0, in: { x: 20, y: 10 } }
  ] }]);
  const [quadratic] = await readPathData('M0 0Q6 6 12 0t12 0');
  expect(quadratic!.nodes).toEqual([
    { x: 0, y: 0, out: { x: 4, y: 4 } }, { x: 12, y: 0, in: { x: 8, y: 4 }, out: { x: 16, y: -4 } }, { x: 24, y: 0, in: { x: 20, y: -4 } }
  ]);
});

it('closes lines, goes on from their start, and turns arcs into curves', async () => {
  expect(await readPathData('M0 0h10v10L0 0zl5 5M20 20h1z')).toEqual([
    { closed: true, nodes: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] },
    { closed: false, nodes: [{ x: 0, y: 0 }, { x: 5, y: 5 }] },
    { closed: true, nodes: [{ x: 20, y: 20 }, { x: 21, y: 20 }] }
  ]);
  const [circle] = await readPathData('M10 0a10 10 0 0 1-20 0a10 10 0 0110-10z');
  expect(circle).toMatchObject({ closed: true, nodes: { length: 4 } });
  expect(circle!.nodes[1]!.x).toBeCloseTo(0);
  expect(circle!.nodes[1]!.y).toBeCloseTo(10);
  await expect(readPathData('M0 0 L oops')).rejects.toThrow();
});
