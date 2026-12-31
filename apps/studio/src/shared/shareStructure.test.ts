import { expect, it } from 'vitest';
import { shareStructure } from './shareStructure';

const made = (width: number) => ({ tiles: new Map([['a', { left: 0, width: 4 }], ['b', { left: 4, width }]]), parts: [{ id: 'a' }, { id: 'b' }] });

it('gives back what it was when nothing changed', () => {
  const before = made(3);
  expect(shareStructure(before, made(3))).toBe(before);
  expect(shareStructure(undefined, before)).toBe(before);
});

it('takes what is the same from before, and writes to neither', () => {
  const [before, after] = [made(3), made(5)];
  const shared = shareStructure(before, after);
  expect(shared).toEqual(made(5));
  expect(shared).not.toBe(before);
  expect(shared.parts).toBe(before.parts);
  expect(shared.tiles.get('a')).toBe(before.tiles.get('a'));
  expect(shared.tiles.get('b')).toBe(after.tiles.get('b'));
  expect([before, after]).toEqual([made(3), made(5)]);
});

it('sees what was added, taken away and set to nothing, and keeps marks that are symbols', () => {
  const mark = Symbol('mark');
  expect(shareStructure([1, 2, 3], [1, 2])).toEqual([1, 2]);
  expect(shareStructure({ a: 1, b: undefined }, { a: 1 })).not.toHaveProperty('b');
  expect(shareStructure({ a: 1 }, { a: 1, [mark]: 2 })[mark]).toBe(2);
  expect(shareStructure(new Map([['a', 1]]), new Map([['b', 1]]))).toEqual(new Map([['b', 1]]));
  expect(shareStructure({ 0: 'a' }, ['a'])).toEqual(['a']);
});
