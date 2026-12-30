import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { expect, it } from 'vitest';
import { boxArea, clipped, coveredArea, sharedArea } from './svgClip';
import { blends, joined, mayOverlap, withLook, type SvgNode } from './svgLayers';

const box = (x: number, y: number, size = 10, look: Partial<VectorShape> = { fill: '#ff0000' }): VectorShape =>
  ({ id: `${x},${y}`, geometry: { kind: 'rect', width: size, height: size }, matrix: [1, 0, 0, 1, x, y], ...look });
const layer = (...shapes: VectorShape[]): SvgNode => ({ kind: 'shapes', shapes });

it('gives shapes apart from each other their own share of what a group lets through, and others a layer', () => {
  expect(mayOverlap([box(0, 0), box(20, 0), box(5, 20)])).toBe(false);
  expect(mayOverlap([box(0, 0), box(20, 0), box(5, 5)])).toBe(true);
  expect(withLook([layer(box(0, 0), box(20, 0, 10, { fill: '#000000', opacity: 0.5 }))], { opacity: 0.5 })).toMatchObject([{ shapes: [{ opacity: 0.5 }, { opacity: 0.25 }] }]);
  const [one] = withLook([layer(box(0, 0), box(5, 5))], { opacity: 0.5, name: 'Group' });
  expect(one).toMatchObject({ kind: 'shapes', opacity: 0.5, name: 'Group' });
  expect(withLook([one!], { opacity: 0.5 })).toMatchObject([{ kind: 'folder', opacity: 0.5, nodes: [{ opacity: 0.5 }] }]);
  expect(withLook([one!], {})).toEqual([one]);
});

it('joins layers of shapes that nothing is done to', () => {
  const dark: SvgNode = { ...layer(box(3, 0)), blend: 'multiply' };
  const nodes = joined([layer(box(0, 0)), layer(box(1, 0)), dark, layer(box(4, 0))]);
  expect(nodes.map((node) => node.kind === 'shapes' && node.shapes.length)).toEqual([2, 1, 1]);
  expect([blends(nodes), blends(nodes.slice(0, 1))]).toEqual([true, false]);
});

it('cuts only what reaches over the edge of an area', async () => {
  const area = boxArea([[0, 0], [20, 0], [20, 20], [0, 20]].map(([x, y]) => ({ x: x!, y: y! })));
  const [inside, over, outside, line] = [box(5, 5), box(15, 5), box(30, 0), box(5, 15, 10, { stroke: { color: '#000000', width: 2 } })];
  const left = await clipped([inside, over, outside, line], area);
  expect(left[0]).toBe(inside);
  expect(left[1]).toMatchObject({ fill: '#ff0000', geometry: { kind: 'path' }, matrix: [1, 0, 0, 1, 15, 5] });
  // A line that is cut is the area it covered.
  expect(left[2]).toMatchObject({ fill: '#000000' });
  expect(left[2]!.stroke).toBeUndefined();
  expect(left).toHaveLength(3);

  const round = await coveredArea([{ id: '', geometry: { kind: 'ellipse', width: 20, height: 20 }, matrix: [1, 0, 0, 1, 0, 0], fill: '#000000' }]);
  expect((await sharedArea(round, area))).toBe(round);
  expect(await clipped([box(8, 8, 4)], round)).toEqual([box(8, 8, 4)]);
  // It is within the box of the circle, but not in the circle.
  expect(await clipped([box(0, 0, 2)], round)).toEqual([]);
  expect((await sharedArea(round, boxArea([[10, 0], [20, 0], [20, 20], [10, 20]].map(([x, y]) => ({ x: x!, y: y! })))))!.box).toMatchObject({ left: 10, right: 20 });
});
