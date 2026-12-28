import type { Point } from '@taperpaint/core/camera';
import {
  applyMatrix, geometryBox, invertMatrix, multiplyMatrix, placeShape,
  type ShapeMatrix, type VectorShape
} from '@taperpaint/core/vectorShapes';

/** The shapes the tool draws. */
export type ShapeKind = 'rect' | 'ellipse' | 'line';

/** What a drag of a selected shape changes: a side or corner of its box, how it is turned, or an end of a line. */
export type ShapeHandle = { x: -1 | 0 | 1; y: -1 | 0 | 1 } | 'turn' | { end: 0 | 1 };

/**
 * The geometry and placement of a shape drawn from `start` to `end`. `even` makes it as wide as it is high, and puts a
 * line on the nearest of the eight directions. A side is at least one pixel.
 */
export function drawnShape(kind: ShapeKind, start: Point, end: Point, even = false): Pick<VectorShape, 'geometry' | 'matrix'> {
  if (kind === 'line') {
    const to = even ? onEighth(start, end) : end;
    return {
      geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: to.x - start.x, y: to.y - start.y }] }] },
      matrix: [1, 0, 0, 1, start.x, start.y]
    };
  }

  const [dx, dy] = [end.x - start.x, end.y - start.y];
  const most = Math.max(Math.abs(dx), Math.abs(dy));
  const width = Math.max(1, even ? most : Math.abs(dx));
  const height = Math.max(1, even ? most : Math.abs(dy));
  return {
    geometry: { kind, width, height },
    matrix: [1, 0, 0, 1, dx < 0 ? start.x - width : start.x, dy < 0 ? start.y - height : start.y]
  };
}

/** Whether `shape` is one straight line, which has two ends and no box to resize. */
export function isLine({ geometry }: Pick<VectorShape, 'geometry'>): boolean {
  if (geometry.kind !== 'path') {
    return false;
  }

  const [only, ...others] = geometry.subpaths;
  return !others.length && !only!.closed && only!.nodes.length === 2 && only!.nodes.every((node) => !node.in && !node.out);
}

/** The ends of a line on the drawing; see {@link isLine}. */
export function lineEnds({ geometry, matrix }: VectorShape): [Point, Point] {
  const nodes = geometry.kind === 'path' ? geometry.subpaths[0]!.nodes : [];
  return [applyMatrix(matrix, nodes[0]!), applyMatrix(matrix, nodes[1]!)];
}

/** Where on the drawing a point of the box of `shape` lies: -1 to 1 along each of its sides, 0 in the middle. */
export function boxPoint({ geometry, matrix }: VectorShape, { x, y }: Point): Point {
  const { left, top, right, bottom } = geometryBox(geometry);
  return applyMatrix(matrix, { x: left + ((x + 1) / 2) * (right - left), y: top + ((y + 1) / 2) * (bottom - top) });
}

/**
 * `shape` after a drag of `handle` from `start` to `end`, points of the drawing. `even` keeps the proportions of the
 * box, as text always does, turns by steps of 15° and puts a line on the nearest of the eight directions.
 */
export function dragShape(shape: VectorShape, handle: ShapeHandle, start: Point, end: Point, even = false): VectorShape {
  if (handle === 'turn') {
    const center = boxPoint(shape, { x: 0, y: 0 });
    const turned = Math.atan2(end.y - center.y, end.x - center.x) - Math.atan2(start.y - center.y, start.x - center.x);
    // The steps are of the angle the shape comes to, so that a turned one can come back upright.
    const before = Math.atan2(shape.matrix[1], shape.matrix[0]);
    const step = Math.PI / 12;
    const angle = even ? Math.round((before + turned) / step) * step - before : turned;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const turn: ShapeMatrix = [
      cos, sin, -sin, cos, center.x - cos * center.x + sin * center.y, center.y - sin * center.x - cos * center.y
    ];
    return { ...shape, matrix: multiplyMatrix(turn, shape.matrix) };
  }

  if ('end' in handle) {
    const ends = lineEnds(shape);
    const fixed = ends[1 - handle.end]!;
    const moved = { x: ends[handle.end].x + end.x - start.x, y: ends[handle.end].y + end.y - start.y };
    ends[handle.end] = even ? onEighth(fixed, moved) : moved;
    return { ...shape, ...drawnShape('line', ...ends) };
  }

  return resized(shape, handle, start, end, even || shape.geometry.kind === 'text');
}

function resized(
  shape: VectorShape, handle: { x: number; y: number }, start: Point, end: Point, even: boolean
): VectorShape {
  const back = invertMatrix(shape.matrix);
  if (!back) {
    return shape;
  }

  const { left, top, right, bottom } = geometryBox(shape.geometry);
  const [from, to] = [applyMatrix(back, start), applyMatrix(back, end)];
  const [width, height] = [right - left, bottom - top];
  let wide = width ? 1 + (handle.x * (to.x - from.x)) / width : 1;
  let high = height ? 1 + (handle.y * (to.y - from.y)) / height : 1;
  if (even && width && height) {
    // A corner stays on its diagonal, as near to the pointer as that comes.
    const both = handle.x && handle.y
      ? (wide * width ** 2 + high * height ** 2) / (width ** 2 + height ** 2)
      : handle.x ? wide : high;
    [wide, high] = [both, both];
  }

  // A box passes through nothing on its way to its other side, and must come out of it again.
  [wide, high] = [awayFromZero(wide, width), awayFromZero(high, height)];
  // What is opposite of the handle stays; the middle does for a side that the drag does not move by itself.
  const fixed = { x: left + ((1 - handle.x) / 2) * width, y: top + ((1 - handle.y) / 2) * height };
  const placed = multiplyMatrix(shape.matrix, [wide, 0, 0, high, fixed.x * (1 - wide), fixed.y * (1 - high)]);
  return placeShape(shape, placed);
}

/** `scale` of a side of `length`, which stays at least a hundredth of a pixel long. */
function awayFromZero(scale: number, length: number) {
  const least = length ? 0.01 / length : 1;
  return Math.abs(scale) < least ? (scale < 0 ? -least : least) : scale;
}

/** `to` turned about `from` to the nearest multiple of 45°. */
function onEighth(from: Point, to: Point): Point {
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(to.y - from.y, to.x - from.x) / step) * step;
  const along = (to.x - from.x) * Math.cos(angle) + (to.y - from.y) * Math.sin(angle);
  return { x: from.x + along * Math.cos(angle), y: from.y + along * Math.sin(angle) };
}
