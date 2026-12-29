import type { Point } from '../camera';
import { shapeContours } from '../vectorContours';
import { shapeBounds, type VectorShape } from '../vectorShapes';

/** Shapes as straight sides for the GPU; see `createShapesDraw`. */
export type LayerSides = {
  /** Four floats a side for its ends, from the origin of its shape, and one for the item it is of and what of that. */
  data: Float32Array;
  items: ShapeItem[];
};

/** A fill, a line or both of one shape, painted at once. */
export type ShapeItem = {
  /** Its sides in the data of the layer. */
  first: number;
  count: number;
  /** Where it paints on the drawing, and the point its sides are measured from. */
  bounds: { left: number; top: number; right: number; bottom: number };
  /** Premultiplied, transparent for none. */
  fill: Rgba;
  line: Rgba;
  opacity: number;
};
type Rgba = readonly [number, number, number, number];

/** Floats of one side in {@link LayerSides}. */
export const sideFloats = 5;

/** The sides of `shapes`, bottom to top, for views where 2 ** `level` pixels or fewer show a document pixel. */
export function layerSides(shapes: readonly VectorShape[], level: number): LayerSides {
  const all = shapes.map((shape) => ({ shape, parts: partsOf(shape, level) }));
  const data = new Float32Array(sideFloats * all.reduce((sum, { parts }) => sum + parts.reduce((sum, { fill, line }) => sum + countOf(fill) + countOf(line), 0), 0));
  const items: ShapeItem[] = [];
  let at = 0;
  for (const { shape, parts } of all) {
    const bounds = shapeBounds(shape);
    for (const { fill, line, fillColor, lineColor } of parts) {
      const first = at / sideFloats;
      for (const [side, ends] of [fill, line].entries()) {
        for (let index = 0; index < (ends?.length ?? 0); index += 4) {
          data.set(ends!.subarray(index, index + 4), at);
          data[at + 4] = items.length * 2 + side;
          at += sideFloats;
        }
      }

      items.push({ first, count: at / sideFloats - first, bounds, fill: fillColor, line: lineColor, opacity: shape.opacity ?? 1 });
    }
  }

  return { data, items };
}

type Part = { fill?: Float32Array; line?: Float32Array; fillColor: Rgba; lineColor: Rgba };

/** What is painted of a shape one after another: its line together with the last of its fills, which it lies over. */
function partsOf(shape: VectorShape, level: number): readonly Part[] {
  const known = made.get(shape);
  const kept = known?.find((entry) => entry.level === level);
  if (kept) {
    return kept.parts;
  }

  // A sixteenth of a pixel at the closest view this is for. In the farthest a pixel is twice as large, and contours that
  // lie in each other must not both cover a part of one.
  const { fills, line } = shapeContours(shape, 0.0625 / 2 ** level, (2 * Math.SQRT2) / 2 ** level);
  const { left, top } = shapeBounds(shape);
  const fillParts = fills.map(({ color, contours }): Part => ({ fill: sidesOf(contours, left, top), fillColor: rgba(color), lineColor: none }));
  const last = fillParts.pop() ?? { fillColor: none, lineColor: none };
  const parts = [...fillParts, line ? { ...last, line: sidesOf(line.contours, left, top), lineColor: rgba(line.color) } : last]
    .filter(({ fill, line }) => countOf(fill) || countOf(line));
  // Two views, such as the canvas and a small picture of it, ask for the same shape at levels of their own.
  made.set(shape, [{ level, parts }, ...(known ?? [])].slice(0, 2));
  return parts;
}

/** Shapes never change, and a drag of one leaves the others of its layer as they are. */
const made = new WeakMap<VectorShape, { level: number; parts: readonly Part[] }[]>();

/** The ends of the sides of closed contours. */
function sidesOf(contours: readonly (readonly Point[])[], left: number, top: number): Float32Array {
  const ends: number[] = [];
  for (const points of contours) {
    let from = points.at(-1);
    for (const to of points) {
      if (from!.x !== to.x || from!.y !== to.y) {
        ends.push(from!.x - left, from!.y - top, to.x - left, to.y - top);
      }

      from = to;
    }
  }

  return new Float32Array(ends);
}

function countOf(ends: Float32Array | undefined) {
  return (ends?.length ?? 0) / 4;
}

function rgba(color: string): Rgba {
  return [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16) / 255).concat(1) as unknown as Rgba;
}

const none: Rgba = [0, 0, 0, 0];
