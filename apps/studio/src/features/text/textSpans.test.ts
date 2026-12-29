import type { TextSpan } from '@taperpaint/core/vectorShapes';
import { describe, expect, it } from 'vitest';
import { clearSpans, editBetween, editRange, editSpans, stretches, styleAt, styleSpans, type TextRange } from './textSpans';

const whole = { font: 'sans', size: 20, weight: 400, italic: false, underline: false, strike: false, tracking: 0, fill: '#000000' };
const bold = (start: number, end: number): TextSpan => ({ start, end, weight: 700 });
const style = (spans: TextSpan[], start: number, end: number, patch: Parameters<typeof styleSpans>[2]) =>
  styleSpans(spans, { start, end }, patch, whole);

describe('styling a stretch', () => {
  it('cuts and joins what was there, and drops what is like the rest again', () => {
    expect(style([], 2, 5, { weight: 700 })).toEqual([bold(2, 5)]);
    expect(style([bold(0, 3)], 3, 5, { weight: 700 })).toEqual([bold(0, 5)]);
    expect(style([bold(0, 6)], 2, 4, { italic: true })).toEqual([bold(0, 2), { ...bold(2, 4), italic: true }, bold(4, 6)]);
    expect(style([bold(0, 6)], 2, 4, { weight: 400 })).toEqual([bold(0, 2), bold(4, 6)]);
    expect(style([bold(1, 2), bold(4, 5)], 0, 6, { size: 30 }).map(({ start, end }) => [start, end])).toEqual([[0, 1], [1, 2], [2, 4], [4, 5], [5, 6]]);
  });

  it('gives way to a look for the whole text, in what that names', () => {
    expect(clearSpans([{ ...bold(0, 2), fill: '#ff0000' }, bold(2, 4)], ['weight'])).toEqual([{ start: 0, end: 2, fill: '#ff0000' }]);
  });

  it('lists every stretch, with and without a style', () => {
    expect(stretches([bold(1, 3)], { start: 0, end: 5 })).toEqual([
      { start: 0, end: 1, style: {} }, { start: 1, end: 3, style: { weight: 700 } }, { start: 3, end: 5, style: {} }
    ]);
    expect(stretches([bold(1, 5)], { start: 2, end: 3 })).toEqual([{ start: 2, end: 3, style: { weight: 700 } }]);
  });
});

describe('editing', () => {
  it.each([
    ['types a letter like its neighbor', 'aa', 'aaa', 0, 1, { start: 0, end: 0 }, 1],
    ['deletes to the left', 'abc', 'ac', 2, 1, { start: 1, end: 2 }, 0],
    ['deletes to the right', 'abc', 'ac', 1, 1, { start: 1, end: 2 }, 0],
    ['replaces a selection', 'abcd', 'aXYd', 1, 3, { start: 1, end: 3 }, 2],
    ['corrects the word before', 'teh', 'the ', 3, 4, { start: 1, end: 3 }, 3]
  ] as const)('%s', (_what, before, after, from, caret, replaced, inserted) => {
    expect(editBetween(before, after, from, caret)).toEqual({ replaced, inserted });
  });

  it('keeps every other letter in its look', () => {
    // Letters are kept apart by their look, whatever is cut out or put in between.
    const looks = 'abcdef'.split('').map((letter, start) => ({ start, end: start + 1, font: letter }));
    const after = (replaced: TextRange, inserted: number) => {
      const spans = editSpans(looks, { replaced, inserted }, { font: 'x' });
      return Array.from({ length: 6 - (replaced.end - replaced.start) + inserted }, (_, at) => styleAt(spans, at).font ?? '-').join('');
    };
    for (let start = 0; start <= 6; start++) {
      for (let end = start; end <= 6; end++) {
        for (const inserted of [0, 1, 3]) {
          expect(after({ start, end }, inserted)).toBe('abcdef'.slice(0, start) + 'x'.repeat(inserted) + 'abcdef'.slice(end));
        }
      }
    }
  });

  it('finds the letters of a range again, unless they are gone', () => {
    const insert = (at: number, inserted: number) => ({ replaced: { start: at, end: at }, inserted });
    expect(editRange({ start: 2, end: 4 }, insert(0, 3))).toEqual({ start: 5, end: 7 });
    expect(editRange({ start: 2, end: 4 }, insert(3, 1))).toEqual({ start: 2, end: 5 });
    expect(editRange({ start: 2, end: 4 }, insert(4, 1))).toEqual({ start: 2, end: 5 });
    expect(editRange({ start: 2, end: 4 }, { replaced: { start: 3, end: 6 }, inserted: 1 })).toEqual({ start: 2, end: 3 });
    expect(editRange({ start: 2, end: 4 }, { replaced: { start: 1, end: 5 }, inserted: 2 })).toBeUndefined();
  });
});
