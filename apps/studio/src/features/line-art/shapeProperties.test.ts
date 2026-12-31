import { lostBy } from '@taperpaint/core/testing/shapeProperties';
import { expect, it } from 'vitest';
import { artOf } from './artOf';

it('has whatever changes how a shape looks in the drawing that is made of it, but where it lies and how large it is', async () => {
  expect(await lostBy((shape) => artOf([shape], 'Drawing'), ({ path }) => !['matrix', 'geometry.text.size', 'geometry.text.letters'].includes(path))).toEqual([]);
});
