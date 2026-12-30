import type { TracedShape } from '@taperpaint/geometry';
import type { TracePicture } from './traceEdit';

/**
 * Makes shapes of one picture on a thread of its own, which takes a few hundred megabytes for a large one, until it is closed.
 * One request is under way at a time: the next waits for its reply.
 */
export function openTracer({ pixels, width, height }: TracePicture, createWorker = () => new Worker(new URL('./trace.worker.ts', import.meta.url), { type: 'module' })) {
  const worker = createWorker();
  let waiting: { resolve: (reply: TraceReply) => void; reject: (cause: Error) => void } | undefined;
  let failure: Error | undefined;
  const fail = (cause: Error) => {
    failure = cause;
    waiting?.reject(cause);
  };
  worker.addEventListener('message', ({ data }: MessageEvent<TraceReply>) => waiting?.resolve(data));
  worker.addEventListener('error', ({ message }) => fail(new Error(message || 'The thread that makes shapes failed.')));

  async function ask(request: TraceRequest, transfer: Transferable[] = []): Promise<TraceReply> {
    if (failure) {
      throw failure;
    }

    const reply = await new Promise<TraceReply>((resolve, reject) => {
      waiting = { resolve, reject };
      worker.postMessage(request, transfer);
    });
    if ('error' in reply) {
      throw new Error(reply.error);
    }

    return reply;
  }

  const opened = ask({ pixels, width, height }, [pixels.buffer]);
  // Who asks for shapes hears of it.
  opened.catch(() => {});
  return {
    /** How dark ink is in this picture, from 1 to 255; see `loadTracer`. */
    darkness: opened.then((reply) => ('darkness' in reply ? reply.darkness : 128)),
    /** Areas in a detail or lines darker than a value; see `loadTracer`. */
    async trace(kind: 'areas' | 'lines', value: number): Promise<readonly TracedShape[]> {
      await opened;
      const reply = await ask({ kind, value });
      return 'shapes' in reply ? reply.shapes : [];
    },
    /** Ends the thread, whatever it does. */
    close() {
      fail(new Error('The picture was closed.'));
      worker.terminate();
    }
  };
}

export type PictureTracer = ReturnType<typeof openTracer>;

export type TraceRequest = Pick<TracePicture, 'pixels' | 'width' | 'height'> | { kind: 'areas' | 'lines'; value: number };
export type TraceReply = { darkness: number } | { shapes: TracedShape[] } | { error: string };
