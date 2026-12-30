import { isWorkerShutdown } from '@taperpaint/solid-gpu/worker/workerProtocol';
import { createPaintWorkerInput, type PaintWorkerOutput } from './sharedPaintSamples';
import { createShapeSender } from './sharedShapes';
import { createStudioRuntime } from './studioRuntime';

const withoutKnownShapes = createShapeSender();

/**
 * Runs the Studio engine with the OffscreenCanvas supplied by `init`. The runtime closes the worker after saving
 * on `dispose`. On `workerShutdown` it releases GPU and storage resources within the transport's grace period.
 */
const runtime = createStudioRuntime((event) => {
  const output: PaintWorkerOutput = event.payload.type === 'ready' && input.sampleBufferAdopted
    ? { ...event, sampleBufferAdopted: true }
    : withoutKnownShapes(event);
  self.postMessage(output);
}, () => self.close());
const input = createPaintWorkerInput(runtime);

self.onmessage = ({ data }: MessageEvent<unknown>) => {
  if (isWorkerShutdown(data)) {
    runtime.terminate();
    return;
  }

  try {
    input.receive(data);
  } catch (error) {
    void runtime.terminate().finally(() => self.close());
    throw error;
  }
};
