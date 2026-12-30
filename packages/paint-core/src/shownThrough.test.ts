import { expect, it } from 'vitest';
import { TILE_SIZE } from './brush';
import { decodeChannel, encodeChannel } from './layerMerge';
import { shownThrough } from './shownThrough';

type Color = readonly [number, number, number, number];
const none: Color = [0, 0, 0, 0];

/** `top` over `under`, both sRGB from 0 to 1 without the alpha multiplied in. */
function over(top: Color, under: Color, linear: boolean): Color {
  const [decode, encode] = linear ? [decodeChannel, encodeChannel] : [(value: number) => value, (value: number) => value];
  const alpha = top[3] + under[3] * (1 - top[3]);
  const channel = (index: 0 | 1 | 2) => (alpha ? encode((decode(top[index]) * top[3] + decode(under[index]) * under[3] * (1 - top[3])) / alpha) : 0);
  return [channel(0), channel(1), channel(2), alpha];
}

function tile(color: Color) {
  const pixels = new Uint8Array(TILE_SIZE * TILE_SIZE * 4);
  pixels.set(color.map((value, index) => Math.round(value * (index < 3 ? color[3] : 1) * 255)));
  return pixels;
}

it.each([[false, false], [true, false], [false, true], [true, true]])('has a change show through the paint over it as that mixes, in linear light: %s, with more on top: %s', (linear, more) => {
  const red: Color = [1, 0.1, 0, 0.9];
  const green: Color = [0.1, 0.8, 0.2, 0.6];
  // Taking light away from a bright color leaves a dark one less exact.
  for (const top of [none, [0, 0.1, 1, 0.5], [0, 0.1, 1, 0.97], [0.3, 0.3, 0.3, 1]] as Color[]) {
    const through = new Uint8Array(TILE_SIZE * TILE_SIZE).fill(Math.round((1 - top[3]) * 255));
    for (const [before, after] of [[red, green], [none, red], [red, none]] as const) {
      const shown = shownThrough(tile(over(top, before, linear)), tile(before), tile(after), { cover: tile(top), through, linear, more });
      const wanted = tile(over(top, after, linear));
      wanted.subarray(0, 4).forEach((value, index) => expect(Math.abs(shown[index]! - value), `${top} over ${after}`).toBeLessThanOrEqual(more ? 16 : 2));
      expect(shown.subarray(4).every((value) => value === 0)).toBe(true);
    }
  }
});

it('leaves pixels under which nothing changed as they were, whatever is over them', () => {
  const whole = tile([0.2, 0.4, 0.6, 0.8]);
  const same = tile([1, 0, 0, 0.5]);
  const top = { cover: tile([0, 0, 1, 0.2]), through: new Uint8Array(TILE_SIZE * TILE_SIZE).fill(200), linear: true, more: false };
  expect(shownThrough(whole, same, same.slice(), top)).toEqual(whole);
  expect(shownThrough(undefined, undefined, undefined, top).some(Boolean)).toBe(false);
});
