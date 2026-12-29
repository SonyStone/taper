import { idbRequest } from '@taperpaint/core/idbRequest';
import type { CatalogueEntry, CatalogueFont } from './fontCatalogue';

/** A family kept on this device. */
export type StoredFamily = { name: string } & (
  /** Chosen from the user's files, or taken from the fonts of the computer. `file` names the bytes; see `readFile`. */
  | { source: 'file' | 'computer'; faces: StoredFace[] }
  | { source: 'catalogue'; font: CatalogueFont }
);

export type StoredFace = { file: string; index: number; weight: [least: number, most: number]; italic: boolean; postScript: string };

/**
 * Keeps fonts in IndexedDB: the families, their files, and what was read of the catalogue. A device that cannot keep
 * them says so through `onError`, and has them until the page closes. Nothing is opened before it is needed.
 */
export function openFontStorage(name: string, onError: (cause: unknown) => void) {
  let opening: Promise<IDBDatabase | undefined> | undefined;
  const opened = () => (opening ??= open(name).catch((cause: unknown) => {
    onError(cause);
    return undefined;
  }));
  const unkept = new Map<string, unknown>();
  const key = (store: StoreName, id: string) => `${store}/${id}`;

  return {
    families: async (): Promise<StoredFamily[]> => {
      const database = await opened();
      const kept = database ? await idbRequest<StoredFamily[]>(database.transaction('families').objectStore('families').getAll()) : [];
      return [...kept, ...[...unkept].filter(([id]) => id.startsWith('families/')).map(([, value]) => value as StoredFamily)];
    },
    putFamily: (family: StoredFamily) => put('families', family.name, family),
    /** Removes a family and `files`, those that no other one uses. */
    async removeFamily(family: string, files: readonly string[]) {
      unkept.delete(key('families', family));
      files.forEach((file) => unkept.delete(key('files', file)));
      const database = await opened();
      if (database) {
        const transaction = database.transaction(['families', 'files'], 'readwrite');
        transaction.objectStore('families').delete(family);
        files.forEach((file) => transaction.objectStore('files').delete(file));
        await completion(transaction);
      }
    },
    readFile: (id: string) => get<Uint8Array<ArrayBuffer>>('files', id),
    putFile: (id: string, bytes: Uint8Array<ArrayBuffer>) => put('files', id, bytes),
    /** The list of the catalogue as it was last read. */
    readList: () => get<CatalogueEntry[]>('catalogue', 'list'),
    putList: (list: readonly CatalogueEntry[]) => put('catalogue', 'list', list),
    /** Where the files of a font of the catalogue are; fonts that stood in for others are known by it too. */
    readFont: (id: string) => get<CatalogueFont>('catalogue', `font/${id}`),
    putFont: (font: CatalogueFont) => put('catalogue', `font/${font.id}`, font),
    async close() {
      (await opening)?.close();
    }
  };

  async function get<T>(store: StoreName, id: string): Promise<T | undefined> {
    const database = await opened();
    return (unkept.get(key(store, id)) as T | undefined) ??
      (database && (await idbRequest<T | undefined>(database.transaction(store).objectStore(store).get(id))));
  }

  /** Never rejects: what cannot be kept, such as a font there is no room for, stays until the page closes. */
  async function put(store: StoreName, id: string, value: unknown) {
    const database = await opened();
    try {
      if (!database) {
        unkept.set(key(store, id), value);
        return;
      }

      const transaction = database.transaction(store, 'readwrite');
      transaction.objectStore(store).put(value, id);
      await completion(transaction);
      unkept.delete(key(store, id));
    } catch (cause) {
      unkept.set(key(store, id), value);
      onError(cause);
    }
  }
}

export type FontStorage = ReturnType<typeof openFontStorage>;

type StoreName = 'families' | 'files' | 'catalogue';

async function open(name: string): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    throw new Error('IndexedDB is unavailable.');
  }

  const opening = indexedDB.open(name, 1);
  opening.onupgradeneeded = () => {
    for (const store of ['families', 'files', 'catalogue'] satisfies StoreName[]) {
      opening.result.createObjectStore(store);
    }
  };
  const database = await idbRequest<IDBDatabase>(opening);
  // Another tab upgrading the schema must not wait for this one.
  database.onversionchange = () => database.close();
  return database;
}

function completion(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error('The browser gave up on storing it.'));
  });
}
