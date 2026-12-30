import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import type { Layer } from '../document';
import { writePsdFile } from '../psdFile';
import { createTileStore } from '../tileStore';
import { createVirtualPages } from '../virtualPages';
import { stagePsd } from './storageService';

it('makes the pages that show an opened Photoshop document small, so that no tile is read back for them', async () => {
  // Nothing stays in RAM: whatever is not at hand is read, and counted.
  const store = await createTileStore('stage-psd', 0);
  const drawn = (id: string, seed: number): Layer => ({
    id, name: id, visible: true, opacity: 1, blend: 'normal',
    tiles: new Map(Array.from({ length: 12 }, (_, index) => {
      const tile = Uint8Array.from({ length: 256 * 256 * 4 }, (_, at) => (at % 4 === 3 ? 255 : (at * seed + index * 31) % 251));
      return [`${index % 4},${Math.floor(index / 4)}`, tile];
    }))
  });
  const file = await writePsdFile([drawn('a', 7), drawn('b', 13)], async (tile) => tile as Uint8Array);
  const runtime = { allocateId: () => crypto.randomUUID(), save: { tileStore: store }, view: { size: { width: 100, height: 100 } } };
  const { layers } = await stagePsd(runtime as unknown as Parameters<typeof stagePsd>[0], file);
  await store.flush();
  expect(store.stats().reads).toBe(0);

  const shown = createVirtualPages(store.read, undefined, store.overviews);
  const anew = createVirtualPages(store.read);
  shown.sync(layers);
  anew.sync(layers);
  const pages = layers.flatMap(({ id }) => [...shown.overview(id, 4), { layerId: id, level: 1, x: 1, y: 0 }, { layerId: id, level: 2, x: 0, y: 0 }]);
  expect(pages).toHaveLength(6);
  const found = [];
  for (const page of pages) {
    found.push(await shown.pagePixels(page));
  }

  expect(store.stats().reads).toBe(0);
  for (const [index, page] of pages.entries()) {
    expect(found[index]).toEqual(await anew.pagePixels(page));
  }

  expect(store.stats().reads).toBeGreaterThan(0);
  await store.close();
});
