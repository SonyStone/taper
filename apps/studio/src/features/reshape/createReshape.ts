import type { Point } from '@taperpaint/core/camera';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { createEffect, createMemo, createSignal } from 'solid-js';
import { openPath } from '../pen';
import type { PlacedShape, Shapes } from '../shapes';
import { heldStretches, holdLines, pushLine, sampleLines, type HeldLine, type SampledLine } from './pushLines';

/**
 * The reshaping part of the shape tool: pushes the outline of the selected shape as if it were soft, without its points
 * and handles. A drag takes what lies in a circle around the press along, the middle of it all the way. Pressed on, an
 * outline goes alone; from beside it, all that is in the circle goes, such as both sides of an arm. Each drag is one
 * undo step. A tap selects the shape under it, and a drag on another shape takes that where it does not reach the
 * selected one. Touch keeps navigating.
 * Must be created within a Solid owner.
 */
export function createReshape(options: {
  /** The shape tool is active with reshaping chosen. */
  active: () => boolean;
  shapes: Pick<Shapes, 'held' | 'selected' | 'under' | 'select' | 'deselect' | 'show' | 'revert' | 'put' | 'settings'> & {
    canvasAction: Pick<Shapes['canvasAction'], 'enabled'>;
  };
  /** Where a pen or a mouse is over the drawing without pressing, if one is. */
  hovered: () => Point | undefined;
  /** CSS pixels a document pixel takes. */
  scale: () => number;
  canEdit: () => boolean;
}) {
  const { shapes } = options;
  const [drag, setDrag] = createSignal<{ at: Point; stretches: readonly (readonly Point[])[] }>();
  let contact: Contact | undefined;

  createEffect(options.active, (active) => {
    if (!active) {
      contact = undefined;
      setDrag(undefined);
    }
  });

  /** The lines of the selected shape, which a pointer over them asks for again and again. */
  const sampled = createMemo(() => {
    const shape = options.active() ? shapes.selected() : undefined;
    return shape && linesOf(shape, options.scale());
  });

  return {
    /** What the canvas shows: the circle of the push and what of the outline it takes, or would. */
    view: createMemo((): ReshapeView | undefined => {
      if (!options.active()) {
        return undefined;
      }

      const held = drag();
      const { reach } = shapes.settings();
      if (held) {
        return { circle: held.at, reach, stretches: held.stretches };
      }

      const pointer = options.hovered();
      const lines = sampled();
      return {
        reach, ...(pointer && { circle: pointer }),
        stretches: pointer && lines ? heldStretches(hold(lines, pointer)) : [], outline: lines?.map(({ curves }) => curves.flat()) ?? []
      };
    }),
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'altKey' | 'pointerType'>) => options.active() && shapes.canvasAction.enabled(event),
      run(point: Point) {
        contact = undefined;
        if (!options.canEdit()) {
          return;
        }

        const own = shapes.held();
        const taken = own && take(own, point);
        const other = taken ? undefined : shapes.under(point);
        // A shape that was not selected yet is, and goes along with this drag already.
        if (other) {
          void shapes.select(other);
        }

        contact = { from: point, moved: false, taken: taken ?? (other && take(other, point)), beside: !taken && !other };
      },
      move(point: Point) {
        if (!contact) {
          return;
        }

        contact.moved ||= Math.hypot(point.x - contact.from.x, point.y - contact.from.y) * options.scale() > tapSlop;
        if (contact.moved && contact.taken) {
          const { from, taken } = contact;
          const by = { x: point.x - from.x, y: point.y - from.y };
          contact.change = { layerId: taken.at.layerId, shape: taken.close(taken.lines.map((line) => pushLine(line, by, tolerance / options.scale()))) };
          setDrag({ at: point, stretches: [] });
          shapes.show(contact.change);
        }
      },
      end(cancelled: boolean) {
        const ended = contact;
        contact = undefined;
        setDrag(undefined);
        if (ended?.change) {
          void (cancelled ? shapes.revert() : shapes.put(ended.change));
        } else if (ended && !cancelled && !ended.moved) {
          const under = shapes.under(ended.from);
          if (under) {
            void shapes.select(under);
          } else if (ended.beside) {
            shapes.deselect();
          }
        }
      }
    }
  };

  /** What of a shape a push at `point` takes; undefined where it takes nothing. */
  function take(at: PlacedShape, point: Point): Taken | undefined {
    const path = openPath(at.shape);
    const lines = path && hold(sampleLines(path.lines, sampleStep / options.scale()), point);
    return path && lines?.some(({ weights }) => weights.some((own) => own.some((weight) => weight > 0))) ? { at, lines, close: path.close } : undefined;
  }

  function hold(lines: readonly SampledLine[], center: Point): HeldLine[] {
    return holdLines(lines, { center, radius: shapes.settings().reach / options.scale() }, pressReach / options.scale());
  }
}

export type Reshape = ReturnType<typeof createReshape>;

/** What the canvas shows of a push. */
export type ReshapeView = {
  /** The middle of the push, while a pointer is there, and how far around it that reaches, in CSS pixels. */
  circle?: Point;
  reach: number;
  /** The parts of the outline that go along, and the whole outline while nothing is dragged. */
  stretches: readonly (readonly Point[])[];
  outline?: readonly (readonly Point[])[];
};

type Taken = { at: PlacedShape; lines: HeldLine[]; close: NonNullable<ReturnType<typeof openPath>>['close'] };
type Contact = {
  from: Point; taken: Taken | undefined; moved: boolean; change?: PlacedShape;
  /** It is neither on a shape nor near the selected one. */
  beside: boolean;
};

function linesOf(shape: VectorShape, scale: number): SampledLine[] | undefined {
  const path = openPath(shape);
  return path && sampleLines(path.lines, sampleStep / scale);
}

/** How near to an outline a press is on it, in CSS pixels. */
const pressReach = 9;
/** How far apart the points are that an outline is pushed by, in CSS pixels. */
const sampleStep = 3;
/** How far the new curves may be from the pushed outline, in CSS pixels: less than shows. */
const tolerance = 0.25;
/** How far a contact moves before it is a drag, in CSS pixels. */
const tapSlop = 4;
