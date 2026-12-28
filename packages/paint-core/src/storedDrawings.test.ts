import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { defaultCamera } from './camera';
import { createDocument, TILE_BYTES } from './document';
import { snapshotDocument } from './storage';
import { copyStoredDrawing, deleteStoredDrawing } from './storedDrawings';
import { createTileStore } from './tileStore';
import { unpackTile } from './tilePixels';

afterEach(() => vi.unstubAllGlobals());

/** Saves a drawing of `count` tiles in storage `name`; returns its open store. */
async function saved(name: string, count = 3) {
  const store = await createTileStore(name);
  const doc = createDocument({ paged: true });
  doc.commit(
    Array.from({ length: count }, (_, index) => ({
      layerId: doc.activeId,
      key: `${index},0`,
      before: undefined,
      after: new Uint8Array(TILE_BYTES).fill((index % 250) + 1)
    }))
  );
  doc.persist(store.capture);
  await store.save(snapshotDocument(doc.nodes, doc.activeId, { ...defaultCamera(), x: 7 }));
  return store;
}

const databases = async () => (await indexedDB.databases()).map(({ name }) => name);

it('copies a drawing with all of its tiles, more than go in one batch, and leaves the original apart', async () => {
  const store = await saved('original', 150);
  await store.saveView({ ...defaultCamera(), x: 42 });
  await copyStoredDrawing('original', 'copy');
  await store.close();
  await deleteStoredDrawing('original');
  expect(await databases()).not.toContain('original');

  const copy = await createTileStore('copy');
  const loaded = (await copy.load())!;
  expect(loaded.camera.x).toBe(42);
  expect(loaded.layers[0]!.tiles.size).toBe(150);
  expect(unpackTile(await copy.read(loaded.layers[0]!.tiles.get('149,0')!))[0]).toBe(150);
  expect(copy.stats().missingTiles).toBe(0);
  await copy.close();
});

it('leaves no copy of a drawing that is not saved or misses tiles', async () => {
  await expect(copyStoredDrawing('nothing', 'copy-of-nothing')).rejects.toThrow('not saved yet');
  const store = await saved('in-folder');
  await store.close();
  const opening = indexedDB.open('in-folder');
  const db = await new Promise<IDBDatabase>((resolve) => (opening.onsuccess = () => resolve(opening.result)));
  await new Promise<void>((resolve) => {
    const tx = db.transaction('tiles', 'readwrite');
    tx.objectStore('tiles').clear();
    tx.oncomplete = () => resolve();
  });
  db.close();
  await expect(copyStoredDrawing('in-folder', 'copy-of-folder')).rejects.toThrow('kept in a folder');
  expect(await databases()).toEqual(expect.not.arrayContaining(['copy-of-nothing', 'copy-of-folder']));
});

it('does not delete a drawing that another tab keeps open', async () => {
  const store = await saved('busy');
  await store.close();
  vi.stubGlobal('navigator', {
    locks: { request: (_name: string, { signal }: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))) }
  });
  await expect(deleteStoredDrawing('busy', 5)).rejects.toThrow('open in another tab');
  expect(await databases()).toContain('busy');
});
