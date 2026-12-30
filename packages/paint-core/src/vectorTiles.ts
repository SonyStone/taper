import { TILE_SIZE } from './brush';
import { MAX_DOCUMENT_TILES } from './document';
import { packTile, tileCoordinates, tileHasAlpha } from './tilePixels';
import type { Point } from './camera';
import { channels, isGradient, type Paint } from './vectorPaint';
import { softParts, softPixels } from './vectorSoft';
import { artAreas, filledParts, invertMatrix, miterLimit, placedOutline, shapeBounds, strokeBand, type Curves, type VectorShape } from './vectorShapes';

/**
 * Paints vector shapes into tiles of premultiplied RGBA8, as a vector layer's pixels are made: smooth edges, one
 * shape over another. Needs a 2D canvas off the page, which browsers have in workers too.
 */
export function createVectorPainter() {
  const context = tileContext();
  /** Where a shape that lets through is put together, so that its line does not show its fill. */
  let whole: OffscreenCanvasRenderingContext2D | undefined;
  /** Where one paint of a shape is made hard, or gets its gradient. */
  let layer: OffscreenCanvasRenderingContext2D | undefined;

  /** The outline of each shape that its line follows, that line where it has widths of its own, and what of it has which paint. */
  const paths = new WeakMap<VectorShape, { whole: Path2D; band?: Path2D; parts: { fill: Paint; path: Path2D }[] }>();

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
        if (opacity === 1 && !hard && !shape.soft) {
          paint(context, shape);
          continue;
        }

        whole ??= tileContext();
        whole.setTransform(1, 0, 0, 1, 0, 0);
        whole.clearRect(0, 0, TILE_SIZE, TILE_SIZE);
        whole.setTransform(1, 0, 0, 1, -left, -top);
        if (shape.soft) {
          paintSoft(whole, shape, left, top, hard);
        } else if (hard) {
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
    for (const { paint, draw } of stepsOf(shape)) {
      if (isGradient(paint)) {
        lay(context, paint, draw, false);
      } else {
        draw(context, paint);
      }
    }
  }

  /** Paints `shape` with every pixel either covered or not, each of its paints decided for itself. */
  function paintHard(context: OffscreenCanvasRenderingContext2D, shape: VectorShape) {
    for (const { paint, draw } of stepsOf(shape)) {
      lay(context, paint, draw, true);
    }
  }

  /** Paints `shape` with soft edges in the tile at (`left`, `top`), as a view shows it. */
  function paintSoft(context: OffscreenCanvasRenderingContext2D, shape: VectorShape, left: number, top: number, hard: boolean) {
    let adds = false;
    for (const part of softParts(shape)) {
      const pixels = softPixels(part, left, top, TILE_SIZE);
      for (const [paint, cover] of [[part.fill, pixels?.fill], [part.line, pixels?.line]] as const) {
        if (paint !== undefined && cover) {
          context.globalCompositeOperation = adds ? 'lighter' : 'source-over';
          lay(context, paint, (layer) => layer.putImageData(coverImage(cover), 0, 0), hard);
          context.globalCompositeOperation = 'source-over';
          adds = true;
        }
      }
    }
  }

  /** What paints `shape`, bottom to top. */
  function stepsOf(shape: VectorShape): { paint: Paint; draw: Draw }[] {
    const { whole, band, parts } = pathsOf(shape);
    const { stroke } = shape;
    return [
      ...parts.map(({ fill, path }) => ({
        paint: fill,
        draw(context: OffscreenCanvasRenderingContext2D, color: string) {
          context.fillStyle = color;
          context.fill(path);
        }
      })),
      ...(stroke && !stroke.art ? [{
        paint: stroke.color,
        draw(context: OffscreenCanvasRenderingContext2D, color: string) {
          if (band) {
            context.fillStyle = color;
            context.fill(band);
          }

          context.strokeStyle = color;
          context.lineWidth = stroke.width;
          context.lineCap = stroke.cap ?? 'round';
          context.lineJoin = stroke.join ?? 'round';
          context.stroke(whole);
        }
      }] : [])
    ];
  }

  /** Lays what `draw` covers over `context` in `paint`, `hard` without shades along its edges. */
  function lay(context: OffscreenCanvasRenderingContext2D, paint: Paint, draw: Draw, hard: boolean) {
    layer ??= tileContext();
    layer.setTransform(1, 0, 0, 1, 0, 0);
    layer.clearRect(0, 0, TILE_SIZE, TILE_SIZE);
    layer.setTransform(context.getTransform());
    draw(layer, '#000000');
    if (hard) {
      const image = layer.getImageData(0, 0, TILE_SIZE, TILE_SIZE);
      for (let index = 3; index < image.data.length; index += 4) {
        image.data[index] = image.data[index]! >= 128 ? 255 : 0;
      }

      layer.putImageData(image, 0, 0);
    }

    layer.globalCompositeOperation = 'source-in';
    fillWhole(layer, paint);
    layer.globalCompositeOperation = 'source-over';
    const transform = context.getTransform();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.drawImage(layer.canvas, 0, 0);
    context.setTransform(transform);
  }

  function pathsOf(shape: VectorShape) {
    let own = paths.get(shape);
    if (!own) {
      const outline = new Path2D(pathData(shape));
      const line = strokeBand(shape);
      own = {
        whole: line ? new Path2D(outlineData(line.stroked)) : outline, ...(line && { band: new Path2D(bandData(line.band)) }),
        parts: [
          ...filledParts(shape).map(({ fill, part }) => ({ fill, path: part === shape ? outline : new Path2D(pathData(part)) })),
          ...artAreas(shape).map(({ fill, curves }) => ({ fill, path: new Path2D(outlineData(curves)) }))
        ]
      };
      paths.set(shape, own);
    }

    return own;
  }
}

