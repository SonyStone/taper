import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { defaultCamera } from './camera';
import { createDocument, TILE_BYTES, type DocumentNode } from './document';
import type { PictureFile, SmartContents } from './smartObject';
import { restoreDocument, snapshotDocument } from './storage';
import { copyStoredDrawing } from './storedDrawings';
import { createTileStore } from './tileStore';
import type { VectorShape } from './vectorShapes';

afterEach(() => vi.restoreAllMocks());

const mark = (id: string, width = 10): VectorShape => ({ id, geometry: { kind: 'rect', width, height: 10 }, matrix: [1, 0, 0, 1, 0, 0] });
const marks = (count: number) => Array.from({ length: count }, (_, index) => mark(`mark-${index}`));

/** A drawing whose layer has `shapes`, to change and to save. */
function drawing(shapes: readonly VectorShape[]) {
  const document = createDocument({ paged: true });
  const draw = (next: readonly VectorShape[]) => document.commit([], undefined, { layerId: document.activeId, shapes: next });
  draw(shapes);
  return { document, draw, snapshot: () => snapshotDocument(document.nodes, document.activeId, defaultCamera()) };
}

/** Counts the shapes written and removed from now on. */
function countRecords() {
  const put = vi.spyOn(IDBObjectStore.prototype, 'put');
  const remove = vi.spyOn(IDBObjectStore.prototype, 'delete');
  return () => {
    const count = {
      written: put.mock.calls.filter(([, key]) => typeof key === 'number').length,
      removed: remove.mock.calls.filter(([key]) => typeof key === 'number').length
    };
    put.mockClear();
    remove.mockClear();
    return count;
  };
}

it('writes only the shapes that are new and removes those that are gone, also in another session', async () => {
  const { document, draw, snapshot } = drawing(marks(500));
  const store = await createTileStore('few-writes');
  const counted = countRecords();
  await store.save(snapshot());
  expect(counted()).toEqual({ written: 500, removed: 0 });

  const shapes = document.layers[0]!.shapes!;
  const changed = [...shapes.slice(0, 499), mark('mark-499', 20), mark('mark-500')];
  draw(changed);
  await store.save(snapshot());
  expect(counted()).toEqual({ written: 2, removed: 1 });

  document.undo();
  await store.save(snapshot());
  expect(counted()).toEqual({ written: 1, removed: 2 });
  await store.close();

  const reopened = await createTileStore('few-writes');
  const loaded = (await reopened.load())!;
  expect(loaded.layers[0]!.shapes).toEqual(marks(500));
  counted();
  const layers = [{ ...loaded.layers[0]!, shapes: [...loaded.layers[0]!.shapes!, mark('later')] }];
  await reopened.save(snapshotDocument(layers, loaded.activeId, defaultCamera()));
  expect(counted()).toEqual({ written: 1, removed: 0 });
  expect((await reopened.load())!.layers[0]!.shapes).toHaveLength(501);
  await reopened.close();
});

it('keeps what was saved when a save fails, and writes all that is missing with the next one', async () => {
  const { draw, snapshot } = drawing([mark('first')]);
  const store = await createTileStore('failed-save');
  await store.save(snapshot());
  draw([mark('second'), mark('third')]);

  const { transaction } = IDBDatabase.prototype;
  vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementationOnce(function (this: IDBDatabase, ...args) {
    const tx = transaction.apply(this, args);
    queueMicrotask(() => tx.abort());
    return tx;
  });
  await expect(store.save(snapshot())).rejects.toThrow();
  const other = await createTileStore('failed-save');
  expect((await other.load())!.layers[0]!.shapes).toEqual([mark('first')]);
  await other.close();

  await store.save(snapshot());
  expect((await store.load())!.layers[0]!.shapes).toEqual([mark('second'), mark('third')]);
  await store.close();
});

