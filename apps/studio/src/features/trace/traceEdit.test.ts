import type { DocumentEditContext } from '@taperpaint/core/composition/documentEdit';
import { createDocument, TILE_BYTES } from '@taperpaint/core/document';
import { emptySelection, polygonSelection } from '@taperpaint/core/selectionMask';
import { unpackTile } from '@taperpaint/core/tilePixels';
import { expect, it, vi } from 'vitest';
import { traceEdit, type TraceCommand, type TracePicture } from './traceEdit';

it('reads what is painted on the layer, and no more than that', async () => {
  const { document, run } = drawing();
  paint(document, '-1,0', (x, y) => (x >= 250 && y >= 10 && y < 20 ? [200, 0, 0, 255] : undefined));
  paint(document, '0,0', (x, y) => (x < 4 && y >= 10 && y < 20 ? [0, 50, 0, 100] : undefined));
  const picture = await run({ action: 'read' }) as TracePicture;
  expect(picture).toMatchObject({ left: -6, top: 10, width: 10, height: 10, scale: 1 });
  expect(pixel(picture, 5, 0)).toEqual([200, 0, 0, 255]);
  expect(pixel(picture, 6, 9)).toEqual([0, 50, 0, 100]);
});

it('reads the selected part, as much as each pixel is selected', async () => {
  const { document, run } = drawing(polygonSelection([[2, 2], [8, 2], [8, 6], [2, 6]].map(([x, y]) => ({ x: x!, y: y! }))));
  paint(document, '0,0', (x, y) => (x < 100 && y < 100 ? [0, 0, 255, 255] : undefined));
  expect(await run({ action: 'read' })).toMatchObject({ left: 2, top: 2, width: 6, height: 4 });
  const { run: elsewhere } = drawing(polygonSelection([[200, 200], [210, 200], [210, 210]].map(([x, y]) => ({ x: x!, y: y! }))), document);
  await expect(elsewhere({ action: 'read' })).rejects.toThrow('Nothing is painted here');
});

it('reads a large layer more coarsely, each pixel the mean of those it stands for', async () => {
  const { document, run } = drawing();
  // Two far corners: 5120 by 2560 pixels, so that one stands for two by two.
  paint(document, '0,0', (x, y) => (y === 0 ? [(x % 2) * 200, 0, 0, 255] : undefined));
  paint(document, '19,9', (x, y) => (x === 255 && y === 255 ? [0, 0, 0, 255] : undefined));
  const picture = await run({ action: 'read' }) as TracePicture;
  expect(picture).toMatchObject({ left: 0, top: 0, width: 2560, height: 1280, scale: 2 });
  expect(pixel(picture, 0, 0)).toEqual([50, 0, 0, 128]);
});

it('refuses layers without pixels, and shapes of a drawing that changed since', async () => {
  const { document, run } = drawing();
  await expect(run({ action: 'read' })).rejects.toThrow('Nothing is painted on this layer');
  await expect(run({ action: 'show', shapes: [] })).rejects.toThrow('The drawing changed');
  paint(document, '0,0', () => [0, 0, 0, 255]);
  await run({ action: 'read' });
  await expect(run({ action: 'keep' })).rejects.toThrow('no shapes');
  paint(document, '1,0', () => [0, 0, 0, 255]);
  await expect(run({ action: 'keep' })).rejects.toThrow('The drawing changed');
});

function drawing(selection = emptySelection, document = createDocument()) {
  let state: unknown;
  const run = async (command: TraceCommand) => (await traceEdit.run({
    layers: document.layers, active: document.activeLayer, selection, revision: document.layerRevision,
    readTile: async (pixels: Uint8Array) => unpackTile(pixels),
    state: { get: () => state, set: (value: unknown) => { state = value; } },
    preview: { show: vi.fn(), showShapes: vi.fn(), clear: vi.fn() }
  } as unknown as DocumentEditContext, command)).reply;
  return { document, run };
}

/** Paints a tile of the active layer, premultiplied. */
function paint(document: ReturnType<typeof createDocument>, key: string, color: (x: number, y: number) => number[] | undefined) {
  const after = new Uint8Array(TILE_BYTES);
  for (let index = 0; index < TILE_BYTES / 4; index++) {
    after.set(color(index % 256, Math.floor(index / 256)) ?? [0, 0, 0, 0], index * 4);
  }

  document.commit([{ layerId: document.active.id, key, before: undefined, after }]);
}

function pixel({ pixels, width }: TracePicture, x: number, y: number) {
  return [...pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
}
