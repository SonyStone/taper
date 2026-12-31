import type { TileData } from '@taperpaint/core/tilePixels';
import { expect, it, vi } from 'vitest';
import { stagedBeyondBudget } from './movedLayers';

it('keeps tiles in memory until they are more than a drawing has room for there, and puts the rest into storage', async () => {
  const stored: TileData = { storageId: 'stored', byteLength: 1 };
  const stageTile = vi.fn(async () => stored);
  const stage = stagedBeyondBudget({ stageTile });
  const large = { byteLength: 100 * 1024 * 1024 } as Uint8Array;
  expect([await stage(large), await stage(large), await stage(large), await stage(large)]).toEqual([large, large, stored, stored]);
  expect(stageTile).toHaveBeenCalledTimes(2);
});
