import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { defaultCamera } from '../camera';
import { createDocument, type Layer } from '../document';
import { writePaintFile } from '../paintFile';
import { writePsdFile } from '../psdFile';
import { snapshotDocument } from '../storage';
import { packTile, type TileData } from '../tilePixels';
import { createTileStore } from '../tileStore';
import { createVirtualPages } from '../virtualPages';
import { snapshot } from './drawingState';
import { download } from './ioService';
import { stagePaint, stagePsd } from './storageService';

it.each(['psd', 'paint'])('makes the small pages of a %s file as it is opened, so that no tile is read back for them', async (kind) => {
  // Without RAM whatever is not at hand is read, and counted. A Paint file has the tiles of a layer in it for a moment.
  const store = await createTileStore(`stage-${kind}`, kind === 'psd' ? 0 : 16 * 1048576);
  const drawn = (id: string, seed: number): Layer => ({
    id, name: id, visible: true, opacity: 1, blend: 'normal',
    tiles: new Map(Array.from({ length: 12 }, (_, index) => {
      const tile = Uint8Array.from({ length: 256 * 256 * 4 }, (_, at) => (at % 4 === 3 ? 255 : (at * seed + index * 31) % 251));
      return [`${index % 4},${Math.floor(index / 4)}`, tile];
    }))
  });
  const nodes = [drawn('a', 7), drawn('b', 13)];
  const read = async (tile: TileData) => tile as Uint8Array;
  const runtime = { allocateId: () => crypto.randomUUID(), save: { tileStore: store }, view: { size: { width: 100, height: 100 } } };
  const { layers } = kind === 'psd'
    ? await stagePsd(runtime as unknown as Parameters<typeof stagePsd>[0], await writePsdFile(nodes, read))
    : await stagePaint(runtime as unknown as Parameters<typeof stagePaint>[0], await writePaintFile(snapshotDocument(nodes, 'a', defaultCamera()), read));
  await store.flush();
  // The tiles of a Paint file are compressed as storage keeps them, and are not compressed again.
  expect(store.stats()).toMatchObject({ reads: 0, ...(kind === 'paint' && { writes: 24, compressions: 0 }) });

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
  expect(shown.stats().builtPages).toBe(0);
  for (const [index, page] of pages.entries()) {
    expect(found[index]).toEqual(await anew.pagePixels(page));
  }

  expect(anew.stats().builtPages).toBeGreaterThan(0);
  await store.close();
});

it('saves a Paint file it has just opened without compressing a tile, and writes the same file', async () => {
  const store = await createTileStore('save-opened', 0);
  const pixels = (seed: number) => Uint8Array.from({ length: 256 * 256 * 4 }, (_, at) => (at % 4 === 3 ? 255 : (at * seed) % 251));
  const shared = pixels(3);
  const dot = new Uint8Array(256 * 256 * 4);
  dot.fill(200, 0, 4);
  // More tiles than are read at once, some of them shared, and one too small to be compressed at all.
  const layers = ['a', 'b'].map((id, layer): Layer => ({
    id, name: id, visible: true, opacity: 1, blend: 'normal',
    tiles: new Map(Array.from({ length: 20 }, (_, index) => [`${index},0`, index === 1 ? packTile(dot) : index % 5 ? pixels(5 + layer * 20 + index) : shared]))
  }));
  const file = await writePaintFile(snapshotDocument(layers, 'a', defaultCamera()), async (tile) => tile as Uint8Array);
  const document = createDocument({ paged: true });
  const posted: { blob: Blob }[] = [];
  const runtime = {
    allocateId: () => crypto.randomUUID(), document, save: { tileStore: store }, transactions: { interrupt: async () => {} },
    post: (event: { blob: Blob }) => posted.push(event), view: { camera: defaultCamera(), size: { width: 100, height: 100 } }
  };
  const opened = await stagePaint(runtime as unknown as Parameters<typeof stagePaint>[0], file);
  await store.flush();
  document.replace(opened.layers, opened.activeId);

  // Counted here, for a file written without the storage's own bytes would not count what it compresses.
  const compress = vi.spyOn(globalThis, 'CompressionStream');
  await download(runtime as unknown as Parameters<typeof download>[0], { type: 'download' });

  expect(compress).not.toHaveBeenCalled();
  compress.mockRestore();
  expect(store.stats()).toMatchObject({ compressions: 0, missingTiles: 0 });
  // What reading and compressing every tile would write.
  const plain = await writePaintFile(snapshot(runtime), store.read);
  expect(Buffer.compare(await bytesOf(posted[0]!.blob), await bytesOf(plain))).toBe(0);
  await store.close();
});

async function bytesOf(blob: Blob) {
  return Buffer.from(await blob.arrayBuffer());
}
