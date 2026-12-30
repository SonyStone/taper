import { checkpointTiles, openTileDatabase, readShapes } from './tileStore';
import { idbRequest } from './idbRequest';
import { lockStorage } from './storageLock';

/**
 * Copies the saved drawing in storage `from` to the new storage `to`: its last checkpoint and view, not its undo history
 * or its link to a folder. Reads one consistent state while an engine may go on drawing in `from`. Throws, leaving no
 * copy behind, when nothing is saved there, or when some of its tiles are only in the folder it is kept in.
 */
export async function copyStoredDrawing(from: string, to: string): Promise<void> {
  const source = await openTileDatabase(from);
  try {
    const reading = source.transaction(['documents', 'tiles']);
    const documents = reading.objectStore('documents');
    const tiles = reading.objectStore('tiles');
    // Asked for together, so that the transaction stays open and all answers are of one moment.
    const [current, view, shapes, keys] = await Promise.all([
      idbRequest<unknown>(documents.get('current')),
      idbRequest<unknown>(documents.get('view')),
      readShapes(documents),
      idbRequest(tiles.getAllKeys())
    ]);
    if (current === undefined) {
      throw new Error('This drawing is not saved yet.');
    }

    const stored = new Set(keys.map(String));
    const needed = [...new Set(checkpointTiles(current))];
    if (needed.some((id) => !stored.has(id))) {
      throw new Error('This drawing is kept in a folder. Stop keeping it there before copying it.');
    }

    const target = await openTileDatabase(to);
    try {
      for (let start = 0; start < needed.length; start += copiedAtOnce) {
        const ids = needed.slice(start, start + copiedAtOnce);
        const batch = source.transaction('tiles').objectStore('tiles');
        const values = await Promise.all(ids.map((id) => idbRequest<unknown>(batch.get(id))));
        if (values.some((value) => value === undefined)) {
          throw new Error('The drawing changed while it was copied. Try again.');
        }

        await write(target, 'tiles', ids.map((id, index) => [id, values[index]]));
      }

      // Last, so that a copy cut short is no drawing.
      await write(target, 'documents', [...shapes, ['current', current], ...(view === undefined ? [] : [['view', view] as const])]);
    } finally {
      target.close();
    }
  } catch (error) {
    await idbRequest(indexedDB.deleteDatabase(to));
    throw error;
  } finally {
    source.close();
  }
}

/**
 * Deletes the drawing in storage `name` for good. Waits for an engine that is closing it, and throws when one keeps it
 * open, such as in another tab.
 */
export async function deleteStoredDrawing(name: string, waitMs = 5000): Promise<void> {
  const lock = await lockStorage(name, { waitMs, onLost() {} });
  if (!lock) {
    throw new Error('This drawing is open in another tab. Close it there first.');
  }

  try {
    await idbRequest(indexedDB.deleteDatabase(name));
  } finally {
    lock.release();
  }
}

/** Tiles in one batch: up to 64 of them, each at most 256 KB. */
const copiedAtOnce = 64;

function write(db: IDBDatabase, store: string, entries: readonly (readonly [string | number, unknown])[]) {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    for (const [key, value] of entries) {
      tx.objectStore(store).put(value, key);
    }

    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Copying the drawing failed.'));
  });
}
