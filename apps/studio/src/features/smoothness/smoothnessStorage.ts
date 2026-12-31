import { idbRequest } from '@taperpaint/core/idbRequest';
import type { SlowMoment, SmoothnessSession } from './createSmoothnessLog';

/** Keeps what was slow on this device in IndexedDB, the latest of it: nothing here is ever sent anywhere. */
export function createSmoothnessStorage(name = 'taper-smoothness') {
  return {
    /** Puts `session` in place of what there was of it, and adds `moments`. Takes the oldest away where there are too many. */
    async write(session: SmoothnessSession, moments: readonly SlowMoment[]): Promise<void> {
      const database = await open();
      try {
        const transaction = database.transaction(['sessions', 'moments'], 'readwrite');
        const [sessions, kept] = [transaction.objectStore('sessions'), transaction.objectStore('moments')];
        const done = new Promise<void>((resolve, reject) => {
          transaction.oncomplete = () => resolve();
          transaction.onabort = transaction.onerror = () => reject(transaction.error);
        });
        sessions.put(session);
        moments.forEach((moment) => kept.add(moment));
        await Promise.all([trim(sessions, mostSessions), trim(kept, mostMoments)]);
        await done;
      } finally {
        database.close();
      }
    },
    /** Everything kept, the oldest first. */
    async read(): Promise<{ sessions: SmoothnessSession[]; moments: SlowMoment[] }> {
      const database = await open();
      try {
        const transaction = database.transaction(['sessions', 'moments']);
        const [sessions, moments] = await Promise.all([
          idbRequest<SmoothnessSession[]>(transaction.objectStore('sessions').getAll()), idbRequest<SlowMoment[]>(transaction.objectStore('moments').getAll())
        ]);
        return { sessions, moments };
      } finally {
        database.close();
      }
    },
    async clear(): Promise<void> {
      await idbRequest(indexedDB.deleteDatabase(name));
    }
  };

  function open() {
    const opening = indexedDB.open(name, 1);
    opening.onupgradeneeded = () => {
      // Their keys grow with time.
      opening.result.createObjectStore('sessions', { keyPath: 'started' });
      opening.result.createObjectStore('moments', { autoIncrement: true });
    };
    return idbRequest(opening);
  }
}

async function trim(store: IDBObjectStore, most: number) {
  const count = await idbRequest(store.count());
  if (count > most) {
    const keys = await idbRequest(store.getAllKeys(undefined, count - most));
    keys.forEach((key) => store.delete(key));
  }
}

const mostSessions = 200;
const mostMoments = 3000;
