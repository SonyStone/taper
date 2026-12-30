import { curvePoint, nearestOnCurve } from './bezier';
import type { Point } from './camera';
import { lineParts } from './vectorCorners';
import type { TextGeometry, VectorNode } from './vectorShapes';
import { alongCurve, createLineWidths } from './vectorWidths';

/**
 * Where the parts of a text lie in its own space. The text is laid out in straight lines, in a box from (0, 0) to its
 * width and height; one on a line is bent along it from there, its first baseline on the line. Text without a line
 * stays as it was laid out.
 */
export type TextCourse = {
  /** Where the point `flat` of the straight lines lies. All that has the same `turnsAt` turns as one and keeps its form. */
  place(flat: Point, turnsAt?: number): Point;
  /** The way back: the point of the straight lines that lies nearest to `point`. */
  straighten(point: Point): Point;
  /** The upper and the lower side of a box of the straight lines, both from its left to its right, with as many points. */
  sides(box: { x: number; y: number; width: number; height: number }): { top: Point[]; bottom: Point[] };
};

export function textCourse(geometry: TextGeometry): TextCourse {
  const { line, size, width, align } = geometry;
  if (!line) {
    return {
      place: (flat) => flat,
      straighten: (point) => point,
      sides: ({ x, y, width, height }) => ({ top: [{ x, y }, { x: x + width, y }], bottom: [{ x, y: y + height }, { x: x + width, y: y + height }] })
    };
  }

  const ruler = lineRuler(line);
  const way = line.flipped ? -1 : 1;
  const start = line.at * ruler.whole;
  const anchor = width * alignShares[align];
  const baseline = (geometry.typeset?.baseline ?? 0) * size + (line.lift ?? 0);
  let latest: { x: number; point: Point; along: Point } | undefined;
  const frame = (x: number) => {
    // All points of a letter ask for the same one.
    if (latest?.x !== x) {
      const { point, along } = ruler.at(start + way * (x - anchor));
      latest = { x, point, along: { x: along.x * way, y: along.y * way } };
    }

    return latest;
  };
  const place = ({ x, y }: Point, turnsAt = x): Point => {
    const { point, along } = frame(turnsAt);
    const [ahead, down] = [x - turnsAt, y - baseline];
    return { x: point.x + along.x * ahead - along.y * down, y: point.y + along.y * ahead + along.x * down };
  };
  return {
    place,
    straighten(point) {
      let x = anchor + way * (ruler.nearest(point).length - start);
      if (ruler.closed && ruler.whole) {
        // Of the places it could be after going round, the one by the text.
        x += Math.round((width / 2 - x) / ruler.whole) * ruler.whole;
      }

      const { point: on, along } = frame(x);
      return { x, y: baseline + (point.y - on.y) * along.x - (point.x - on.x) * along.y };
    },
    sides({ x, y, width, height }) {
      const steps = Math.min(4_000, Math.max(1, Math.ceil(width / (size / 4))));
      const across = Array.from({ length: steps + 1 }, (_, step) => x + (width * step) / steps);
      return { top: across.map((x) => place({ x, y })), bottom: across.map((x) => place({ x, y: y + height })) };
    }
  };
}

/** The line that text stands on, as {@link TextGeometry} keeps it. */
export type TextLineShape = NonNullable<TextGeometry['line']>;

/** Where the place that `align` holds on to lies in a line of text, as a share of its width. */
export const alignShares: Record<TextGeometry['align'], number> = { left: 0, center: 0.5, right: 1 };

/** `geometry` on the other side of its line, over the same part of it; the same for text without one. */
export function flippedText(geometry: TextGeometry): TextGeometry {
  const { line, align, width } = geometry;
  if (!line) {
    return geometry;
  }

  const { flipped, ...rest } = line;
  const { whole } = lineRuler(line);
  // The start of the text and its end change places, and with them where it is held.
  const by = (1 - 2 * alignShares[align]) * width * (flipped ? -1 : 1);
  return { ...geometry, line: { ...rest, at: whole ? withinLine(line, line.at + by / whole) : line.at, ...(!flipped && { flipped: true }) } };
}

/** `at`, a share of the length of `line`, kept on it: around a closed one and up to the ends of an open one. */
export function withinLine({ closed }: Pick<TextLineShape, 'closed'>, at: number): number {
  return closed ? at - Math.floor(at) : Math.min(1, Math.max(0, at));
}

/** Places along `line` by how long the way there is. */
export function lineRuler(line: { readonly closed: boolean; readonly nodes: readonly VectorNode[] }): LineRuler {
  let ruler = rulers.get(line.nodes);
  if (ruler?.closed !== line.closed) {
    ruler = createRuler(line);
    rulers.set(line.nodes, ruler);
  }

  return ruler;
}

export type LineRuler = {
  closed: boolean;
  /** The length of the line. */
  whole: number;
  /** The place `length` along the line and the unit vector along it there. An open line goes on straight beyond its ends. */
  at(length: number): { point: Point; along: Point };
  /** The place of the line nearest to `point`, and how far from it. It may be beyond the ends of an open line. */
  nearest(point: Point): { length: number; distance: number };
};

/** Points of a line never change. */
const rulers = new WeakMap<readonly VectorNode[], LineRuler>();

function createRuler(line: { readonly closed: boolean; readonly nodes: readonly VectorNode[] }): LineRuler {
  const parts = lineParts(line);
  const { whole, placeAt, lengthAt } = createLineWidths(parts, [], false);
  const [{ x, y }] = line.nodes as [VectorNode];
  const on = (length: number) => {
    if (!whole) {
      return { point: { x, y }, along: { x: 1, y: 0 } };
    }

    const place = placeAt(length);
    let [low, high] = [0, parts.length - 1];
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (parts[middle]!.from <= place) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }

    const { curve, from, to } = parts[low]!;
    const t = Math.min(1, (place - from) / (to - from));
    return { point: curvePoint(curve, t), along: alongCurve(curve, t) };
  };
  return {
    closed: line.closed,
    whole,
    at(length) {
      if (line.closed && whole) {
        return on(length - Math.floor(length / whole) * whole);
      }

      const kept = Math.min(whole, Math.max(0, length));
      const { point, along } = on(kept);
      const beyond = length - kept;
      return { point: { x: point.x + along.x * beyond, y: point.y + along.y * beyond }, along };
    },
    nearest(to) {
      let found = { length: 0, distance: Math.hypot(to.x - x, to.y - y) };
      for (const [index, { curve, from, to: end }] of parts.entries()) {
        const { t, distance } = nearestOnCurve(curve, to);
        if (distance < found.distance) {
          found = { length: t === 1 && index === parts.length - 1 ? whole : lengthAt(from + (end - from) * t), distance };
        }
      }

      const { length } = found;
      if (whole && (line.closed || (length !== 0 && length !== whole))) {
        return found;
      }

      const { point, along } = on(length);
      const beyond = (to.x - point.x) * along.x + (to.y - point.y) * along.y;
      return !whole || (length ? beyond > 0 : beyond < 0)
        ? { length: length + beyond, distance: Math.abs((to.y - point.y) * along.x - (to.x - point.x) * along.y) }
        : found;
    }
  };
}
