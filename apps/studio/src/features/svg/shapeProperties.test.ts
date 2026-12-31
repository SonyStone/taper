import { lostBy } from '@taperpaint/core/testing/shapeProperties';
import { strokeBand, type VectorGeometry, type VectorShape } from '@taperpaint/core/vectorShapes';
import { expect, it } from 'vitest';
import { bandArea } from '../shapes';
import { boxArea, clipped } from './svgClip';
import { writeSvg } from './writeSvg';

it('writes whatever changes how a shape looks', async () => {
  expect(await lostBy(async (shape) => {
    const line = shape.stroke?.art ? undefined : strokeBand(shape);
    const area = line && await bandArea(line.band);
    return writeSvg([{ name: '', opacity: 1, blend: 'normal', shapes: [shape] }], { left: 0, top: 0, width: 200, height: 200 }, new Map<VectorShape, VectorGeometry>(area ? [[shape, area]] : []));
  })).toEqual([]);
});

it('keeps it in shapes that are cut at an edge', async () => {
  // Of what lies beyond the edge nothing is left.
  const area = boxArea([{ x: 0, y: 0 }, { x: 160, y: 0 }, { x: 160, y: 85 }, { x: 0, y: 85 }]);
  expect(await lostBy((shape) => clipped([shape], area))).toEqual([]);
});
