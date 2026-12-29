import { TILE_SIZE } from './brush';
import { MAX_DOCUMENT_TILES } from './document';
import { packTile, tileCoordinates, tileHasAlpha } from './tilePixels';
import type { Point } from './camera';
import { filledParts, miterLimit, placedOutline, shapeBounds, strokeBand, type Curves, type VectorShape } from './vectorShapes';

/**
 * Paints vector shapes into tiles of premultiplied RGBA8, as a vector layer's pixels are made: smooth edges, one
 * shape over another. Needs a 2D canvas off the page, which browsers have in workers too.
 */
export function createVectorPainter() {
  const context = tileContext();
  /** Where a shape that lets through is put together, so that its line does not show its fill. */
  let whole: OffscreenCanvasRenderingContext2D | undefined;
  /** Where one paint of a shape is made hard. */
  let layer: OffscreenCanvasRenderingContext2D | undefined;

  /** The outline of each shape that its line follows, that line where it has widths of its own, and what of it has which color. */
  const paths = new WeakMap<VectorShape, { whole: Path2D; band?: Path2D; parts: { fill: string; path: Path2D }[] }>();

  return {
    /** The tile at `key` with `shapes`, bottom to top, or undefined where none of them paints; `hard` as in `ShapeLook`. */
    tile(shapes: readonly VectorShape[], key: string, hard = false): Uint8Array | undefined {
      const [column, row] = tileCoordinates(key);
      const [left, top] = [column * TILE_SIZE, row * TILE_SIZE];
      const reaching = shapes.filter((shape) => {
        const bounds = shapeBounds(shape);
        return bounds.left < left + TILE_SIZE && bounds.right > left && bounds.top < top + TILE_SIZE && bounds.bottom > top;
      });
      if (!reaching.length) {
        return undefined;
      }

      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, TILE_SIZE, TILE_SIZE);
      context.setTransform(1, 0, 0, 1, -left, -top);
      for (const shape of reaching) {
        const { opacity = 1 } = shape;
        if (opacity === 1 && !hard) {
          paint(context, shape);
          continue;
        }

        whole ??= tileContext();
        whole.setTransform(1, 0, 0, 1, 0, 0);
        whole.clearRect(0, 0, TILE_SIZE, TILE_SIZE);
        whole.setTransform(1, 0, 0, 1, -left, -top);
        if (hard) {
          paintHard(whole, shape);
        } else {
          paint(whole, shape);
        }

        context.globalAlpha = opacity;
        context.drawImage(whole.canvas, left, top);
        context.globalAlpha = 1;
      }

      const pixels = premultiplied(context.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data);
      return tileHasAlpha(pixels) ? packTile(pixels) : undefined;
    }
  };

  function paint(context: OffscreenCanvasRenderingContext2D, shape: VectorShape) {
    const { whole, band, parts } = pathsOf(shape);
    for (const { fill, path } of parts) {
      context.fillStyle = fill;
      context.fill(path);
    }

    if (shape.stroke) {
      if (band) {
        context.fillStyle = shape.stroke.color;
        context.fill(band);
      }

      context.strokeStyle = shape.stroke.color;
      context.lineWidth = shape.stroke.width;
      context.lineCap = shape.stroke.cap ?? 'round';
      context.lineJoin = shape.stroke.join ?? 'round';
      context.stroke(whole);
    }
  }

  /** Paints `shape` with every pixel either covered or not, each of its paints decided for itself. */
  function paintHard(context: OffscreenCanvasRenderingContext2D, shape: VectorShape) {
    const { fill: _, stroke: __, ...bare } = shape;
    const steps: { shape: VectorShape; color: string }[] = [
      ...filledParts(shape).map(({ fill, part }) => ({ shape: { ...bare, ...part, fill }, color: fill })),
      ...(shape.stroke ? [{ shape: { ...bare, stroke: shape.stroke }, color: shape.stroke.color }] : [])
    ];
    layer ??= tileContext();
    for (const step of steps) {
      layer.setTransform(1, 0, 0, 1, 0, 0);
      layer.clearRect(0, 0, TILE_SIZE, TILE_SIZE);
      layer.setTransform(context.getTransform());
      paint(layer, step.shape);
      const image = layer.getImageData(0, 0, TILE_SIZE, TILE_SIZE);
      const color = parseInt(step.color.slice(1), 16);
      for (let index = 0; index < image.data.length; index += 4) {
        const covered = image.data[index + 3]! >= 128;
        image.data[index] = covered ? color >> 16 : 0;
        image.data[index + 1] = covered ? (color >> 8) & 255 : 0;
        image.data[index + 2] = covered ? color & 255 : 0;
        image.data[index + 3] = covered ? 255 : 0;
      }

      layer.putImageData(image, 0, 0);
      const transform = context.getTransform();
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.drawImage(layer.canvas, 0, 0);
      context.setTransform(transform);
    }
  }

  function pathsOf(shape: VectorShape) {
    let own = paths.get(shape);
    if (!own) {
      const outline = new Path2D(pathData(shape));
      const line = strokeBand(shape);
      own = {
        whole: line ? new Path2D(outlineData(line.stroked)) : outline, ...(line && { band: new Path2D(bandData(line.band)) }),
        parts: filledParts(shape).map(({ fill, part }) => ({ fill, path: part === shape ? outline : new Path2D(pathData(part)) }))
      };
      paths.set(shape, own);
    }

    return own;
  }
}

