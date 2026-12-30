import { afterEach, expect, it, vi } from 'vitest';
import { compressTile, restoreTile } from './tileCodec';
import { createTileCompressor, type CompressionReply, type CompressionRequest } from './tileCompressor';
import { TILE_BYTES } from './tilePixels';

afterEach(() => vi.useRealTimers());

it('shares many tiles out among workers, keeps their order, and ends the workers when nothing more comes', async () => {
  vi.useFakeTimers();
  const { compressor, workers } = setup();
  const tiles = Array.from({ length: 11 }, (_, index) => tile(index));
  const stored = await compressor.compress(tiles);
  expect(workers.map(({ lots }) => lots)).toEqual([[4], [4], [3]]);
  expect(await Promise.all(stored.map(restoreTile))).toEqual(tiles);

  vi.advanceTimersByTime(4000);
  await compressor.compress(tiles);
  expect(workers).toHaveLength(3);
  vi.advanceTimersByTime(4000);
  expect(workers.some(({ ended }) => ended)).toBe(false);
  vi.advanceTimersByTime(4000);
  expect(workers.every(({ ended }) => ended)).toBe(true);
  await compressor.compress(tiles);
  expect(workers).toHaveLength(6);
});

it('compresses a few tiles here, and those of workers that fail or are closed', async () => {
  const { compressor, workers, fail } = setup();
  const few = [tile(1), tile(2)];
  expect(await Promise.all((await compressor.compress(few)).map(restoreTile))).toEqual(few);
  expect(workers).toEqual([]);

  const many = Array.from({ length: 9 }, (_, index) => tile(index));
  fail('silent');
  const closed = compressor.compress(many);
  compressor.close();
  expect(await Promise.all((await closed).map(restoreTile))).toEqual(many);
  fail('error');
  expect(await Promise.all((await compressor.compress(many)).map(restoreTile))).toEqual(many);
});

/** A compressor with three workers that answer at once, unless told otherwise. */
function setup() {
  let failing: 'silent' | 'error' | undefined;
  const workers: { lots: number[]; ended: boolean }[] = [];
  const compressor = createTileCompressor({
    threads: 3,
    createWorker() {
      const listeners: Record<string, (event: { data: CompressionReply }) => void> = {};
      const worker = { lots: [] as number[], ended: false };
      workers.push(worker);
      return {
        addEventListener: ((type: string, listener: (event: { data: CompressionReply }) => void) => { listeners[type] = listener; }) as Worker['addEventListener'],
        terminate: () => void (worker.ended = true),
        postMessage({ id, tiles }: CompressionRequest) {
          worker.lots.push(tiles.length);
          if (failing === 'error') {
            queueMicrotask(() => listeners.error!({ data: { id, stored: [] } }));
          } else if (!failing) {
            void Promise.all(tiles.map(compressTile)).then((stored) => listeners.message!({ data: { id, stored } }));
          }
        }
      };
    }
  });
  return { compressor, workers, fail: (how: typeof failing) => { failing = how; } };
}

function tile(value: number) {
  return new Uint8Array(TILE_BYTES).fill(value);
}
