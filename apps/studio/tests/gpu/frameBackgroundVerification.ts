import { defaultCamera } from '@taperpaint/core/camera';
import { TILE_BYTES, type DocumentNode, type Layer, type LayerGroup } from '@taperpaint/core/document';
import { createOperationCommand, documentOperations } from '@taperpaint/core/operations/document';
import { snapshotDocument } from '@taperpaint/core/storage';
import { writePaintFile } from '@taperpaint/core/testing/paintFile';
import { psdPicture } from '@taperpaint/psd';
import { openEmptyEngine } from '../browser/openEmptyEngine';

/**
 * Opens frames with backgrounds in the worker and compares what reaches the canvas, the exported picture of the drawing, that
 * of one frame and the flattened images of both as PSDs: they have to be the same, with every background under its layers and
 * within its rectangle, whatever the frame does to these.
 */
export async function verifyFrameBackgrounds(report: (message: string) => void) {
  const engine = await openEmptyEngine(view);
  const failures: string[] = [];
  try {
    const nodes = drawing();
    await engine.open(await writePaintFile(snapshotDocument(nodes, 'plain', defaultCamera(), {}, false), async (tile) => tile as Uint8Array));
    engine.send({ type: 'view', camera: { ...defaultCamera(), x: view.width / 2, y: view.height / 2, zoom: 1 }, size: view, dpr: 1 });
    await engine.settle();
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const shown = await pixelsOf(engine.canvas);
    const paper = at(shown, view.width, 5, 5);
    for (const [name, [x, y], color] of [
      ['a background without paint', [30, 30], [255, 255, 255]], ['its last pixel', [219, 179], [255, 255, 255]], ['the pixel after it', [220, 179], paper],
      ['one under a faded frame', [449, 199], [20, 120, 220]], ['half of the paint of that', [300, 60], [138, 60, 110]], ['a frame without layers', [60, 260], [0, 0, 0]],
      ['a frame without a background', [360, 260], paper]
    ] as const) {
      const found = at(shown, view.width, x, y);
      report(`${name}: ${found.join()}`);
      if (color.some((value, channel) => Math.abs(value - found[channel]!) > 1)) {
        failures.push(`${name} is ${found.join()} in place of ${color.join()}`);
      }
    }

    const exported = async (operation: typeof documentOperations.png | typeof documentOperations.psd, params: object) => {
      const file = engine.events.wait('download');
      engine.send(createOperationCommand({ id: operation.id, params } as never, crypto.randomUUID()));
      const { blob } = await file;
      return operation === documentOperations.png ? pixelsOf(await createImageBitmap(blob)) : overPaper(await psdPicture(new Uint8Array(await blob.arrayBuffer())), paper);
    };
    const region = { left: 0, top: 0, ...view };
    const frame = { left: 20, top: 20, width: 200, height: 160 };
    for (const [name, pixels, rect] of [
      ['the exported picture', await exported(documentOperations.png, { region }), region], ['the flattened image of the PSD', await exported(documentOperations.psd, { region }), region],
      ['the picture of a frame', await exported(documentOperations.png, { frame: 'white' }), frame], ['the PSD of a frame', await exported(documentOperations.psd, { frame: 'white' }), frame]
    ] as const) {
      const difference = furthest(shown, pixels, rect);
      report(`${name}: ${difference} levels from the canvas at most`);
      if (!(difference <= 1)) {
        failures.push(`${name} is ${difference} levels from the canvas`);
      }
    }
  } finally {
    await engine.close();
  }

  if (failures.length) {
    throw new Error(failures.join('; '));
  }
}

/** Four frames over nothing: a white one with paint, a blue one at half strength, a black one without layers, and a plain one. */
function drawing(): DocumentNode[] {
  const common = { visible: true, opacity: 1, blend: 'normal' } as const;
  const layer = (id: string, parentId: string, color: number[], left: number, right: number): Layer => ({ ...common, id, name: id, parentId, tiles: painted(color, left, right) });
  const frame = (id: string, left: number, top: number, background: NonNullable<LayerGroup['frame']>['background'], more: object = {}): LayerGroup =>
    ({ ...common, id, name: id, kind: 'group', frame: { left, top, width: 200, height: 160, clips: true, ...(background && { background }) }, ...more });
  return [
    layer('ink', 'white', [200, 30, 60], 100, 150), { ...layer('wash', 'white', [90, 160, 40], 130, 200), blend: 'multiply' }, frame('white', 20, 20, [255, 255, 255]),
    layer('red', 'blue', [255, 0, 0], 260, 340), frame('blue', 250, 40, [20, 120, 220], { opacity: 0.5 }),
    frame('black', 20, 200, [0, 0, 0]),
    layer('plain', 'open', [40, 200, 90], 300, 330), frame('open', 250, 210, undefined)
  ];
}

/** Opaque paint from column `left` to `right`, over all rows of the view. */
function painted(color: number[], left: number, right: number) {
  const tiles = new Map<string, Uint8Array>();
  for (const key of ['0,0', '1,0', '0,1', '1,1']) {
    const pixels = new Uint8Array(TILE_BYTES);
    for (let index = 0; index < TILE_BYTES / 4; index++) {
      const x = Number(key[0]) * 256 + (index % 256);
      if (x >= left && x < right) {
        pixels.set([...color, 255], index * 4);
      }
    }

    tiles.set(key, pixels);
  }

  return tiles;
}

/** The pixels of `image` over nothing. */
async function pixelsOf(image: HTMLCanvasElement | ImageBitmap) {
  const context = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true })!;
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, image.width, image.height).data;
}

/** Straight RGBA `pixels` over the color that the canvas shows where nothing is. */
function overPaper({ pixels }: { pixels: Uint8Array }, paper: number[]) {
  const out = new Uint8ClampedArray(pixels.length);
  for (let index = 0; index < pixels.length; index++) {
    const alpha = pixels[index - (index % 4) + 3]! / 255;
    out[index] = index % 4 === 3 ? 255 : Math.round(pixels[index]! * alpha + paper[index % 4]! * (1 - alpha));
  }

  return out;
}

function at(pixels: Uint8ClampedArray, width: number, x: number, y: number) {
  return [...pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)];
}

/** The largest difference in any channel between `pixels`, which are `rect` of the view, and what the view has there. */
function furthest(shown: Uint8ClampedArray, pixels: Uint8ClampedArray, { left, top, width, height }: { left: number; top: number; width: number; height: number }) {
  if (pixels.length !== width * height * 4) {
    return NaN;
  }

  let most = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let channel = 0; channel < 3; channel++) {
        most = Math.max(most, Math.abs(shown[((top + y) * view.width + left + x) * 4 + channel]! - pixels[(y * width + x) * 4 + channel]!));
      }
    }
  }

  return most;
}

const view = { width: 480, height: 400 };
