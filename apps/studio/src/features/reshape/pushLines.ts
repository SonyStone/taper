import { curvePoint, nearestOnCurve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import { alongCurve } from '@taperpaint/core/vectorWidths';
import { curveCount, evenCurve, type PathLine } from '../pen';
import { remakeLine } from './remakeLine';

/** Lines as points close to each other, to be pushed again and again; `step` is about how far apart those are. */
export function sampleLines(lines: readonly PathLine[], step: number): SampledLine[] {
  return lines.map((line) => ({
    line,
    curves: Array.from({ length: curveCount(line) }, (_, index) => {
      const curve = evenCurve(line, index);
      const [a, b, c, d] = curve;
      const steps = Math.min(400, Math.max(12, Math.ceil((away(a, b) + away(b, c) + away(c, d)) / step)));
      return Array.from({ length: steps + 1 }, (_, place) => curvePoint(curve, place / steps));
    })
  }));
}

export type SampledLine = { line: PathLine; /** The points of each curve, from its start to its end. */ curves: Point[][] };

/** A round push: what lies at `center` goes all the way, and less the farther it is, down to nothing at `radius`. */
export type Push = { center: Point; radius: number };

/**
 * What `push` takes hold of. Of a line that is pressed on, which `on` says within that distance, only the stretch
 * around the press goes, and what else is under the push stays; otherwise all of it does.
 */
export function holdLines(lines: readonly SampledLine[], push: Push, on: number): HeldLine[] {
  const reach = (point: Point) => {
    const share = ((point.x - push.center.x) ** 2 + (point.y - push.center.y) ** 2) / push.radius ** 2;
    return share < 1 ? (1 - share) ** 2 : 0;
  };
  const held = lines.map(({ line, curves }) => ({ line, curves, weights: curves.map((points) => points.map(reach)), push }));
  const pressed = lines.flatMap(({ line }, index) => Array.from({ length: curveCount(line) }, (_, curve) => ({
    index, curve, ...nearestOnCurve(evenCurve(line, curve), push.center)
  }))).reduce<{ index: number; curve: number; t: number; distance: number } | undefined>((best, next) => (best && best.distance <= next.distance ? best : next), undefined);
  if (!pressed || pressed.distance > on) {
    return held;
  }

  return held.map((own, index) => ({
    ...own, weights: index === pressed.index ? stretch(own, pressed.curve, pressed.t) : own.weights.map((weights) => weights.map(() => 0))
  }));
}

export type HeldLine = SampledLine & { /** How far each of the points goes along with the push, from 0 to 1. */ weights: number[][]; push: Push };

/** The stretches of lines that go along, each as its points. */
export function heldStretches(lines: readonly HeldLine[]): Point[][] {
  return lines.flatMap(({ curves, weights }) => {
    const stretches: Point[][] = [];
    let last: Point[] | undefined;
    curves.forEach((points, curve) => points.forEach((point, place) => {
      if (!weights[curve]![place]) {
        last = undefined;
      } else if (last) {
        last.push(point);
      } else {
        last = [point];
        stretches.push(last);
      }
    }));
    return stretches.filter((points) => points.length > 1);
  });
}

/**
 * `held` pushed by `by`. Curves that go along are made anew, with as few points as follow the push within `tolerance`:
 * bends stay the points they are, and smooth points come and go. The rest of the line is as it was.
 */
export function pushLine(held: HeldLine, by: Point, tolerance: number): PathLine {
  const { line, curves, weights, push } = held;
  const goes = weights.map((own) => own.some((weight) => weight > 0));
  if (!goes.some((one) => one) || (!by.x && !by.y)) {
    return line;
  }

  const moved = (point: Point, weight: number) => ({ x: point.x + by.x * weight, y: point.y + by.y * weight });
  const pushed = (point: Point) => {
    const share = ((point.x - push.center.x) ** 2 + (point.y - push.center.y) ** 2) / push.radius ** 2;
    return moved(point, share < 1 ? (1 - share) ** 2 : 0);
  };
  /** The way the pushed line leaves the place `t` of a curve. */
  const along = (curve: number, t: 0 | 1, held: boolean): Point => {
    const own = evenCurve(line, curve);
    const way = alongCurve(own, t);
    const at = curvePoint(own, t);
    const sign = t ? -1 : 1;
    if (!held) {
      return { x: way.x * sign, y: way.y * sign };
    }

    const small = push.radius * 1e-3;
    const [a, b] = [pushed(at), pushed({ x: at.x + way.x * small * sign, y: at.y + way.y * small * sign })];
    const length = away(a, b);
    return length > 1e-12 ? { x: (b.x - a.x) / length, y: (b.y - a.y) / length } : { x: way.x * sign, y: way.y * sign };
  };

  return remakeLine({
    line, goes, isBend: (index) => !line.nodes[index]!.smooth,
    curves: curves.map((points, curve) => points.map((point, place) => moved(point, weights[curve]![place]!))),
    along: (curve, end) => along(curve, end, weights[curve]!.at(end ? -1 : 0)! > 0),
    node(index) {
      const { in: _, out: __, ...own } = line.nodes[index]!;
      return { ...own, ...moved(own, weights[index]?.[0] ?? weights[index - 1]!.at(-1)!) };
    }
  }, tolerance);
}

/** The weights of a line of which only the stretch around the place `t` of a curve goes along. */
function stretch({ line, curves, weights }: HeldLine, curve: number, t: number): number[][] {
  const flat = weights.flatMap((own, index) => own.map((weight, place) => ({ weight, index, place })));
  const start = flat.findIndex(({ index, place }) => index === curve && place === Math.round(t * (curves[curve]!.length - 1)));
  const kept = new Set<number>();
  for (const way of [1, -1]) {
    for (let step = 0; step < flat.length; step++) {
      const at = start + way * step;
      const index = line.closed ? ((at % flat.length) + flat.length) % flat.length : at;
      if (!flat[index]?.weight) {
        break;
      }

      kept.add(index);
    }
  }

  const result = weights.map((own) => own.map(() => 0));
  kept.forEach((index) => {
    const { weight, index: own, place } = flat[index]!;
    result[own]![place] = weight;
  });
  return result;
}

function away(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
