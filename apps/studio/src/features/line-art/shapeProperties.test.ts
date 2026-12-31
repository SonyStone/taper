import { tried } from '@taperpaint/core/testing/shapeProperties';
import { expect, it } from 'vitest';
import { artOf } from './artOf';

it('has whatever changes how a shape looks in the drawing that is made of it, but where it lies and how large it is', async () => {
  expect(await tried((shape) => artOf([shape], 'Drawing'), ({ path }) => !['matrix', 'geometry.text.size', 'geometry.text.letters'].includes(path))).toEqual({
    lost: [], refuses: ['shaded', 'shaded ring', 'soft box', 'see-through box'],
    says: [
      'A drawing along a line covers what is under it. Give these shapes their full opacity.',
      'Give this shape its full opacity first: the parts of its line would show through each other.',
      'Give this shape sharp edges first: the parts of its line would show through each other.',
      'Gradients do not bend along a line. Give these shapes plain colors.',
      'Make paths of these letters first: their line would show through them.',
      'Soft edges do not bend along a line. Give these shapes sharp ones.'
    ]
  });
});
