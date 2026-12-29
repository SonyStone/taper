import type { DivideReply, DivideRequest } from './createDivider';
import { divideHere } from './divideHere';

/** Finds areas for `createDivider`. */
self.addEventListener('message', ({ data: { id, lines, gap } }: MessageEvent<DivideRequest>) => {
  divideHere(lines, gap).then(
    (map) => self.postMessage({ id, map } satisfies DivideReply),
    (cause: unknown) => self.postMessage({ id, error: cause instanceof Error ? cause.message : String(cause) } satisfies DivideReply)
  );
});
