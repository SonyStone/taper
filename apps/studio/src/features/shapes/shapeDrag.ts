import { curvePoint } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import { gradientMatrix } from '@taperpaint/core/vectorPaint';
import {
  applyMatrix, geometryBox, invertMatrix, movedShape, multiplyMatrix, placedOutline, placeShape, shapeAt,
  type ShapeMatrix, type VectorShape
} from '@taperpaint/core/vectorShapes';
import { lineRuler, withinLine } from '@taperpaint/core/vectorTextLine';
import { commonAxes } from './shapeAxes';

/** The shapes the tool draws. */
export type ShapeKind = 'rect' | 'ellipse' | 'line';

/** What a drag of a selected shape changes: a side or corner of its box, how it is turned, an end of a line, or where on its line text is. */
export type ShapeHandle = { x: -1 | 0 | 1; y: -1 | 0 | 1 } | 'turn' | 'slide' | { end: 0 | 1 };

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
 * Where `handle` of `shape` is, if a drag puts it anywhere along `axes` by itself, so that it can snap there. Undefined
 * for the one that turns, in a box that is not upright, and for the corners of text, which keep its proportions.
 */
export function freeHandle(shape: VectorShape, handle: ShapeHandle): { point: Point; axes: { x: boolean; y: boolean } } | undefined {
  if (typeof handle !== 'object') {
    return undefined;
  }

  if ('end' in handle) {
    return { point: lineEnds(shape)[handle.end], axes: { x: true, y: true } };
  }

  return shape.matrix[1] || shape.matrix[2] || (shape.geometry.kind === 'text' && handle.y)
    ? undefined
    : { point: boxPoint(shape, handle), axes: { x: handle.x !== 0, y: handle.y !== 0 } };
}

/**
 * `shape` after a drag of `handle` from `start` to `end`, points of the drawing. `even` keeps the proportions of the
 * box, as text always does, turns by steps of 15° and puts a line on the nearest of the eight directions. Text that
 * slides stops at the middle of an open line within `reach` of it, pixels of the drawing.
 */
export function dragShape(shape: VectorShape, handle: ShapeHandle, start: Point, end: Point, even = false, reach = 0): VectorShape {
  if (handle === 'slide') {
    return slid(shape, start, end, reach);
  }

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
    return movedShape(shape, turn);
  }

  if ('end' in handle) {
    const before = lineEnds(shape);
    const ends: [Point, Point] = [...before];
    const fixed = ends[1 - handle.end]!;
    const moved = { x: ends[handle.end].x + end.x - start.x, y: ends[handle.end].y + end.y - start.y };
    ends[handle.end] = even ? onEighth(fixed, moved) : moved;
    const back = invertMatrix(gradientMatrix(...before));
    // A gradient along the line goes on running along it.
    const along = back ? movedShape(shape, multiplyMatrix(gradientMatrix(...ends), back)) : shape;
    return { ...along, ...drawnShape('line', ...ends) };
  }

  return resized(shape, handle, start, end, even || shape.geometry.kind === 'text');
}

/** Where text on a line is held, on the drawing, and the unit vector from there away from its letters; undefined for other shapes. */
export function textHold({ geometry, matrix }: VectorShape): { point: Point; away: Point } | undefined {
  const line = geometry.kind === 'text' ? geometry.line : undefined;
  if (!line) {
    return undefined;
  }

  const ruler = lineRuler(line);
  const { point, along } = ruler.at(ruler.whole * line.at);
  const way = line.flipped ? -1 : 1;
  const [from, to] = [point, { x: point.x - along.y * way, y: point.y + along.x * way }].map((place) => applyMatrix(matrix, place)) as [Point, Point];
  const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  return { point: from, away: { x: (to.x - from.x) / length, y: (to.y - from.y) / length } };
}