it('keeps the drawing that a line is made of with that line', async () => {
  const line: VectorShape = {
    id: 'line', matrix: [1, 0, 0, 1, 0, 0], geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 80, y: 0 }] }] },
    stroke: { color: '#ff0000', width: 8, art: { name: 'Bar', length: 1, repeats: { gap: 0.5 }, parts: [{ color: '#0000ff', contours: [[0, -0.5, 1, -0.5, 1, 0.5, 0, 0.5]] }] } }
  };
  const { document, draw, snapshot } = drawing([line]);
  const store = await createTileStore('line-art');
  await store.save(snapshot());
  const counted = countRecords();
  draw([...document.layers[0]!.shapes!, mark('beside')]);
  await store.save(snapshot());
  expect(counted()).toEqual({ written: 1, removed: 0 });
  await store.close();

  const reopened = await createTileStore('line-art');
  expect((await reopened.load())!.layers[0]!.shapes).toEqual([line, mark('beside')]);
  await reopened.close();
});

it('keeps the shapes of layers inside smart objects, open ones too', async () => {
  const { document } = drawing([mark('outside')]);
  const contents = (id: string): SmartContents => ({
    name: 'Photo', width: 400, height: 300, activeId: 'inner', linearBlending: true,
    nodes: [{ ...drawing([mark(id)]).document.layers[0]!, id: 'inner' }]
  });
  const save = (nodes: readonly DocumentNode[], pictures: ReadonlyMap<string, PictureFile>, opened: SmartContents) => snapshotDocument(
    nodes, document.activeId, defaultCamera(), {}, true, undefined, false, undefined, new Map(), pictures,
    [{ open: { name: 'Photo', width: 400, height: 300, layerId: document.activeId, camera: defaultCamera() }, contents: opened }]
  );
  const picture: PictureFile = { name: 'Photo.png', type: 'image/png', length: 3, pieces: [new Uint8Array(TILE_BYTES).fill(9)], contents: contents('inside') };
  const saved = save(document.nodes, new Map([['file', picture]]), contents('open'));
  const expected = restoreDocument(structuredClone(saved));
  const store = await createTileStore('nested-shapes');
  await store.save(saved);

  const loaded = (await store.load())!;
  const nested = (from: typeof expected) => [from.nodes, from.pictures?.get('file')?.contents?.nodes, from.opened?.[0]?.contents.nodes]
    .map((nodes) => nodes?.flatMap((node) => ('shapes' in node ? node.shapes!.map(({ id }) => id) : [])));
  expect(nested(expected)).toEqual([['outside'], ['inside'], ['open']]);
  expect(nested(loaded)).toEqual(nested(expected));

  const counted = countRecords();
  await store.save(save(loaded.nodes, loaded.pictures!, loaded.opened![0]!.contents));
  expect(counted()).toEqual({ written: 0, removed: 0 });
  await store.close();
});

it('opens a drawing saved with its shapes in one piece, and refuses one with a shape missing', async () => {
  const { snapshot } = drawing(marks(3));
  const name = 'whole-checkpoint';
  const store = await createTileStore(name);
  await store.save(snapshot());
  await change(name, (documents) => documents.put(snapshot(), 'current'));
  expect((await store.load())!.layers[0]!.shapes).toEqual(marks(3));

  await store.save(snapshot());
  await change(name, (documents) => documents.delete(IDBKeyRange.bound(0, Number.MAX_SAFE_INTEGER)));
  await expect(store.load()).rejects.toThrow('missing from the storage');
  await store.close();
});

it('is refused, not opened without its shapes, by a build that does not know their numbers', async () => {
  const { snapshot } = drawing(marks(2));
  const store = await createTileStore('older-build');
  await store.save(snapshot());
  await store.close();
  let current: unknown;
  await change('older-build', (documents) => {
    documents.get('current').onsuccess = ({ target }) => (current = (target as IDBRequest).result);
  });

  expect(() => restoreDocument(current)).toThrow();
});

it('copies a drawing with its shapes', async () => {
  const { snapshot } = drawing(marks(4));
  const store = await createTileStore('shapes-original');
  await store.save(snapshot());
  await store.close();
  await copyStoredDrawing('shapes-original', 'shapes-copy');

  const copy = await createTileStore('shapes-copy');
  expect((await copy.load())!.layers[0]!.shapes).toEqual(marks(4));
  await copy.close();
});

/** Changes the stored documents of drawing `name` behind its store. */
async function change(name: string, act: (documents: IDBObjectStore) => unknown) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('documents', 'readwrite');
    act(tx.objectStore('documents'));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
