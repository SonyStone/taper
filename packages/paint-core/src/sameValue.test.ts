import { expect, it } from 'vitest';
import { sameValue } from './sameValue';

it('compares what plain data says', () => {
  const layer = { name: 'Ink', effects: [{ size: 4, color: [1, 2, 3] }], table: new Uint8Array([1, 2]) };

  expect(sameValue(layer, structuredClone(layer))).toBe(true);
  expect(sameValue({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
  expect(sameValue({ a: 1, b: undefined }, { a: 1 })).toBe(true);
  expect(sameValue({ a: 1 }, { a: 1, b: undefined })).toBe(true);
  expect(sameValue(undefined, undefined)).toBe(true);
});

it('tells apart what differs anywhere', () => {
  const layer = { name: 'Ink', effects: [{ size: 4, color: [1, 2, 3] }], table: new Uint8Array([1, 2]) };
  const others: unknown[] = [
    undefined, null, [], { ...layer, name: 'Paper' }, { ...layer, fill: 0 }, { name: 'Ink', effects: layer.effects },
    { ...layer, effects: [{ size: 4, color: [1, 2, 4] }] }, { ...layer, effects: [...layer.effects, layer.effects[0]] },
    { ...layer, table: new Uint8Array([1, 3]) }, { ...layer, table: [1, 2] }
  ];

  for (const other of others) {
    expect([other, sameValue(layer, other), sameValue(other, layer)]).toEqual([other, false, false]);
  }
});

it('looks into nothing that both sides share', () => {
  const shared = Object.defineProperty({}, 'inside', {
    enumerable: true,
    get() {
      throw new Error('The shared part was read.');
    }
  });

  expect(sameValue({ parts: [shared, { size: 1 }] }, { parts: [shared, { size: 1 }] })).toBe(true);
});
