import { expect, it } from 'vitest';
import { readAhead } from './readAhead';

it('has many reads under way for one that is waited for, but never more than it may, and reads each once', async () => {
  const read: number[] = [];
  let open = 0;
  let most = 0;
  const get = readAhead(Array.from({ length: 40 }, (_, index) => index), async (item) => {
    read.push(item);
    most = Math.max(most, ++open);
    await new Promise((resolve) => setTimeout(resolve, 1));
    open--;
    return item * 2;
  }, 8);
  expect(read).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  for (let item = 0; item < 40; item++) {
    expect(await get(item)).toBe(item * 2);
  }

  expect(most).toBe(8);
  expect(read).toEqual(Array.from({ length: 40 }, (_, index) => index));
  // One that was not foreseen is read when it is asked for.
  expect(await get(99)).toBe(198);
});

it('fails for the item that could not be read, when it is asked for', async () => {
  const get = readAhead([1, 2, 3], async (item) => {
    if (item === 2) {
      throw new Error('No tile.');
    }

    return item;
  });
  await new Promise((resolve) => setTimeout(resolve, 1));
  expect(await get(1)).toBe(1);
  await expect(get(2)).rejects.toThrow('No tile.');
  expect(await get(3)).toBe(3);
});
