import { idbRequest } from '@taperpaint/core/idbRequest';
import { artSchema, type LineArt } from '@taperpaint/core/vectorArt';

/** Keeps the drawings for lines that were made on this device in IndexedDB, all as one record. */
export function createArtStorage(name = 'paint-line-art') {
  return {
    /** Those that were kept, without any that this version cannot read. */
    async read(): Promise<LineArt[]> {
      const database = await open();
      try {
        const stored = await idbRequest<unknown>(database.transaction(store).objectStore(store).get(store));
        return Array.isArray(stored) ? stored.flatMap((art) => artSchema.safeParse(art).data ?? []) : [];
      } finally {
        database.close();
      }
    },
    /** Keeps `all` in place of what there was. */
    async write(all: readonly LineArt[]): Promise<void> {
      const database = await open();
      try {
        await idbRequest(database.transaction(store, 'readwrite').objectStore(store).put(all, store));
      } finally {
        database.close();
      }
    }
  };

  function open() {
    const opening = indexedDB.open(name, 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(store);
    return idbRequest(opening);
  }
}

export type ArtStorage = ReturnType<typeof createArtStorage>;

const store = 'art';