/** Paints `shapes` as {@link createVectorPainter} does; see its `tile`. */
export type VectorPainter = ReturnType<typeof createVectorPainter>;

/** The outline of `shape` on the drawing in the notation of an SVG path. */
export function pathData(shape: Pick<VectorShape, 'geometry' | 'matrix'>): string {
  return outlineData(placedOutline(shape));
}

/** `outlines` in the notation of an SVG path. */
export function outlineData(outlines: readonly Curves[]): string {
  return outlines.map(({ start, curves, closed }) => [
    `M${start.x} ${start.y}`,
    ...curves.map((curve) => `C${curve.map(({ x, y }) => `${x} ${y}`).join(' ')}`),
    ...(closed ? ['Z'] : [])
  ].join('')).join('');
}

/** The contours of `strokeBand` in the notation of an SVG path. */
export function bandData(band: readonly (readonly Point[])[]): string {
  return band.map((points) => `M${points.map(({ x, y }) => `${x} ${y}`).join('L')}Z`).join('');
}

/** A canvas the size of a tile. */
function tileContext(): OffscreenCanvasRenderingContext2D {
  const context = new OffscreenCanvas(TILE_SIZE, TILE_SIZE).getContext('2d', { willReadFrequently: true });
  if (!context) {
    throw new Error('This browser cannot draw shapes.');
  }

  context.miterLimit = miterLimit;
  return context;
}

/** The keys of the tiles `shape` paints in. Throws for one that reaches over more of them than a drawing has. */
export function shapeTiles(shape: VectorShape): string[] {
  const { left, top, right, bottom } = shapeBounds(shape);
  if (((right - left) / TILE_SIZE + 1) * ((bottom - top) / TILE_SIZE + 1) > MAX_DOCUMENT_TILES) {
    throw new Error('This shape covers too much of the canvas. Make it smaller.');
  }

  const keys: string[] = [];
  for (let row = Math.floor(top / TILE_SIZE); row * TILE_SIZE < bottom; row++) {
    for (let column = Math.floor(left / TILE_SIZE); column * TILE_SIZE < right; column++) {
      keys.push(`${column},${row}`);
    }
  }

  return keys;
}

/** `pixels` with straight alpha, as a 2D canvas gives them, premultiplied. */
function premultiplied(pixels: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(pixels.length);
  for (let index = 0; index < pixels.length; index += 4) {
    const alpha = pixels[index + 3]!;
    for (let channel = 0; channel < 3; channel++) {
      out[index + channel] = Math.round((pixels[index + channel]! * alpha) / 255);
    }

    out[index + 3] = alpha;
  }

  return out;
}

/**
 * The tiles that differ between a layer with the shapes `before` and the same one with `next`, by key, each with a
 * function that draws it with those, `hard` as in `ShapeLook`; one without paint is undefined. A shape is the same as
 * long as its object is.
 */
export function redrawnTiles(before: readonly VectorShape[], next: readonly VectorShape[], hard = false): Map<string, () => Uint8Array | undefined> {
  painter ??= createVectorPainter();
  const { tile } = painter;
  return new Map([...changedTiles(before, next)].map((key) => [key, () => tile(next, key, hard)] as const));
}

/** The keys of those tiles. */
export function changedTiles(before: readonly VectorShape[], next: readonly VectorShape[]): Set<string> {
  const [known, kept] = [new Set(before), new Set(next)];
  return new Set([...before.filter((shape) => !kept.has(shape)), ...next.filter((shape) => !known.has(shape))].flatMap(shapeTiles));
}

/** One canvas serves every tile of the realm. */
let painter: VectorPainter | undefined;
