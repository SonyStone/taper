import { moveShapeBy, outlineBounds, shapeBounds, type VectorShape } from '@taperpaint/core/vectorShapes';

/** Where shapes go among those of their layer: over or under all others, or past the next one they reach. */
export type OrderStep = (typeof orderSteps)[number];
export const orderSteps = ['front', 'forward', 'backward', 'back'] as const;

/**
 * `shapes`, bottom to top, with the `chosen` ones moved, which keep their order among each other. A step `forward` or
 * `backward` goes past the next other shape whose bounds meet those of a chosen one, since passing any other shows
 * nothing. Undefined where nothing would move.
 */
export function reordered(shapes: readonly VectorShape[], chosen: ReadonlySet<string>, step: OrderStep): readonly VectorShape[] | undefined {
  if (step === 'back' || step === 'backward') {
    return reordered([...shapes].reverse(), chosen, step === 'back' ? 'front' : 'forward')?.slice().reverse();
  }

  const next = step === 'front'
    ? [...shapes.filter(({ id }) => !chosen.has(id)), ...shapes.filter(({ id }) => chosen.has(id))]
    : steppedForward(shapes, chosen);
  return next.some((shape, index) => shape !== shapes[index]) ? next : undefined;
}

function steppedForward(shapes: readonly VectorShape[], chosen: ReadonlySet<string>): VectorShape[] {
  const own = shapes.filter(({ id }) => chosen.has(id)).map(shapeBounds);
  const met = new Set(shapes.filter((shape) => {
    const { left, top, right, bottom } = shapeBounds(shape);
    return !chosen.has(shape.id) && own.some((other) => other.left < right && other.right > left && other.top < bottom && other.bottom > top);
  }));
  const order = [...shapes];
  /** The place of the chosen shape above, which the next one stays below. */
  let limit = order.length;
  for (let at = order.length - 1; at >= 0; at--) {
    const shape = order[at]!;
    if (chosen.has(shape.id)) {
      const passed = order.findIndex((other, index) => index > at && index < limit && met.has(other));
      if (passed >= 0) {
        order.splice(at, 1);
        order.splice(passed, 0, shape);
      }

      limit = passed < 0 ? at : passed;
    }
  }

  return order;
}

/**
 * `shapes`, bottom to top, with the `chosen` ones, in their order, right above or below the one called `target`.
 * Undefined where nothing would move, and beside one of the chosen ones.
 */
export function movedBeside(
  shapes: readonly VectorShape[], chosen: ReadonlySet<string>, target: string, side: 'above' | 'below'
): readonly VectorShape[] | undefined {
  const others = shapes.filter(({ id }) => !chosen.has(id));
  const at = others.findIndex(({ id }) => id === target);
  if (at < 0) {
    return undefined;
  }

  const next = others.toSpliced(side === 'above' ? at + 1 : at, 0, ...shapes.filter(({ id }) => chosen.has(id)));
  return next.some((shape, index) => shape !== shapes[index]) ? next : undefined;
}

/** How shapes are lined up: by a side or the middle of the box around all of them, or with even gaps from left to right or top to bottom. */
export type Alignment = (typeof alignments)[number];
export const alignments = ['left', 'center', 'right', 'top', 'middle', 'bottom', 'gaps-x', 'gaps-y'] as const;

/** How many shapes an alignment takes: with two there is one gap, which is even. */
export const alignedAtLeast = (how: Alignment) => (how === 'gaps-x' || how === 'gaps-y' ? 3 : 2);

/**
 * `shapes` lined up on the drawing by their outlines, without their lines. The box around all of them stays, and even
 * gaps keep the order of the middles; shapes too large for the box overlap evenly. Undefined where nothing would move.
 */
export function aligned(shapes: readonly VectorShape[], how: Alignment): readonly VectorShape[] | undefined {
  if (shapes.length < alignedAtLeast(how)) {
    return undefined;
  }

  const across = how === 'left' || how === 'center' || how === 'right' || how === 'gaps-x';
  const spans = shapes.map((shape) => {
    const { left, top, right, bottom } = outlineBounds(shape);
    return across ? { start: left, end: right } : { start: top, end: bottom };
  });
  const start = Math.min(...spans.map((span) => span.start));
  const end = Math.max(...spans.map((span) => span.end));
  const places = how === 'gaps-x' || how === 'gaps-y' ? spread(spans, start, end) : spans.map((span) => {
    const length = span.end - span.start;
    return how === 'left' || how === 'top' ? start : how === 'right' || how === 'bottom' ? end - length : (start + end - length) / 2;
  });
  const moves = places.map((place, index) => place - spans[index]!.start);
  return moves.some((move) => Math.abs(move) > rounding)
    ? shapes.map((shape, index) => (across ? moveShapeBy(shape, moves[index]!, 0) : moveShapeBy(shape, 0, moves[index]!)))
    : undefined;
}

/** Where each of `spans` starts for all of them to go from `start` to `end` with even gaps. */
function spread(spans: readonly Span[], start: number, end: number): number[] {
  const gap = (end - start - spans.reduce((sum, span) => sum + span.end - span.start, 0)) / (spans.length - 1);
  const places: number[] = [];
  let at = start;
  for (const [index, span] of [...spans.entries()].sort(([, a], [, b]) => a.start + a.end - b.start - b.end)) {
    places[index] = at;
    at += span.end - span.start + gap;
  }

  return places;
}

type Span = { start: number; end: number };

/** What sums of places may be off by, in pixels of the drawing. */
const rounding = 1e-6;
