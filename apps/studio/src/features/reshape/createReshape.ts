import type { Point } from '@taperpaint/core/camera';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { createEffect, createMemo, createSignal } from 'solid-js';
import { openPath, type PathLine } from '../pen';
import type { PlacedShape, Shapes } from '../shapes';
import { heldStretches, holdLines, pushLine, sampleLines, type HeldLine, type SampledLine } from './pushLines';
import { rubLines, type ReshapeKind, type RubKind } from './rubLines';

/**
 * The reshaping part of the shape tool: works on the outline of the selected shape with a round brush, without its points
 * and handles. A push takes what lies in the circle around the press along, the middle of it all the way. Pressed on, an
 * outline goes alone; from beside it, all that is in the circle goes, such as both sides of an arm. The other ways rub
 * what the brush goes over: smooth it, or make its line wider or thinner; Shift smooths in place of a push, and turns
 * wider and thinner around. Each drag is one undo step. A tap selects the shape under it, and a drag on another shape takes that where it does not reach the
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
  const [kind, setKind] = createSignal<ReshapeKind>('push');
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
    return shape && (shape.stroke || !needsLine(kind())) ? linesOf(shape, options.scale()) : undefined;
  });

  return {
    /** What a drag does. */
    kind,
    setKind(next: ReshapeKind) {
      setKind(next);
    },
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
        stretches: pointer && lines ? heldStretches(hold(lines, pointer, kind() === 'push')) : [], outline: lines?.map(({ curves }) => curves.flat()) ?? []
      };
    }),
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'altKey' | 'pointerType'>) => options.active() && shapes.canvasAction.enabled(event),
      run(point: Point, { shiftKey }: { shiftKey: boolean } = { shiftKey: false }) {
        contact = undefined;
        if (!options.canEdit()) {
          return;
        }

        const does = shiftKey ? withShift[kind()] : kind();
        const own = shapes.held();
        const taken = own && take(own, point, does);
        const other = taken ? undefined : shapes.under(point);
        // A shape that was not selected yet is, and goes along with this drag already.
        if (other) {
          void shapes.select(other);
        }

        // A brush may come to the selected shape from beside it.
        contact = {
          from: point, moved: false, beside: !taken && !other,
          taken: taken ?? (other ? take(other, point, does) : own && does !== 'push' ? take(own, point, does, true) : undefined)
        };
      },
      move(point: Point) {
        if (!contact) {
          return;
        }

        contact.moved ||= Math.hypot(point.x - contact.from.x, point.y - contact.from.y) * options.scale() > tapSlop;
        if (contact.moved && contact.taken) {
          const { from, taken } = contact;
          setDrag({ at: point, stretches: [] });
          const lines = taken.to({ x: point.x - from.x, y: point.y - from.y }, point);
          if (lines) {
            contact.change = { layerId: taken.at.layerId, shape: taken.close(lines) };
            shapes.show(contact.change);
          }
        }
      },
      end(cancelled: boolean) {
        const ended = contact;
        contact = undefined;
        setDrag(undefined);
        if (ended?.change) {
          const { taken, change } = ended;
          void (cancelled ? shapes.revert() : shapes.put(taken?.done ? { ...change, shape: taken.close(taken.done()) } : change));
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

  /** What a drag of `kind` from `point` on does to a shape; undefined where it reaches nothing of it there, unless `anyway`. */
  function take(at: PlacedShape, point: Point, kind: ReshapeKind, anyway = false): Taken | undefined {
    const path = openPath(at.shape);
    if (!path || (needsLine(kind) && !at.shape.stroke)) {
      return undefined;
    }

    const scale = options.scale();
    const sampled = sampleLines(path.lines, sampleStep / scale);
    const held = hold(sampled, point, kind === 'push');
    if (!anyway && !held.some(({ weights }) => weights.some((own) => own.some((weight) => weight > 0)))) {
      return undefined;
    }

    if (kind === 'push') {
      return { at, close: path.close, to: (by) => held.map((line) => pushLine(line, by, tolerance / scale)) };
    }

    const rub = rubLines(sampled, kind, point, shapes.settings().reach / scale, sampleStep / scale);
    return {
      at, close: path.close,
      to(_, point) {
        rub.to(point);
        return rub.touched() ? rub.result(tolerance / scale, true) : undefined;
      },
      done: () => rub.result(tolerance / scale)
    };
  }

  /** What of `lines` the brush reaches, for a push only the one that is pressed on if there is one. */
  function hold(lines: readonly SampledLine[], center: Point, alone: boolean): HeldLine[] {
    return holdLines(lines, { center, radius: shapes.settings().reach / options.scale() }, alone ? pressReach / options.scale() : -1);
  }
}

export type Reshape = ReturnType<typeof createReshape>;

/** What the canvas shows of the brush. */
export type ReshapeView = {
  /** The middle of the brush, while a pointer is there, and how far around it that reaches, in CSS pixels. */
  circle?: Point;
  reach: number;
  /** The parts of the outline that go along, and the whole outline while nothing is dragged. */
  stretches: readonly (readonly Point[])[];
  outline?: readonly (readonly Point[])[];
};

type Taken = {
  at: PlacedShape; close: NonNullable<ReturnType<typeof openPath>>['close'];
  /** Its lines after a drag that went as far as `by` and is at `point`; undefined as long as that did nothing. */
  to: (by: Point, point: Point) => PathLine[] | undefined;
  /** The same lines with as few points as they need, once the drag is over; undefined where `to` gave them so. */
  done?: () => PathLine[];
};
type Contact = {
  from: Point; taken: Taken | undefined; moved: boolean; change?: PlacedShape;
  /** It is neither on a shape nor near the selected one. */
  beside: boolean;
};

function linesOf(shape: VectorShape, scale: number): SampledLine[] | undefined {
  const path = openPath(shape);
  return path && sampleLines(path.lines, sampleStep / scale);
}

/** Whether a drag of `kind` works on the width of a line, which a shape without one lacks. */
function needsLine(kind: ReshapeKind): boolean {
  return kind === 'widen' || kind === 'thin';
}

const withShift: Record<ReshapeKind, RubKind> = { push: 'smooth', smooth: 'smooth', widen: 'thin', thin: 'widen' };

/** How near to an outline a press is on it, in CSS pixels. */
const pressReach = 9;
/** How far apart the points are that an outline is pushed by, in CSS pixels. */
const sampleStep = 3;
/** How far the new curves may be from the pushed outline, in CSS pixels: less than shows. */
const tolerance = 0.25;
/** How far a contact moves before it is a drag, in CSS pixels. */
const tapSlop = 4;
