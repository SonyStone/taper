import { expect, it, vi } from 'vitest';
import { createForeignText } from './foreignText';

it('takes the first font that can be had, and otherwise one like it that comes with the editor', async () => {
  const load = vi.fn(async ({ font }: { font: string }) => {
    if (font === 'Offline') {
      throw new Error('no network');
    }

    return ['sans', 'serif', 'mono', 'Lobster'].includes(font);
  });
  const { fontFor } = createForeignText({ load, known: async () => {}, typeface: () => undefined, letters: async () => false });
  const look = { weight: 400 };
  expect(await fontFor(['Lobster', 'serif'], look)).toEqual({ font: 'Lobster' });
  expect(await fontFor(['Offline', 'Lobster'], look)).toEqual({ font: 'Lobster', lacks: 'Offline' });
  expect(await fontFor(['sans-serif'], look)).toEqual({ font: 'sans' });
  expect(await fontFor(['Inter'], look)).toEqual({ font: 'sans' });
  expect(await fontFor(['Times New Roman'], look)).toEqual({ font: 'serif', lacks: 'Times New Roman' });
  expect(await fontFor(['Courier'], look)).toEqual({ font: 'mono', lacks: 'Courier' });
  expect(await fontFor(['Open Sans Serif'], look)).toEqual({ font: 'sans', lacks: 'Open Sans Serif' });
  expect(await fontFor([], look)).toEqual({ font: 'sans' });
  const { length } = load.mock.calls;
  await fontFor(['Courier'], look);
  expect(load).toHaveBeenCalledTimes(length);
});
