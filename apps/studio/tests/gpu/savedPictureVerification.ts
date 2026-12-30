import { defaultCamera } from '@taperpaint/core/camera';
import { TILE_BYTES, type DocumentNode, type Layer } from '@taperpaint/core/document';
import { createOperationCommand, documentOperations } from '@taperpaint/core/operations/document';
import type { LayerEffect } from '@taperpaint/core/layerEffects';
import { snapshotDocument } from '@taperpaint/core/storage';
import { writePaintFile } from '@taperpaint/core/testing/paintFile';
import type { TileData } from '@taperpaint/core/tilePixels';
import { openHarnessEngine } from '../browser/openHarnessEngine';
import { createPaintEvents } from '../browser/paintEvents';

/**
 * Opens a PSD of blended and clipped layers, a folder and a shadow in the worker, and looks at every frame that reaches
 * the page: from the first one with the document in it, none may show anything but the document as it is in the end. Its
 * flattened image is that until the layers are there. The end has to be what the layers alone show.
 */
export async function verifySavedPicture(report: (message: string) => void) {
  for (const linear of [false, true]) {
    await verifyOpening(await drawnPsd(linear), (message) => report(`${linear ? 'linear' : 'encoded'} blending: ${message}`));
  }
}

async function verifyOpening(psd: Blob, report: (message: string) => void) {
  const pictured = await opened(psd);
  const plain = await opened(await withoutPicture(psd));

  const last = pictured.frames.at(-1)!.pixels;
  const own = compared(last, plain.frames.at(-1)!.pixels);
  report(`the layers behind the picture: ${own.mean.toFixed(2)} levels on average, ${own.most} at most, from the layers alone`);
  if (own.most > 1) {
    throw new Error('The picture stayed over the layers, or changed them.');
  }

  const empty = compared(pictured.frames[0]!.pixels, last).mean;
  const from = pictured.frames.findIndex(({ pixels }) => compared(pixels, last).mean < empty / 2);
  const shown = pictured.frames.slice(from).map(({ pixels, opening }) => ({ ...compared(pixels, last), opening }));
  const [picture, after] = [true, false].map((opening) => shown.filter((frame) => frame.opening === opening).map(({ mean }) => mean)) as [number[], number[]];
  if (!picture.length) {
    throw new Error('The picture did not reach the page while the layers were read.');
  }

  const [first, furthest] = [Math.max(...picture), Math.max(...after)];
  report(`the picture is ${first.toFixed(2)} levels from the end on average, and ${after.length} different frames after it ${furthest.toFixed(2)} at most, where the empty view is ${empty.toFixed(1)} away`);
  if (first > sameMean) {
    throw new Error(`The picture is more than ${sameMean} levels from the layers on average.`);
  }

  // Coarse layers, and layers without their effects, are further from the end than the picture is.
  if (furthest > first) {
    throw new Error('A frame after the picture is further from the end than the picture.');
  }

  if (plain.opening) {
    throw new Error('A file that says it has no real flattened image showed one.');
  }
}

/** Opens `file` in an engine of its own and gives every frame of the page until the drawing rests. */
async function opened(file: Blob) {
  const engine = await start();
  const reader = new OffscreenCanvas(view.width, view.height).getContext('2d', { willReadFrequently: true })!;
  const frames: { pixels: Uint8ClampedArray; opening: boolean }[] = [];
  let watching = true;
  const look = () => {
    reader.drawImage(engine.canvas, 0, 0);
    const { data } = reader.getImageData(0, 0, view.width, view.height);
    const { opening } = engine;
    const known = frames.at(-1);
    if (!known || known.opening !== opening || compared(known.pixels, data).most) {
      frames.push({ pixels: data, opening });
    }
  };
  const watch = () => {
    if (watching) {
      look();
      requestAnimationFrame(watch);
    }
  };
  try {
    await engine.settle();
    watch();
    await engine.open(file);
    await engine.settle();
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    watching = false;
    look();
    return { frames, opening: frames.some(({ opening }) => opening) };
  } finally {
    watching = false;
    await engine.close();
  }
}

/** The drawing as a PSD that the engine wrote, with its flattened image. */
async function drawnPsd(linear: boolean) {
  const engine = await start();
  try {
    const nodes = drawing();
    const document = snapshotDocument(nodes, nodes.at(-1)!.id, defaultCamera(), {}, linear);
    await engine.open(await writePaintFile(document, async (tile) => tile as Uint8Array));
    const written = engine.events.wait('download');
    engine.send({ type: 'psd' });
    return (await written).blob;
  } finally {
    await engine.close();
  }
}

