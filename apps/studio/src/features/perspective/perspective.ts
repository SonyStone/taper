import type { Point } from '@taperpaint/core/camera';
import { defineDocumentFeature } from '@taperpaint/core/composition/documentFeature';
import { z } from 'zod';

const point = z.object({ x: z.number().finite(), y: z.number().finite() });

/**
 * A drawing's perspective guide: up to three points, in document pixels, where parallel edges of what is drawn meet.
 * None until the guide is first switched on.
 */
export const perspectiveSchema = z.object({
  /** The guide shows, and strokes follow it while `snap` is on too. */
  on: z.boolean(),
  /** A stroke goes straight along the line of the guide it sets out on; see `perspectiveDirection`. */
  snap: z.boolean(),
  points: z.array(point).max(3)
});
export type Perspective = z.infer<typeof perspectiveSchema>;

/** Off: the guide of a drawing that has never had one, and holds nothing of it. */
export function defaultPerspective(): Perspective {
  return { on: false, snap: true, points: [] };
}

/**
 * The guide as a document feature: saved with the drawing and outside its undo history, replaced whole by a command.
 * The engine only keeps it: strokes reach it already straightened (`createStrokeGuide`).
 */
export const perspectiveFeature = defineDocumentFeature({
  id: 'perspective',
  parse: (input: unknown): Perspective => perspectiveSchema.parse(input),
  commands: {
    parse: (input: unknown): Perspective => perspectiveSchema.parse(input),
    apply: (_previous, next) => next
  }
});

/**
 * The unit vector along which a stroke from `start` that heads by `move` goes straight: of the lines through `start`
 * the guide has, the one nearest to the heading, in its sense. Each point has a line through `start`. With one point,
 * edges that face the viewer are level and upright; with two, only the uprights stay parallel, square to the horizon;
 * with three nothing does. Undefined without points or a heading.
 */
export function perspectiveDirection(points: readonly Point[], start: Point, move: Point): Point | undefined {
  const horizon = horizonDirection(points);
  const lines = [
    ...points.map(({ x, y }) => ({ x: x - start.x, y: y - start.y })),
    ...(points.length === 1 ? [horizon] : []),
    ...(points.length === 1 || points.length === 2 ? [{ x: -horizon.y, y: horizon.x }] : [])
  ];
  let nearest: { line: Point; along: number } | undefined;
  for (const { x, y } of lines) {
    const length = Math.hypot(x, y);
    if (!length) {
      continue;
    }

    const line = { x: x / length, y: y / length };
    const along = line.x * move.x + line.y * move.y;
    if (Math.abs(along) > Math.abs(nearest?.along ?? 0)) {
      nearest = { line, along };
    }
  }

  return nearest && (nearest.along < 0 ? { x: -nearest.line.x, y: -nearest.line.y } : nearest.line);
}

/** The direction of the horizon, a unit vector: through the first two points, or level where there is one. */
export function horizonDirection([a, b]: readonly Point[]): Point {
  const length = a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
  return length ? { x: (b!.x - a!.x) / length, y: (b!.y - a!.y) / length } : { x: 1, y: 0 };
}

/**
 * The directions, in radians, of the lines drawn from `from` over the view with these `corners`, in document pixels.
 * The lines stand at the same angles whatever the view shows, `coarseStep` apart, and between them come others, each time
 * halfway, until the view holds enough of them: a point far from the view would send only one or two through it.
 */
export function guideAngles(from: Point, corners: readonly Point[]): number[] {
  const middle = corners.reduce((sum, { x, y }) => ({ x: sum.x + x / corners.length, y: sum.y + y / corners.length }), { x: 0, y: 0 });
  const heading = Math.atan2(middle.y - from.y, middle.x - from.x);
  // Angles from the heading to the corners. The view lies all around a point within it.
  const turns = corners.map(({ x, y }) => {
    const turn = Math.atan2(y - from.y, x - from.x) - heading;
    return Math.atan2(Math.sin(turn), Math.cos(turn));
  });
  const [first, last] = encloses(corners, from) ? [heading - Math.PI, heading + Math.PI] : [heading + Math.min(...turns), heading + Math.max(...turns)];
  let step = coarseStep;
  while ((last - first) / step < fewestLines && step > finestStep) {
    step /= 2;
  }

  const angles: number[] = [];
  for (let index = Math.ceil(first / step); index * step < last; index += 1) {
    angles.push(index * step);
  }

  return angles;
}

/** Whether `point` lies within the convex outline `corners`: on one side of every edge. */
function encloses(corners: readonly Point[], point: Point) {
  const sides = corners.map((a, index) => {
    const b = corners[(index + 1) % corners.length]!;
    return (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);
  });
  return sides.every((side) => side > 0) || sides.every((side) => side < 0);
}

const coarseStep = Math.PI / 24;
/** Lines closer than this meet too far away to look like perspective. */
const finestStep = coarseStep / 4096;
const fewestLines = 9;
