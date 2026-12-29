import type { Point } from '@taperpaint/core/camera';
import { moveShapeBy, shapeAt, type VectorShape } from '@taperpaint/core/vectorShapes';
import { expect, it } from 'vitest';
import { combinations, combineShapes, type Combination } from './combineShapes';

const box = (id: string, x: number, y: number, width: number, height: number): VectorShape => ({
  id, geometry: { kind: 'rect', width, height }, matrix: [1, 0, 0, 1, x, y], fill: id === 'low' ? '#111111' : '#222222'
});

const covers: Record<Combination, (low: boolean, high: boolean) => boolean> = {
  unite: (low, high) => low || high, subtract: (low, high) => low && !high,
  intersect: (low, high) => low && high, exclude: (low, high) => low !== high
};

it('covers what the areas together, apart or alone do, for curves, holes, touching and turned shapes', async () => {
  const turned = { ...box('high', 0, 0, 40, 40), matrix: [Math.SQRT1_2, Math.SQRT1_2, -Math.SQRT1_2, Math.SQRT1_2, 50, 10] } satisfies VectorShape;
  const ellipse: VectorShape = { id: 'high', geometry: { kind: 'ellipse', width: 60, height: 40 }, matrix: [1, 0, 0, 1, 40, 30] };
  for (const [low, high] of [
    [box('low', 0, 0, 80, 80), box('high', 20, 20, 40, 40)],
    [box('low', 0, 0, 40, 80), box('high', 40, 0, 40, 80)],
    [box('low', 10, 10, 70, 50), turned],
    [{ ...box('low', 0, 0, 80, 80), geometry: { kind: 'rect', width: 80, height: 80, radius: 20 } }, ellipse],
    [ellipse, moveShapeBy(ellipse, 25, 10)]
  ] as const) {
    for (const how of combinations) {
      const shape = await combineShapes([{ ...low, fill: '#111111' }, { ...high, fill: '#222222' }], how);
      const wrong = grid().filter((point) => {
        // What lies under a point is told with short straight lines for curves, so the edges themselves say nothing.
        if ([low, high].some((one) => shapeAt([{ ...one, fill: undefined, stroke: undefined }], point, 0.5))) {
          return false;
        }

        const [inLow, inHigh] = [low, high].map((one) => !!shapeAt([{ ...one, fill: '#000000', stroke: undefined }], point, 0));
        return covers[how](inLow!, inHigh!) !== (!!shape && !!shapeAt([shape], point, 0));
      });
      expect(wrong, how).toEqual([]);
    }
  }
});

it('is painted as the topmost shape, or as the one that is cut, and keeps points where the outline bends only', async () => {
  const [low, high] = [box('low', 0, 0, 40, 40), box('high', 20, 0, 40, 40)];
  expect(await combineShapes([low, high], 'unite')).toMatchObject({
    fill: '#222222', matrix: [1, 0, 0, 1, 0, 0], geometry: { subpaths: [{ closed: true, nodes: { length: 4 } }] }
  });
  expect(await combineShapes([low, high], 'subtract')).toMatchObject({ fill: '#111111' });
  expect(await combineShapes([low, box('high', 100, 0, 10, 10)], 'intersect')).toBeUndefined();

  // Where a circle leaves the side of a square is a corner; the points on its round are smooth.
  const circle: VectorShape = { id: 'high', geometry: { kind: 'ellipse', width: 20, height: 20 }, matrix: [1, 0, 0, 1, 30, 10] };
  const united = (await combineShapes([low, circle], 'unite'))!;
  const nodes = united.geometry.kind === 'path' ? united.geometry.subpaths[0]!.nodes : [];
  expect(nodes.filter(({ smooth }) => smooth).map(({ x, y }) => [Math.round(x), Math.round(y)])).toEqual([[50, 20]]);
  expect(nodes.filter(({ smooth }) => !smooth)).toHaveLength(6);
});

/** Points of the drawing over the shapes above. */
function grid(): Point[] {
  return Array.from({ length: 24 * 24 }, (_, index) => ({ x: (index % 24) * 5 - 7.63, y: Math.floor(index / 24) * 5 - 7.41 }));
}
