import type { Sample } from '@taperpaint/core/brush';
import type { Point } from '@taperpaint/core/camera';
import type { CanvasStrokeCommand } from '@taperpaint/core/input';
import { perspectiveDirection, type Perspective } from './perspective';

/**
 * Straightens strokes along the perspective guide before they reach the engine, so every brush, the eraser, masks and
 * symmetry follow it alike. `guide` passes each command of a stroke on, or keeps it: the stroke's first point is drawn
 * where the pen lands, and the next ones wait until the pen has gone {@link decidingDistance} CSS pixels, which tells the
 * line it sets out on. From then on the stroke keeps to that line, however the hand moves, there and back. A stroke that
 * ends before that is a mark of its own and stays as drawn.
 */
export function createStrokeGuide(options: {
  /** The guide as last set. */
  perspective: () => Perspective;
  send: (command: CanvasStrokeCommand) => void;
}) {
  let stroke: { start: Sample; zoom: number; waiting: Sample[]; direction?: Point } | undefined;

  return {
    /** Whether the stroke in progress follows the guide, or may yet: its shape is not the hand's. */
    guiding: () => stroke !== undefined,
    guide(command: CanvasStrokeCommand) {
      if (command.type === 'begin') {
        const { on, snap, points } = options.perspective();
        const start = command.samples.at(-1);
        stroke = on && snap && points.length && start ? { start, zoom: command.zoom ?? 1, waiting: [] } : undefined;
        options.send(command);
        return;
      }

      const guided = stroke;
      if (!guided) {
        options.send(command);
        return;
      }

      if (command.type === 'end') {
        stroke = undefined;
        if (!guided.direction && guided.waiting.length) {
          options.send({ type: 'samples', samples: guided.waiting });
        }

        options.send(command);
        return;
      }

      if (guided.direction) {
        options.send(along(command, guided.start, guided.direction));
        return;
      }

      guided.waiting.push(...command.samples);
      const last = guided.waiting.at(-1);
      const move = last && { x: last.x - guided.start.x, y: last.y - guided.start.y };
      if (move && Math.hypot(move.x, move.y) * guided.zoom >= decidingDistance) {
        const samples = guided.waiting;
        guided.direction = perspectiveDirection(options.perspective().points, guided.start, move);
        guided.waiting = [];
        options.send(guided.direction ? along({ ...command, samples }, guided.start, guided.direction) : { ...command, samples });
      }
    }
  };
}

/** `command` with its points on the line through `start`, each at the foot of its perpendicular. */
function along(command: Extract<CanvasStrokeCommand, { type: 'samples' }>, start: Point, direction: Point) {
  const place = <T extends Point>(point: T): T => {
    const distance = (point.x - start.x) * direction.x + (point.y - start.y) * direction.y;
    return { ...point, x: start.x + direction.x * distance, y: start.y + direction.y * distance };
  };
  return {
    ...command,
    samples: command.samples.map(place),
    ...(command.predicted && { predicted: command.predicted.map(place) })
  };
}

/** How far the pen goes, in CSS pixels, before its heading tells one line from another rather than how it landed. */
export const decidingDistance = 10;
