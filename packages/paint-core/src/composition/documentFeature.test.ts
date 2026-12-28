import { expect, it, vi } from 'vitest';
import { defaultBrush } from '../brush';
import type { BrushStrokeRenderer } from './contracts';
import { defineDocumentFeature, restoreFeatureData } from './documentFeature';

it('leaves no trace of a feature without initial data until a command sets some', () => {
  const decorateStroke = vi.fn(({ renderer }: { renderer: BrushStrokeRenderer }) => renderer);
  const feature = defineDocumentFeature({
    id: 'count',
    parse(input: unknown) {
      if (typeof input !== 'number') {
        throw new Error('Expected a number.');
      }

      return input;
    },
    commands: { parse: Number, apply: (count, by) => (count ?? 0) + by },
    decorateStroke
  });

  expect(restoreFeatureData([feature], { other: 1 })).toEqual({ other: 1 });
  expect(restoreFeatureData([feature], { count: 'broken' })).toEqual({});
  expect(restoreFeatureData([feature], { count: 2 })).toEqual({ count: 2 });
  expect(feature.apply!(undefined, 3)).toBe(3);
  expect(feature.apply!(3, 4)).toBe(7);

  const renderer = {} as BrushStrokeRenderer;
  expect(feature.decorateStroke!({ data: undefined, brush: defaultBrush(), renderer })).toBe(renderer);
  expect(decorateStroke).not.toHaveBeenCalled();
});
