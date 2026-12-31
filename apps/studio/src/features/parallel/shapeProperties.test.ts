import { isPaint, nothingLost, tried } from '@taperpaint/core/testing/shapeProperties';
import { expect, it } from 'vitest';
import { parallelPaint } from './parallelShape';

it('paints an outline as the line of the shape beside it, or in the first color of its fill', async () => {
  const look = { colors: ['#000000', '#ffffff'], width: 3, follows: true };
  expect(await tried((shape) => parallelPaint([shape], false, look), (change) => isPaint(change) && (!change.path.startsWith('fill') || change.path === 'fill' && !change.after.stroke))).toEqual(nothingLost);
});