/** The same file saying that its flattened image is not a real one, in the version resource. */
async function withoutPicture(psd: Blob) {
  const bytes = new Uint8Array(await psd.arrayBuffer());
  const id = [0x38, 0x42, 0x49, 0x4d, 0x04, 0x21];
  const at = bytes.findIndex((_, start) => id.every((byte, index) => bytes[start + index] === byte));
  if (at < 0 || bytes[at + 16] !== 1) {
    throw new Error('The PSD does not say that it has a real flattened image.');
  }

  bytes[at + 16] = 0;
  return new Blob([bytes]);
}

async function start() {
  const events = createPaintEvents();
  const ready = events.wait('ready');
  const state = { opening: false };
  const engine = openHarnessEngine('worker', { size: view, dpr: 1, debugBridge: true, storageName: `saved-picture-${crypto.randomUUID()}` }, (event) => {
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

/** Paper, washes that blend, a layer clipped to one with a shadow, and a folder, over 2048 by 1536 pixels. */
function drawing(): DocumentNode[] {
  const layer = (id: string, index: number, more: Partial<Layer> = {}): Layer => ({
    id, name: id, visible: true, opacity: 1, blend: 'normal', tiles: washed(index), ...more
  });
  const washes = Array.from({ length: 16 }, (_, index) =>
    layer(`wash-${index}`, index + 1, { opacity: 0.5, blend: (['multiply', 'screen', 'overlay', 'normal'] as const)[index % 4]! }));
  const shadow: LayerEffect = {
    kind: 'dropShadow', blend: 'multiply', color: [20, 10, 60], opacity: 0.8, angle: 120, globalLight: false, distance: 90,
    spread: 20, size: 40, noise: 0, smoothContour: false, knockedOut: true
  };
  return [
    layer('paper', 0, { tiles: washed(0, true) }),
    ...washes,
    layer('shape', 20, { effects: [shadow] }),
    layer('clipped', 21, { clipping: true, blend: 'multiply' }),
    layer('inside', 22, { parentId: 'folder', blend: 'screen' }),
    { kind: 'group', id: 'folder', name: 'folder', visible: true, opacity: 0.8, blend: 'normal' }
  ];
}

/** Soft gradients in a disc of its own, or `everywhere`. */
function washed(index: number, everywhere = false) {
  const tiles = new Map<string, TileData>();
  const [cx, cy, radius] = [300 + ((index * 517) % 1450), 260 + ((index * 331) % 1050), 260 + ((index * 97) % 300)];
  const color = [70 + ((index * 83) % 180), 60 + ((index * 131) % 190), 50 + ((index * 59) % 200)];
  for (let ty = 0; ty < 6; ty++) {
    for (let tx = 0; tx < 8; tx++) {
      const pixels = new Uint8Array(TILE_BYTES);
      let painted = false;
      for (let y = 0; y < side; y++) {
        for (let x = 0; x < side; x++) {
          const [px, py] = [tx * side + x, ty * side + y];
          const alpha = everywhere ? 1 : Math.min(1, Math.max(0, (radius - Math.hypot(px - cx, py - cy)) / 90));
          if (alpha) {
            painted = true;
            const shade = 0.7 + 0.3 * Math.sin((px + py) / 60);
            const at = (y * side + x) * 4;
            const cover = Math.round(alpha * 255);
            for (let channel = 0; channel < 3; channel++) {
              pixels[at + channel] = Math.round((color[channel]! * shade * cover) / 255);
            }

            pixels[at + 3] = cover;
          }
        }
      }

      if (painted) {
        tiles.set(`${tx},${ty}`, pixels);
      }
    }
  }

  return tiles;
}

/** How far two images are apart, in levels of a channel. */
function compared(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  let [sum, most] = [0, 0];
  for (let index = 0; index < a.length; index++) {
    const difference = Math.abs(a[index]! - b[index]!);
    sum += difference;
    most = Math.max(most, difference);
  }

  return { mean: sum / a.length, most };
}

const side = 256;
const view = { width: 640, height: 480 };

/** Photoshop's rounding and the filter that makes a view smaller leave less than this between two pictures of one drawing. */
const sameMean = 1;
