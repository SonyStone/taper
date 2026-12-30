import { loadTracer, type Tracer } from '@taperpaint/geometry';
import type { TraceReply, TraceRequest } from './openTracer';

let tracer: Promise<Tracer> | undefined;

/** Makes shapes of one picture for `openTracer`. */
self.addEventListener('message', ({ data }: MessageEvent<TraceRequest>) => {
  answer(data).then(
    (reply) => self.postMessage(reply),
    (cause: unknown) => self.postMessage({ error: cause instanceof Error ? cause.message : String(cause) } satisfies TraceReply)
  );
});

async function answer(request: TraceRequest): Promise<TraceReply> {
  if ('pixels' in request) {
    tracer = loadTracer(request.pixels, request.width, request.height);
    return { darkness: (await tracer).darkness };
  }

  const { areas, lines } = await tracer!;
  return { shapes: request.kind === 'lines' ? lines(request.value) : areas(request.value) };
}
