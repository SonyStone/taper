import { onCleanup } from 'solid-js';
import type { Divide } from './divideHere';
import type { AreaMap, DividingLine } from './divideLines';

/**
 * Finds the areas between lines on a thread of its own, so that a drawing of thousands of curves does not hold up the
 * page. The thread starts with the first call and ends with the owner this is called under, when calls under way fail.
 */
export function createDivider(createWorker = () => new Worker(new URL('./divide.worker.ts', import.meta.url), { type: 'module' })): Divide {
  const waiting = new Map<number, { resolve: (map: AreaMap) => void; reject: (cause: Error) => void }>();
  let worker: Worker | undefined;
  let last = 0;

  const stop = (reason: string) => {
    worker?.terminate();
    worker = undefined;
    waiting.forEach(({ reject }) => reject(new Error(reason)));
    waiting.clear();
  };
  onCleanup(() => stop('The editor was closed.'));

  const start = () => {
    const started = createWorker();
    started.addEventListener('message', ({ data }: MessageEvent<DivideReply>) => {
      const call = waiting.get(data.id);
      waiting.delete(data.id);
      if ('map' in data) {
        call?.resolve(data.map);
      } else {
        call?.reject(new Error(data.error));
      }
    });
    // The next call tries with another one.
    started.addEventListener('error', ({ message }) => stop(message || 'The thread that finds areas failed.'));
    return started;
  };

  return (lines, gap) => new Promise((resolve, reject) => {
    worker ??= start();
    const id = ++last;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, lines, gap } satisfies DivideRequest);
  });
}

export type DivideRequest = { id: number; lines: readonly DividingLine[]; gap: number };
export type DivideReply = { id: number; map: AreaMap } | { id: number; error: string };
