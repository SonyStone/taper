import { TILE_BYTES, type DocumentNode, type Layer, type LayerGroup } from '@taperpaint/core/document';
import { createPaintRenderer } from '@taperpaint/core/gpu/renderer';
import type { LayerEffect } from '@taperpaint/core/layerEffects';
import { packMaskTile, type LayerMask } from '@taperpaint/core/layerMask';
import { shownLayers } from '@taperpaint/core/layerTree';
import { createEffectCoverage } from '@taperpaint/core/testing/effectCoverage';
import { packTile, type TileData } from '@taperpaint/core/tilePixels';

/**
 * Draws layers that cover a small part of a large view, on their own and as clipping bases, in folders of every kind,
 * with masks, adjustments and effects. The view blends each only where it has pixels: it must look as an exact render
 * does, which blends every layer over the whole view, and blend far fewer pixels.
 */
export async function verifySmallLayers(report: (message: string) => void) {
  const errors: string[] = [];
  const failures: string[] = [];
  let refined = 0;
  const canvas = new OffscreenCanvas(SIDE, SIDE);
  const renderer = await createPaintRenderer(canvas, (message) => errors.push(message), { virtualTexture: true, onRefine: () => refined++ });
  try {
    for (const [name, front] of Object.entries(scenes)) {
      for (const linear of [false, true]) {
        const nodes = [paper(), ...front()];
        const { coverage } = await createEffectCoverage(read).update(nodes, linear);
        const layers = [...shownLayers(nodes, coverage)];
        renderer.reset();
        renderer.setLinearBlending(linear);
        for (const camera of [{ x: 512, y: 512, zoom: 1, angle: 0, mirrored: false }, { x: 700, y: 640, zoom: 1, angle: Math.PI / 2, mirrored: true }]) {
          const draw = async (exact: boolean, at = camera) => {
            await renderer.render(layers, at, { width: SIDE, height: SIDE }, 1, exact);
            await renderer.submitted();
            return { data: (await renderer.readComposed()).data.slice(), blended: renderer.stats().blendedPixels };
          };
          let shown = await draw(false);
          for (let seen = -1; seen !== refined;) {
            seen = refined;
            await renderer.whenOverviewIdle?.();
            shown = await draw(false);
          }

          // A view that did not change is not blended again: look away and back.
          await draw(false, { ...camera, x: camera.x + 1 });
          shown = await draw(false);
          const whole = await draw(true);
          const difference = shown.data.reduce((most, value, index) => Math.max(most, Math.abs(value - whole.data[index]!)), 0);
          const share = shown.blended / whole.blended;
          const label = `${name}${linear ? ', smooth color' : ''}${camera.mirrored ? ', turned' : ''}`;
          report(`${label}: at most ${difference} from an exact frame, ${(share * 100).toFixed(1)}% of its blended pixels`);
          if (difference > 1 || !(share > 0 && share < 0.5)) {
            failures.push(label);
          }
        }
      }
    }
  } finally {
    renderer.destroy();
  }

  if (errors.length || failures.length) {
    throw new Error([...errors, ...failures].join('\n'));
  }
}

const SIDE = 1024;
const read = async (tile: TileData) => tile as Uint8Array;
const shadow: Extract<LayerEffect, { kind: 'dropShadow' | 'innerShadow' }> = {
  kind: 'dropShadow',
  blend: 'multiply',
  opacity: 0.6,
  color: [20, 0, 60],
  angle: 120,
  globalLight: false,
  distance: 14,
  spread: 20,
  size: 18,
  noise: 0,
  smoothContour: false,
  knockedOut: true
};

const scenes: Record<string, () => DocumentNode[]> = {
  'layers and clipped ones': () => [
    layer('a', '1,1', [200, 40, 60]),
    layer('b', '2,1', [20, 160, 200], { blend: 'multiply', opacity: 0.6 }),
    layer('b shade', '2,1', [250, 200, 20], { clipping: true, blend: 'screen' }),
    layer('b beside', '3,3', [0, 0, 0], { clipping: true }),
    layer('c', '1,2', [90, 200, 80], { mask: mask('c mask', '1,2') }),
    layer('c shade', '1,2', [10, 10, 90], { clipping: true, opacity: 0.8 })
  ],
  'folders in folders': () => [
    layer('a', '0,1', [200, 40, 60], { parentId: 'inner' }),
    layer('b', '1,1', [20, 160, 200], { parentId: 'inner', blend: 'overlay' }),
    folder('inner', { parentId: 'outer', blend: 'normal', opacity: 0.7 }),
    layer('c', '1,2', [90, 200, 80], { parentId: 'outer' }),
    folder('outer', { blend: 'multiply', mask: mask('outer mask', '1,1') }),
    layer('clipped', '1,1', [240, 240, 30], { clipping: true, opacity: 0.5 }),
    layer('d', '2,2', [40, 40, 220], { parentId: 'faded' }),
    folder('faded', { opacity: 0.4 }),
    folder('empty', { blend: 'screen' })
  ],
  'effects on small layers': () => [
    layer('a', '1,1', [200, 40, 60], { effects: [shadow] }),
    layer('a shade', '1,1', [250, 200, 20], { clipping: true, blend: 'multiply' }),
    layer('b', '2,2', [20, 160, 200], { parentId: 'group' }),
    folder('group', { blend: 'normal', opacity: 0.8, effects: [shadow] })
  ]
};

function paper(): Layer {
  const tiles = new Map<string, TileData>();
  for (let x = -1; x < 7; x++) {
    for (let y = -1; y < 7; y++) {
      tiles.set(`${x},${y}`, tile([230, 220, 200], () => 255));
    }
  }

  return { ...layer('paper', '0,0', [0, 0, 0]), tiles };
}

/** A layer with the one tile `key` in `color`, denser towards its right. */
function layer(id: string, key: string, color: [number, number, number], rest: Partial<Layer> = {}): Layer {
  return { id, name: id, visible: true, opacity: 1, blend: 'normal', tiles: new Map([[key, tile(color, (x, y) => (x + (y >> 3)) % 256)]]), ...rest };
}

function folder(id: string, rest: Partial<LayerGroup>): LayerGroup {
  return { kind: 'group', id, name: id, visible: true, opacity: 1, blend: 'pass-through', ...rest };
}

function mask(id: string, key: string): LayerMask {
  const coverage = Uint8Array.from({ length: 256 * 256 }, (_, index) => index >> 8);
  return { id, outside: 255, enabled: true, linked: true, inverted: false, tiles: new Map([[key, packMaskTile(coverage)]]) };
}

function tile(color: readonly number[], alpha: (x: number, y: number) => number) {
  const pixels = new Uint8Array(TILE_BYTES);
  for (let index = 0; index < TILE_BYTES / 4; index++) {
    const a = alpha(index % 256, index >> 8);
    pixels.set([...color.map((value) => Math.round((value * a) / 255)), a], index * 4);
  }

  return packTile(pixels);
}
