import { createOperationCommand, documentOperations } from '@taperpaint/core/operations/document';
import type { ViewSize } from '@taperpaint/core/camera';
import { openHarnessEngine } from './openHarnessEngine';
import { createPaintEvents } from './paintEvents';

/** Starts an engine in a worker with an empty drawing of its own, `view` large, to open files in and look at. */
export async function openEmptyEngine(view: ViewSize) {
  const events = createPaintEvents();
  const ready = events.wait('ready');
  const state = { opening: false };
  const engine = openHarnessEngine('worker', { size: view, dpr: 1, debugBridge: true, storageName: `harness-${crypto.randomUUID()}` }, (event) => {
    if (event.type === 'opening') {
      state.opening = event.shown;
    }

    events.receive(event);
  });
  await ready;
  return {
    canvas: engine.canvas,
    events,
    send: engine.send,
    get opening() {
      return state.opening;
    },
    async open(file: Blob) {
      const done = events.wait('operated', ({ requestId }) => requestId === 'file');
      engine.send(createOperationCommand({ id: documentOperations.import.id, params: { file } }, 'file'));
      const { result } = await done;
      if (!result.ok || result.value.status !== 'committed') {
        throw new Error(`The file did not open: ${JSON.stringify(result)}.`);
      }
    },
    async settle() {
      const requestId = crypto.randomUUID();
      const done = events.wait('debug-probed', (event) => event.requestId === requestId);
      engine.send({ type: 'debug-probe', requestId, probe: { kind: 'settle', persisted: false } });
      await done;
    },
    async close() {
      const done = events.wait('disposed');
      engine.send({ type: 'dispose' });
      await done;
      engine.close();
    }
  };
}
