import { PNG } from 'pngjs';
import { expect, it } from 'vitest';
import { pngFile } from './pngFile';

it('keeps every pixel as it is, clear ones too', async () => {
  const [width, height] = [37, 21];
  const pixels = Uint8ClampedArray.from({ length: width * height * 4 }, (_, index) => (index * index * 7 + index * 13) % 256);
  const file = await pngFile(pixels, width, height);
  expect(file.type).toBe('image/png');
  // It checks the sums of all parts.
  const read = PNG.sync.read(Buffer.from(await file.arrayBuffer()), { checkCRC: true });
  expect([read.width, read.height]).toEqual([width, height]);
  expect(new Uint8Array(read.data)).toEqual(new Uint8Array(pixels));
});
