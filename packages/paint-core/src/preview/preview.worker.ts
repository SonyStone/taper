import type { PreviewPacket, PreviewReply } from './protocol';
import { createPreviewRuntime } from './runtime';

const runtime = createPreviewRuntime();
let resident = new Map<number, Uint8Array>();
let pending = Promise.resolve();
self.onmessage = (event: MessageEvent<PreviewPacket>) => {
  pending = pending.then(async () => {
    const job = event.data;
    if (job.settings) {
      const used = new Map<number, Uint8Array>();
      for (const [id, bytes] of job.uploads ?? []) {
        resident.set(id, bytes);
      }
      job.configuration = JSON.parse(job.settings, (_key, value) => {
        if (value && typeof value === 'object' && 'previewBuffer' in value) {
          const bytes = resident.get(value.previewBuffer)!;
          used.set(value.previewBuffer, bytes);
          return bytes;
        }
        return value;
      });
      resident = used;
    }
    const reply = await runtime.run(job);
    const copy = job.store && reply.type === 'image' ? copyOf(reply.bitmap) : undefined;
    self.postMessage(reply, { transfer: reply.type === 'image' ? [reply.bitmap] : [] });
    if (job.store && copy) {
      try {
        // Here and not on the page, where browsers make files only in idle time: 4 seconds each on a tablet.
        const file = await copy.convertToBlob({ type: 'image/png' });
        self.postMessage({ type: 'file', ...job.store, file } satisfies PreviewReply);
      } catch (error) {
        console.warn('Could not make a file of a brush thumbnail:', error);
      }
    }
  });
};

function copyOf(bitmap: ImageBitmap) {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  return canvas;
}