/** The box around the outlines of `shapes`, along their {@link commonAxes}, as a rectangle to drag. */
export function boxAround(shapes: readonly VectorShape[]): VectorShape {
  const angle = commonAxes(shapes);
  const [cos, sin] = angle ? [Math.cos(angle), Math.sin(angle)] : [1, 0];
  const boxes = shapes.map(({ geometry, matrix }) => {
    const { left, top, right, bottom } = geometryBox(geometry);
    const corners = [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
    return corners.map((corner) => applyMatrix(matrix, corner)).map(({ x, y }) => ({ x: x * cos + y * sin, y: y * cos - x * sin }));
  }).flat();
  const [xs, ys] = [boxes.map(({ x }) => x), boxes.map(({ y }) => y)];
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  return {
    id: 'box', matrix: [cos, sin, angle ? -sin : 0, cos, left * cos - top * sin, left * sin + top * cos],
    geometry: { kind: 'rect', width: Math.max(...xs) - left, height: Math.max(...ys) - top }
  };
}

/** The matrix that takes what lies in the rectangle `from` along as that becomes `to`; a side without length has no scale. */
export function turnOf(from: VectorShape, to: VectorShape): ShapeMatrix {
  const [a, b] = [geometryBox(from.geometry), geometryBox(to.geometry)];
  const scale = (before: number, after: number) => (before ? after / before : 1);
  const grown = multiplyMatrix(to.matrix, [scale(a.right, b.right), 0, 0, scale(a.bottom, b.bottom), 0, 0]);
  return multiplyMatrix(grown, invertMatrix(from.matrix)!);
}

/** Whether `shape` reaches into `box`, the corners of one that is upright on the screen. */
export function touchesBox(shape: VectorShape, box: readonly Point[], toScreen: (point: Point) => Point): boolean {
  const corners = box.map(toScreen);
  const [xs, ys] = [corners.map(({ x }) => x), corners.map(({ y }) => y)];
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  // A box inside of a shape touches its paint only.
  if (shapeAt([shape], box[0]!, 0)) {
    return true;
  }

  return placedOutline(shape).some(({ start, curves }) => {
    let from = start;
    return curves.some(([out, into, to]) => {
      const curve = [from, out, into, to].map(toScreen) as [Point, Point, Point, Point];
      from = to;
      let before = curve[0];
      return Array.from({ length: boxSteps }, (_, step) => curvePoint(curve, (step + 1) / boxSteps)).some((point) => {
        const crossed = crosses(before, point);
        before = point;
        return crossed;
      });
    });
  });

  /** Whether any of the line from `a` to `b` is in the box. */
  function crosses(a: Point, b: Point) {
    let [enters, leaves] = [0, 1];
    for (const [at, by, least, most] of [[a.x, b.x - a.x, left, right], [a.y, b.y - a.y, top, bottom]] as const) {
      if (!by) {
        if (at < least || at > most) {
          return false;
        }
      } else {
        const [first, second] = [(least - at) / by, (most - at) / by];
        enters = Math.max(enters, Math.min(first, second));
        leaves = Math.min(leaves, Math.max(first, second));
      }
    }

    return enters <= leaves;
  }
}

/** Text on a line as far along it as the drag from `start` to `end` goes. */
function slid(shape: VectorShape, start: Point, end: Point, reach: number): VectorShape {
  const { geometry, matrix } = shape;
  const back = invertMatrix(matrix);
  if (geometry.kind !== 'text' || !geometry.line || !back) {
    return shape;
  }

  const { line } = geometry;
  const ruler = lineRuler(line);
  if (!ruler.whole) {
    return shape;
  }

  const [from, to] = [start, end].map((point) => ruler.nearest(applyMatrix(back, point)).length) as [number, number];
  const at = withinLine(line, line.at + (to - from) / ruler.whole);
  const near = !line.closed && Math.abs(at - 0.5) * ruler.whole * Math.hypot(matrix[0], matrix[1]) <= reach;
  return { ...shape, geometry: { ...geometry, line: { ...line, at: near ? 0.5 : at } } };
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
  const resized = placeShape(shape, placed);
  // A brush paints as thick as its line gets large, which other lines do not.
  return shape.stroke?.brush && resized.stroke
    ? { ...resized, stroke: { ...resized.stroke, width: shape.stroke.width * Math.sqrt(Math.abs(wide * high)) } } : resized;
}

/** `scale` of a side of `length`, which stays at least a hundredth of a pixel long. */
function awayFromZero(scale: number, length: number) {
  const least = length ? 0.01 / length : 1;
  return Math.abs(scale) < least ? (scale < 0 ? -least : least) : scale;
}

/** `to` turned about `from` to the nearest multiple of 45°. */
export function onEighth(from: Point, to: Point): Point {
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(to.y - from.y, to.x - from.x) / step) * step;
  const along = (to.x - from.x) * Math.cos(angle) + (to.y - from.y) * Math.sin(angle);
  return { x: from.x + along * Math.cos(angle), y: from.y + along * Math.sin(angle) };
}

/** Straight lines a curve is taken for when a box is held against it. */
const boxSteps = 24;
