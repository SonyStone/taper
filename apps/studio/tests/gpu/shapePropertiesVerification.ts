import { changedShapes, lookOf, shapeExamples } from '@taperpaint/core/testing/shapeProperties';
import { unpackTile } from '@taperpaint/core/tilePixels';
import { strokeBand, transformShape, type VectorGeometry, type VectorShape } from '@taperpaint/core/vectorShapes';
import { createVectorPainter } from '@taperpaint/core/vectorTiles';
import { tgpu } from 'typegpu';
import { openPath } from '../../src/features/pen';
import { bandArea } from '../../src/features/shapes';
import { canOutline, outlined } from '../../src/features/shapes/outlineShapes';
import { withAxes } from '../../src/features/shapes/shapeAxes';
import { readSvg } from '../../src/features/svg/readSvg';
import { writeSvg } from '../../src/features/svg/writeSvg';
import { assert, compared, drawn } from './shapesVerification';

/**
 * Every kind of shape with every property it can have changed, as it is and mirrored, looks the same wherever it is
 * shown: in a view, as the pixels of its layer, in an SVG file that a browser shows, read back from that file, and as
 * the paths that can be made of it.
 */
export async function verifyShapeProperties(report: (message: string) => void) {
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) {
    throw new Error('WebGPU adapter unavailable');
  }

  const root = tgpu.initFromDevice({ device: await adapter.requestDevice() });
  const painter = createVectorPainter();
  const pixels = (shapes: readonly VectorShape[]) => {
    const tile = painter.tile(shapes, '0,0');
    return tile ? unpackTile(tile) : new Uint8Array(side * side * 4);
  };
  const ways: Record<string, (shape: VectorShape) => Promise<ArrayLike<number> | undefined>> = {
    'in a view': (shape) => drawn(root, [shape], false, { x: side / 2, y: side / 2, zoom: 1, angle: 0, mirrored: false }, 1, { width: side, height: side }),
    'in an SVG file': async (shape) => shownSvg(await svgOf(shape)),
    'read from an SVG file': async (shape) => {
      const { nodes, missing, pictured } = await readSvg(await svgOf(shape));
      assert(!missing.length && !pictured.length, `An SVG of ours is not read whole: ${[...missing, ...pictured].join()}`);
      const [node, ...others] = nodes;
      assert(!others.length && (!node || node.kind === 'shapes'), 'An SVG of one shape is more than a layer of shapes');
      // Several paths that let through as one are a layer that does.
      return node?.kind === 'shapes' ? pixels(node.shapes).map((value) => value * (node.opacity ?? 1)) : pixels([]);
    },
    'with letters as paths': (shape) => madeOf(shape, 'letters'),
    'with its line as an area': (shape) => madeOf(shape, 'line'),
    'in a turned box': async (shape) => pixels([withAxes(shape, 0.5)]),
    'opened by the pen': async (shape) => {
      const { geometry, stroke } = shape;
      // The line of a rounded box starts beside a corner, and that of the path it becomes in it, so that what is laid along it moves on.
      const path = geometry.kind === 'rect' && geometry.radius && (stroke?.dash || stroke?.art) ? undefined : openPath(shape);
      return path && pixels([path.close(path.lines)]);
    }
  };
  const looks = new Map<string, { name: string; shape: VectorShape }>();
  for (const { name, shape } of [
    ...Object.entries(shapeExamples).map(([name, shape]) => ({ name, shape })),
    ...changedShapes().map(({ base, path, after }) => ({ name: `${path} of ${base}`, shape: after }))
  ]) {
    looks.set(lookOf(shape), { name, shape });
  }

  const problems: string[] = [];
  try {
    for (const [way, show] of Object.entries(ways)) {
      let [count, worst] = [0, 0];
      for (const { name, shape } of looks.values()) {
        for (const [how, seen] of [['', shape], [', mirrored', transformShape(shape, [-1, 0, 0, 1, 200, 0])]] as const) {
          const wanted = pixels([seen]);
          const actual = await show(seen);
          if (actual) {
            const { far } = compared(actual, wanted, undefined, clear);
            count++;
            worst = Math.max(worst, far);
            if (far > allowed) {
              problems.push(`${name}${how} looks different ${way}: ${far} pixels`);
            }
          }
        }
      }

      report(`${count} shapes ${way}: at most ${worst} pixels are off`);
    }
  } finally {
    root.destroy();
  }

  assert(!problems.length, `${problems.length} shapes look different elsewhere:\n${problems.join('\n')}`);
  report('ALL SHAPE PROPERTY CHECKS PASSED');

  async function madeOf(shape: VectorShape, what: 'letters' | 'line') {
    if (!canOutline(shape, what)) {
      return undefined;
    }

    try {
      return pixels(await outlined(shape, what));
    } catch (error) {
      // It says what is in the way.
      if (error instanceof Error && / first: /.test(error.message)) {
        return undefined;
      }

      throw error;
    }
  }
}

async function svgOf(shape: VectorShape): Promise<string> {
  const line = shape.stroke?.art ? undefined : strokeBand(shape);
  const area = line && await bandArea(line.band);
  return writeSvg(
    [{ name: '', opacity: 1, blend: 'normal', shapes: [shape] }], { left: 0, top: 0, width: side, height: side },
    new Map<VectorShape, VectorGeometry>(area ? [[shape, area]] : [])
  );
}

/** What a browser shows of an SVG file, premultiplied as tiles are. */
async function shownSvg(text: string): Promise<Uint8Array> {
  const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const context = new OffscreenCanvas(side, side).getContext('2d', { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, side, side);
    return Uint8Array.from(data, (value, index) => (index % 4 === 3 ? value : Math.round((value * data[index | 3]!) / 255)));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The side of a tile. */
const side = 256;
/**
 * Each way has its own of finding how much of a pixel an edge covers, and what lies side by side, as the ends of dashes,
 * may let the ground through or not: up to 26 pixels differ by more than so many levels. A property that is lost shows in hundreds.
 */
const clear = 64;
const allowed = 40;
