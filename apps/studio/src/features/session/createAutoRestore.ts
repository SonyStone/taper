import { createEventListener } from '@solid-primitives/event-listener';
import { onCleanup } from 'solid-js';
import type { PaintError } from '../../shared/errors';
import { drawingSource, type SessionErrors } from './createSessionErrors';

/**
 * Restarts the renderer after a GPU loss, once the engine has finished pausing and the page is visible. Other errors
 * reported meanwhile do not matter; dismissal, a stopped engine and disposal cancel the retry. Repeated losses within
 * 30 seconds stay for manual recovery.
 */
export function createAutoRestore(errors: SessionErrors, recover: () => void) {
  let restoredAt = -Infinity;
  let disposed = false;

  createEventListener(document, 'visibilitychange', retry);
  onCleanup(() => {
    disposed = true;
  });

  return { report, restoreRenderer };

  /** Reports to `errors`, and looks after a lost GPU. */
  function report(error: PaintError, source?: string) {
    errors.report(error, source);
    if (isLost(error)) {
      // The transport reports the error before it pauses the session. Whether it still stands is checked afterwards.
      queueMicrotask(retry);
    }
  }

  function retry() {
    if (disposed || document.visibilityState !== 'visible') {
      return;
    }

    if (!errors.stands(isLost) || performance.now() - restoredAt < retryWindowMs) {
      return;
    }

    restoredAt = performance.now();
    restoreRenderer();
  }

  /** Manual recovery bypasses the automatic retry window. */
  function restoreRenderer() {
    errors.clear(drawingSource);
    recover();
  }
}

function isLost(error: PaintError) {
  return error.kind === 'gpu' && error.code === 'lost';
}

const retryWindowMs = 30_000;
