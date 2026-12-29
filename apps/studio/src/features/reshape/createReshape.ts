import type { Point } from '@taperpaint/core/camera';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { createEffect, createMemo, createSignal } from 'solid-js';
import { openPath, type PathLine } from '../pen';
import type { PlacedShape, Shapes } from '../shapes';
import { heldStretches, holdLines, pinchLine, pushLine, sampleLines, twirlLine, type HeldLine, type SampledLine } from './pushLines';
import { rubLines, type ReshapeKind, type RubKind } from './rubLines';

/**
 * The reshaping part of the shape tool: works on the outline of the selected shape with a round brush, without its points
 * and handles. A push takes what lies in the circle around the press along, the middle of it all the way. Pressed on, an
 * outline goes alone; from beside it, all that is in the circle goes, such as both sides of an arm. A twirl turns that
 * around the press, and a pinch draws it together or blows it up, as far as the drag goes to one side or the other. The
 * remaining ways rub what the brush goes over: smooth it, or make its line wider or thinner. Shift smooths in place of all
 * that, and turns wider and thinner around. Each drag is one undo step. A tap selects the shape under it, and a drag on
 * another shape takes that where it does not reach the selected one. Touch keeps navigating.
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
  /** Document point to CSS pixels of the canvas. */
  toScreen: (point: Point) => Point;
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
          taken: taken ?? (other ? take(other, point, does) : own && isRub(does) ? take(own, point, does, true) : undefined)
        };
      },
      move(point: Point) {
        if (!contact) {
          return;
        }

        contact.moved ||= Math.hypot(point.x - contact.from.x, point.y - contact.from.y) * options.scale() > tapSlop;
        if (contact.moved && contact.taken) {
          const { from, taken } = contact;
          setDrag({ at: taken.stays ? from : point, stretches: [] });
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
          void (cancelled ? shapes.revert() : shapes.put({ ...change, shape: taken!.close(taken!.done()) }));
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
    // A twirl draws the points far apart.
    const sampled = sampleLines(path.lines, sampleStep / scale / (kind === 'twirl' ? 3 : 1));
    const held = hold(sampled, point, kind === 'push');
    if (!anyway && !held.some(({ weights }) => weights.some((own) => own.some((weight) => weight > 0)))) {
      return undefined;
    }

    /** Shows `remade` lines as the drag goes on, and keeps them with as few points as they need. */
    const dragged = (remade: (by: Point, to: Point, rough: boolean) => PathLine[]): Omit<Taken, 'stays'> => {
      let last: [by: Point, to: Point] | undefined;
      return {
        at, close: path.close,
        to(...now) {
          last = now;
          return remade(...now, true);
        },
        done: () => remade(...last!, false)
      };
    };
    if (kind === 'push') {
      return dragged((by, _, rough) => held.map((line) => pushLine(line, by, tolerance / scale, rough)));
    }

    if (!isRub(kind)) {
      const start = options.toScreen(point);
      // What turns to the right on the screen turns to the left on a mirrored drawing.
      const [right, down] = [{ x: point.x + 1, y: point.y }, { x: point.x, y: point.y + 1 }].map(options.toScreen) as [Point, Point];
      const mirrored = (right.x - start.x) * (down.y - start.y) < (right.y - start.y) * (down.x - start.x) ? -1 : 1;
      const bounded = (value: number, most: number) => Math.max(-most, Math.min(most, value));
      const { reach } = shapes.settings();
      return {
        stays: true, ...dragged((_, to, rough) => {
          const far = (options.toScreen(to).x - start.x) / reach;
          return held.map((line) => (kind === 'twirl'
            ? twirlLine(line, bounded(far * twirl, 2 * Math.PI) * mirrored, tolerance / scale, rough)
            : pinchLine(line, bounded(far * pinch, mostPinch), tolerance / scale, rough)));
        })
      };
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
  /** The brush stays where it was pressed. */
  stays?: true;
  /** The same lines with as few points as they need, once the drag is over. */
  done: () => PathLine[];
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

function isRub(kind: ReshapeKind): kind is RubKind {
  return kind === 'smooth' || needsLine(kind);
}

const withShift: Record<ReshapeKind, RubKind> = { push: 'smooth', twirl: 'smooth', pinch: 'smooth', smooth: 'smooth', widen: 'thin', thin: 'widen' };

/** How far a drag as long as the brush reaches turns the middle, in radians. */
const twirl = Math.PI / 2;
/** How much such a drag blows the middle up, as a power of e, and the most of that. */
const pinch = 0.8;
const mostPinch = 2;
/** How near to an outline a press is on it, in CSS pixels. */
const pressReach = 9;
/** How far apart the points are that an outline is pushed by, in CSS pixels. */
const sampleStep = 3;
/** How far the new curves may be from the pushed outline, in CSS pixels: less than shows. */
const tolerance = 0.25;
/** How far a contact moves before it is a drag, in CSS pixels. */
const tapSlop = 4;
