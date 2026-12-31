import { nothingLost, tried } from '@taperpaint/core/testing/shapeProperties';
import { shapeBounds } from '@taperpaint/core/vectorShapes';
import { expect, it } from 'vitest';
import { moveWarpHandle } from '../transform';
import { createBender } from './bendShapes';

it('keeps whatever changes how a shape looks while it is bent', async () => {
  expect(await tried(async (shape) => {
    const { left, top, right, bottom } = shapeBounds(shape);
    const bender = (await createBender([shape], { id: 'box', matrix: [1, 0, 0, 1, left, top], geometry: { kind: 'rect', width: right - left, height: bottom - top } }))!;
    return bender.bend(moveWarpHandle(bender.warp, 13, { x: 0, y: 20 }), 0.1);
  })).toEqual(nothingLost);
});
