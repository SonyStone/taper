import { idbRequest } from '@taperpaint/core/idbRequest';

/** A drawing kept on this device, as the gallery lists it. Its pixels are in the storage its `id` names. */
export type GalleryEntry = {
  /** The storage name of the drawing; see `lockStorage`. */
  id: string;
  /** Given by the user or by the file the drawing was opened from; absent until then. */
  name?: string;
  /** When it was made and last changed, in milliseconds since the epoch. */
  created: number;
  modified: number;
  /** A small picture of all of it; absent while it has no paint or none was made yet. */
  picture?: Blob;
};

/** The storage of the one drawing there was before the gallery, which is its first entry. */
export const firstDrawing = 'paint-studio';

/**
 * Opens the list of the device's drawings. Other tabs that change it are told, and `onChange` runs when one did. The
 * very first time it lists the drawing from before the gallery.
 */
export async function openGalleryIndex(name = 'paint-gallery') {
  const opening = indexedDB.open(name, 1);
  opening.onupgradeneeded = () => {
    const now = Date.now();
    const entries = opening.result.createObjectStore(storeName, { keyPath: 'id' });
    entries.put({ id: firstDrawing, created: now, modified: now } satisfies GalleryEntry);
  };
  const db = await idbRequest(opening);
  const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(name);
  const transact = <T>(mode: IDBTransactionMode, run: (entries: IDBObjectStore) => Promise<T> | T) =>
    new Promise<T>((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const result = Promise.resolve(run(tx.objectStore(storeName)));
      result.catch(reject);
      tx.oncomplete = () => {
        if (mode === 'readwrite') {
          channel?.postMessage('changed');
        }

        resolve(result);
      };
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('The list of drawings could not be saved.'));
    });

  return {
    list: () => transact('readonly', (entries) => idbRequest<GalleryEntry[]>(entries.getAll())),
    /** Adds `entry`, which must be new. */
    add: (entry: GalleryEntry) =>
      transact('readwrite', (entries) => {
        entries.add(entry);
      }),
    /** Changes entry `id`; one that another tab removed stays removed. */
    update: (id: string, patch: Partial<Omit<GalleryEntry, 'id'>>) =>
      transact('readwrite', async (entries) => {
        const entry = await idbRequest<GalleryEntry | undefined>(entries.get(id));
        if (entry) {
          entries.put({ ...entry, ...patch });
        }
      }),
    remove: (id: string) =>
      transact('readwrite', (entries) => {
        entries.delete(id);
      }),
    /** Calls `changed` after another tab changed the list; returns a function that stops it. */
    watch(changed: () => void) {
      channel?.addEventListener('message', changed);
      return () => channel?.removeEventListener('message', changed);
    }
  };
}

/** The list of drawings in the browser; see {@link openGalleryIndex}. */
export type GalleryIndex = Awaited<ReturnType<typeof openGalleryIndex>>;

const storeName = 'drawings';