/** A tile that `cover`, a share for each of its pixels, says how far to paint. */
function coverImage(cover: Float32Array): ImageData {
  const image = new ImageData(TILE_SIZE, TILE_SIZE);
  cover.forEach((share, index) => {
    image.data[index * 4 + 3] = Math.round(share * 255);
  });
  return image;
}

/** Draws something in one color, where the transform of `context` has it. */
type Draw = (context: OffscreenCanvasRenderingContext2D, color: string) => void;

/** Paints all of a tile, whose place on the drawing `context` has as its transform. */
function fillWhole(context: OffscreenCanvasRenderingContext2D, paint: Paint) {
  const transform = context.getTransform();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.beginPath();
  context.rect(0, 0, TILE_SIZE, TILE_SIZE);
  if (!isGradient(paint)) {
    context.fillStyle = paint;
  } else if (invertMatrix(paint.matrix)) {
    const { x, y } = paint.focus ?? { x: 0, y: 0 };
    const gradient = paint.kind === 'linear' ? context.createLinearGradient(0, 0, 1, 0) : context.createRadialGradient(x, y, 0, 0, 0, 1);
    paint.stops.forEach((stop) => gradient.addColorStop(stop.at, cssColor(stop)));
    // The outline is where it was made, and the color lies as the transform of now has it.
    context.setTransform(transform);
    context.transform(...paint.matrix);
    context.fillStyle = gradient;
  } else {
    // A gradient without length has only its end.
    context.fillStyle = cssColor(paint.stops.at(-1)!);
  }

  context.fill();
  context.setTransform(transform);
}

function cssColor({ color, alpha = 1 }: { color: string; alpha?: number }) {
  return `rgb(${channels(color).join(' ')} / ${alpha})`;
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
 * long as its object is, and one that goes over or under others changes where it paints.
 */
export function redrawnTiles(before: readonly VectorShape[], next: readonly VectorShape[], hard = false): Map<string, () => Uint8Array | undefined> {
  painter ??= createVectorPainter();
  const { tile } = painter;
  return new Map([...changedTiles(before, next)].map((key) => [key, () => tile(next, key, hard)] as const));
}

/** The keys of those tiles. */
export function changedTiles(before: readonly VectorShape[], next: readonly VectorShape[]): Set<string> {
  const [known, kept] = [new Set(before), new Set(next)];
  const moved = reordered(before.filter((shape) => kept.has(shape)), next.filter((shape) => known.has(shape)));
  return new Set([...before.filter((shape) => !kept.has(shape)), ...next.filter((shape) => !known.has(shape)), ...moved].flatMap(shapeTiles));
}

/** The shapes that change places from `before` to `next`, which are the same ones: as few as leave the others in one order. */
export function reordered(before: readonly VectorShape[], next: readonly VectorShape[]): VectorShape[] {
  const places = new Map(before.map((shape, index) => [shape, index]));
  // The longest run of `next` that has its order from `before`: of each length found so far, the one that ends lowest.
  const ends: number[] = [];
  const previous: number[] = [];
  const placeAt = (index: number) => places.get(next[index]!)!;
  next.forEach((_, index) => {
    let [low, high] = [0, ends.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (placeAt(ends[middle]!) < placeAt(index)) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    previous[index] = low ? ends[low - 1]! : -1;
    ends[low] = index;
  });
  const staying = new Set<number>();
  for (let at = ends.at(-1) ?? -1; at >= 0; at = previous[at]!) {
    staying.add(at);
  }

  return next.filter((_, index) => !staying.has(index));
}

/** One canvas serves every tile of the realm. */
let painter: VectorPainter | undefined;
