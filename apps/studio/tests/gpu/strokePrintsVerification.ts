import { prepareAbrBrush } from '@taperpaint/abr-paint/preset';
import { createBrushResources } from '@taperpaint/abr-paint/resources';
import { initAbr, percent, pixels } from '@taperpaint/abr-parser';
import { defaultBrush, type Brush } from '@taperpaint/core/brush';
import { abrBrush } from '@taperpaint/core/composition/abrBrushEngine';
import { createDocument, type Layer } from '@taperpaint/core/document';
import { createPaintRenderer } from '@taperpaint/core/gpu/renderer';
import { createRawProcessor } from '@taperpaint/core/strokeProcessors';
import { printOf, type PrintLook } from '@taperpaint/core/testing/strokePrint';
import { createResourceSession } from '@taperpaint/core/testing/composition/resourceSession';
import { TILE_BYTES, unpackTile } from '@taperpaint/core/tilePixels';

const green = [40, 160, 90] as const;

/** A stroke that is painted by itself and laid over a tile as a print must look as if the brush had painted it there. */
export async function verifyStrokePrints(report: (message: string) => void) {
  await initAbr();
  const errors: string[] = [];
  const renderer = await createPaintRenderer(new OffscreenCanvas(256, 256), (error) => errors.push(error));
  try {
    // A ramp of colors and of alpha, some of it clear, as what lies under the stroke.
    const ground = new Uint8Array(TILE_BYTES);
    for (let y = 0; y < 256; y++) {
      for (let x = 0; x < 256; x++) {
        const alpha = y < 60 ? 0 : Math.min(255, (y - 60) * 2);
        ground.set([(x * alpha) / 255, ((255 - x) * alpha) / 255, (((x * 3) % 256) * alpha) / 255, alpha], (y * 256 + x) * 4);
      }
    }

    const looks: PrintLook[] = [
      { mode: 'Nrml', linear: true, erases: false, keepsAlpha: false }, { mode: 'Nrml', linear: false, erases: false, keepsAlpha: false },
      { mode: 'Nrml', linear: true, erases: false, keepsAlpha: true }, { mode: 'Nrml', linear: false, erases: true, keepsAlpha: false },
      { mode: 'Mltp', linear: true, erases: false, keepsAlpha: false }, { mode: 'Scrn', linear: false, erases: false, keepsAlpha: true },
      { mode: 'Clr ', linear: false, erases: false, keepsAlpha: false }, { mode: 'Bhnd', linear: true, erases: false, keepsAlpha: false },
      { mode: 'Dslv', linear: true, erases: false, keepsAlpha: false }
    ];
    for (const look of looks) {
      for (const jitter of [false, true]) {
        const name = `${look.erases ? 'eraser' : look.mode}, linear ${look.linear}, keeps alpha ${look.keepsAlpha}, several colors ${jitter}`;
        const direct = await painted({ ...look }, ground, jitter);
        const alone = await painted({ ...look, keepsAlpha: false }, look.erases ? new Uint8Array(TILE_BYTES).fill(255) : undefined, jitter);
        const print = printOf(alone, green, look.erases);
        if (!print) {
          throw new Error(`${name}: nothing was painted.`);
        }

        if (!look.erases && !!print.color === jitter) {
          throw new Error(`${name}: the print does not keep its colors as expected.`);
        }

        const prints = [{ print, look }, { print, look }];
        const [[none, laid, twice]] = await renderer.layPrints([{ base: ground, prints, after: [0, 1, 2] }]) as [Uint8Array[]];
        const [[again], [clear]] = await renderer.layPrints([{ base: laid, prints: [prints[1]!], after: [1] }, { base: undefined, prints: [], after: [0] }]) as [Uint8Array[], Uint8Array[]];
        same(none!, ground, 0, `${name}: the ground`);
        // Eight bits have few steps for the colors of thin paint, which light added to the dark shows most.
        same(laid!, direct, print.color ? 2 : 10, `${name}: a print`);
        same(again!, twice!, 0, `${name}: in two goes`);
        same(clear!, new Uint8Array(TILE_BYTES), 0, 'A clear tile');
      }

      report(`${look.erases ? 'eraser' : look.mode}, linear ${look.linear}, keeps alpha ${look.keepsAlpha}: a print looks as painted.`);
    }

    if (errors.length) {
      throw new Error(errors.join('\n'));
    }

    return { looks: looks.length };
  } finally {
    renderer.destroy();
  }

  /** The tile once the brush went over `ground` on it. */
  async function painted({ mode, linear, erases, keepsAlpha }: PrintLook, ground: Uint8Array | undefined, jitter: boolean) {
    const document = createDocument();
    if (ground) {
      document.active.tiles.set('0,0', ground);
    }

    const preset = prepareAbrBrush({
      id: 'print', name: 'Print',
      preset: {
        kind: 'brush', sourceId: 'fixture',
        ...{ toolOptions: { kind: erases ? 'ErTl' : 'PbTl', eraserMode: 1, opacity: 80, flow: 50 } },
        tip: { kind: 'computed', diameter: pixels(60), spacing: percent(20), hardness: percent(40) }
      },
      resources: [], source: { format: 'abr-codec/v1' as const, bytes: new Uint8Array() }
    });
    const resources = createBrushResources();
    preset.resources.forEach((resource) => resources.put(resource));
    const settings = structuredClone(preset.engine.settings) as { values: { useColorDynamics: boolean; colorDynamics: Record<string, unknown> }; blendMode?: string };
    settings.values.useColorDynamics = jitter && !erases;
    Object.assign(settings.values.colorDynamics, { applyPerTip: true, hueJitter: 60 });
    settings.blendMode = erases ? 'Cler' : mode;
    const layer: Layer = { ...document.active, ...(keepsAlpha && { alphaLock: true }) };
    const brush: Brush = {
      ...defaultBrush(), size: 60, flow: preset.flow!, opacity: preset.opacity!, mixing: linear ? 'linear' : 'classic',
      color: `#${green.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`
    };
    const stroke = createResourceSession(resources, (resources) => abrBrush.engine({
      resources, renderer, layer, brush, processor: createRawProcessor(), settings: { ...settings, seed: 7 }
    }));
    await stroke.add(Array.from({ length: 20 }, (_, index) => ({ x: 40 + index * 9, y: 40 + index * 9, pressure: 1, time: index * 8 })));
    const change = (await stroke.finish()).find(({ key }) => key === '0,0');
    renderer.reset();
    return change?.after ? unpackTile(change.after) : new Uint8Array(TILE_BYTES);
  }
}

function same(actual: Uint8Array, expected: Uint8Array, tolerance: number, what: string) {
  let most = 0;
  let at = 0;
  for (let index = 0; index < expected.length; index++) {
    const off = Math.abs(actual[index]! - expected[index]!);
    if (off > most) {
      [most, at] = [off, index];
    }
  }

  if (actual.length !== expected.length || most > tolerance) {
    const pixel = at - (at % 4);
    throw new Error(`${what} is off by ${most} at ${(pixel / 4) % 256},${Math.floor(pixel / 1024)}: ${actual.slice(pixel, pixel + 4)} instead of ${expected.slice(pixel, pixel + 4)}.`);
  }
}
