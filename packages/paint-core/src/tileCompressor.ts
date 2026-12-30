import { compressTile } from './tileCodec';

/** What the workers of {@link createTileCompressor} are sent, and answer with the tiles in the same order. */
export type CompressionRequest = { id: number; tiles: readonly Uint8Array[] };
export type CompressionReply = { id: number; stored: Uint8Array[] };

/**
 * Compresses tiles for storage (`compressTile`). Many at once, as when a large document is opened, are shared out among
 * workers, which start with the first such lot and end after a while without one; a few are compressed here. A lot that
 * a worker fails to compress is compressed here as well. Without workers, as in Node, everything is.
 */
export function createTileCompressor({
  threads = Math.min(maxThreads, (globalThis.navigator?.hardwareConcurrency ?? 1) - 2),
  createWorker = typeof Worker === 'undefined'
    ? undefined
    : () => new Worker(new URL('./tileCompression.worker.ts', import.meta.url), { type: 'module' })
}: { threads?: number; createWorker?: (() => Pick<Worker, 'postMessage' | 'terminate' | 'addEventListener'>) | undefined } = {}) {
  let workers: Pick<Worker, 'postMessage' | 'terminate' | 'addEventListener'>[] = [];
  const waiting = new Map<number, { resolve: (stored: Uint8Array[]) => void; reject: (cause: unknown) => void }>();
  let nextId = 0;
  let idle: ReturnType<typeof setTimeout> | undefined;

  return {
    /** The stored bytes of `tiles`, in their order. */
    async compress(tiles: readonly Uint8Array[]): Promise<Uint8Array[]> {
      if (!createWorker || threads < 2 || tiles.length < threads * leastPerThread) {
        return inline(tiles);
      }

      clearTimeout(idle);
      start(createWorker);
      const share = Math.ceil(tiles.length / threads);
      const lots = workers.map((worker, index) => {
        const lot = tiles.slice(index * share, (index + 1) * share);
        return compressIn(worker, lot).catch(() => inline(lot));
      });
      try {
        return (await Promise.all(lots)).flat();
      } finally {
        if (!waiting.size) {
          clearTimeout(idle);
          idle = setTimeout(stop, idleMs);
        }
      }
    },
    /** Ends the workers. Tiles they have are compressed here. */
    close: stop
  };

  function start(create: NonNullable<typeof createWorker>) {
    while (workers.length < threads) {
      const worker = create();
      worker.addEventListener('message', ({ data: { id, stored } }: MessageEvent<CompressionReply>) => {
        waiting.get(id)?.resolve(stored);
        waiting.delete(id);
      });
      worker.addEventListener('error', stop);
      workers.push(worker);
    }
  }

  function stop() {
    clearTimeout(idle);
    workers.forEach((worker) => worker.terminate());
    workers = [];
    for (const { reject } of waiting.values()) {
      reject(new Error('The compression of tiles was stopped.'));
    }

    waiting.clear();
  }

  function compressIn(worker: (typeof workers)[number], tiles: readonly Uint8Array[]) {
    return new Promise<Uint8Array[]>((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      worker.postMessage({ id, tiles } satisfies CompressionRequest);
    });
  }
}

/** Compresses tiles on this thread a few at a time, in order. */
async function inline(tiles: readonly Uint8Array[]): Promise<Uint8Array[]> {
  const stored: Uint8Array[] = [];
  for (let start = 0; start < tiles.length; start += atOnce) {
    stored.push(...(await Promise.all(tiles.slice(start, start + atOnce).map(compressTile))));
  }

  return stored;
}

/** Tiles compressed at once on this thread. */
const atOnce = 16;

/** More threads would mostly wait for the database. */
const maxThreads = 6;

/** Fewer tiles than this for each thread are compressed as fast here as they are sent there and back. */
const leastPerThread = 2;

/** How long the workers stay without anything to do, in milliseconds. */
const idleMs = 5000;
