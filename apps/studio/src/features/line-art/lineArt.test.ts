import { artSchema } from '@taperpaint/core/vectorArt';
import { artAreas, type VectorShape } from '@taperpaint/core/vectorShapes';
import { createRoot, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { artOf } from './artOf';
import { createLineArt, type NamedArt } from './createLineArt';
import { givenArt } from './givenArt';

const box = (id: string, x: number, y: number, width: number, height: number, fill: string): VectorShape =>
  ({ id, matrix: [1, 0, 0, 1, x, y], geometry: { kind: 'rect', width, height }, fill });

/** The box around each part of `art` along a straight line from (0, 0), `width` wide and as long as makes nothing longer. */
function boxes(art: NamedArt, width: number) {
  const line: VectorShape = {
    id: 'line', matrix: [1, 0, 0, 1, 0, 0], geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: art.length * width, y: 0 }] }] },
    stroke: { color: '#000000', width, art }
  };
  return artAreas(line).map(({ fill, curves }) => {
    const ends = curves.flatMap(({ start, curves }) => [start, ...curves.map(([, , end]) => end)]);
    const [xs, ys] = [ends.map(({ x }) => x), ends.map(({ y }) => y)];
    return [fill, ...[Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map((value) => Math.round(value * 100) / 100)];
  });
}

it('makes a drawing of shapes that looks as they do on a straight line', async () => {
  const art = await artOf([box('low', 100, 40, 60, 20, '#ff0000'), box('high', 130, 40, 10, 10, '#0000ff')], 'Flag');
  expect(artSchema.safeParse(art).success).toBe(true);
  expect(boxes(art as NamedArt, 20)).toEqual([['#ff0000', 0, -10, 60, 10], ['#0000ff', 30, -10, 40, 0]]);
});

it('says what cannot be bent along a line', async () => {
  const gradient = { ...box('a', 0, 0, 9, 9, ''), fill: { kind: 'linear', matrix: [1, 0, 0, 1, 0, 0], stops: [{ at: 0, color: '#000000' }, { at: 1, color: '#ffffff' }] } } as VectorShape;
  await expect(artOf([gradient], 'a')).rejects.toThrow('Gradients');
  await expect(artOf([{ ...box('a', 0, 0, 9, 9, '#000000'), opacity: 0.5 }], 'a')).rejects.toThrow('full opacity');
  await expect(artOf([], 'a')).rejects.toThrow('no area');
});

it('keeps what is made of shapes on the device, each by a name of its own, and in the color of the line if it has one only', async () => {
  let stored: unknown[] = [{ ...givenArt[0]!, name: 'Drawing 1' }];
  const storage = { read: async () => stored as NamedArt[], write: vi.fn(async (all: readonly unknown[]) => { stored = [...all]; }) };
  let chosen = [box('a', 0, 0, 30, 10, '#ff0000')];
  const { art, dispose } = createRoot((dispose) => ({ dispose, art: createLineArt({ chosen: () => chosen, use: vi.fn(), storage }) }));
  const first = await art.make();
  chosen = [...chosen, box('b', 5, 0, 5, 5, '#00ff00')];
  const second = await art.make();
  flush();
  expect([first.name, first.tinted, second.name, second.tinted]).toEqual(['Drawing 2', true, 'Drawing 3', undefined]);
  expect(art.choices().slice(0, 4).map(({ name }) => name)).toEqual(['Drawing 3', 'Drawing 2', 'Drawing 1', givenArt[0]!.name]);
  await art.remove('Drawing 2');
  flush();
  expect([art.isOwn('Drawing 2'), art.isOwn('Drawing 3'), art.isOwn(givenArt[0]!.name)]).toEqual([false, true, false]);
  expect(stored).toHaveLength(2);
  chosen = [];
  expect(art.canMake()).toBe(false);
  dispose();
});

it('comes with drawings that lines can be made of, as high as the line is wide', () => {
  for (const art of givenArt) {
    expect(artSchema.safeParse(art).error).toBeUndefined();
    const [, left, top, right, bottom] = boxes({ ...art, repeats: undefined }, 100)[0]! as [string, number, number, number, number];
    expect([left >= -1, right <= art.length * 100 + 1, top >= -56, bottom <= 56, bottom - top > 60]).toEqual([true, true, true, true, true]);
  }
});
