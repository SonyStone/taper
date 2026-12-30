import type { Point } from '@taperpaint/core/camera';
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import type { ShapeMatrix, VectorShape } from '@taperpaint/core/vectorShapes';
import { createEffect, createMemo, createSignal } from 'solid-js';
import type { Shapes } from '../shapes';

/**
 * Puts the selected shapes in place by two lines: the first is drawn on them, the second where that is to lie. They move,
 * turn and grow so that the one comes to the other, which shows while the second is drawn, and are kept so in one undo step
 * as it ends. Without growing, only the start and the direction of the second line count. Ends of the lines snap to the
 * outlines they are drawn on, unless shapes snap to nothing. It ends by itself when the shapes change or others are
 * selected. Touch keeps navigating. Must be created within a Solid owner.
 */
export function createTwoLines(options: {
  /** The shape tool is active and takes hold of shapes. */
  active: () => boolean;
  shapes: Pick<Shapes, 'chosen' | 'nearOutline' | 'showPlaced' | 'putPlaced' | 'revert'> & { canvasAction: Pick<Shapes['canvasAction'], 'enabled'> };
  /** CSS pixels a document pixel takes. */
  scale: () => number;
  canEdit: () => boolean;
}) {
  const { shapes } = options;
  const [shown, show] = createSignal<Work>();
  const [keepsSize, setKeepsSize] = createSignal(false);
  /** The same between an event and Solid's next flush. */
  let now: Work | undefined;
  let sized = false;
  let contact: { from: Point; start: Point; moved: boolean } | undefined;

  createEffect(() => shown() && { of: shown()!.of, second: shown()!.second, chosen: options.active() ? shapes.chosen() : [] }, (found) => {
    // While the second line is drawn the selected shapes are where that has them. The engine may send the same ones again.
    if (found && !found.second && found.of !== found.chosen && JSON.stringify(found.of) !== JSON.stringify(found.chosen)) {
      release();
    }
  });

  return {
    /** The lines there are, the one being drawn among them; undefined while shapes are not put in place. */
    view: createMemo((): TwoLinesView | undefined => {
      const work = shown();
      return work && { first: work.first, second: work.second, places: work.places, snaps: work.snaps, keepsSize: keepsSize() };
    }),
    start() {
      const of = shapes.chosen();
      // The tool may only be on its way; without it this ends with Solid's next flush.
      if (of.length && options.canEdit()) {
        set({ of, places: false, snaps: [] });
      }
    },
    /** Whether the shapes stay as large as they are. */
    setKeepsSize(on: boolean) {
      sized = on;
      setKeepsSize(on);
    },
    release,
    /** Undo of the first line; false when the drawing's own history is next. */
    step(direction: 'undo' | 'redo'): boolean {
      if (!now) {
        return false;
      }

      if (direction === 'undo') {
        back();
      }

      return true;
    },
    /** Takes back the first line, or else ends it all. */
    back,
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'altKey' | 'pointerType'>) => now !== undefined && shapes.canvasAction.enabled(event),
      run(point: Point) {
        contact = now && { from: point, start: near(point).point, moved: false };
      },
      move(point: Point) {
        if (!contact || !now) {
          return;
        }

        contact.moved ||= Math.hypot(point.x - contact.from.x, point.y - contact.from.y) * options.scale() > tapSlop;
        if (!contact.moved) {
          return;
        }

        const { point: end, snaps } = near(point);
        const line: Line = [contact.start, end];
        const started = near(contact.from).snaps ? [contact.start] : [];
        const next = { ...now, snaps: [...started, ...(snaps ? [end] : [])] };
        if (!now.places) {
          set({ ...next, first: line });
          return;
        }

        set({ ...next, second: line });
        const matrix = between(now.first!, line, sized);
        if (matrix) {
          shapes.showPlaced(matrix);
        }
      },
      end(cancelled: boolean) {
        const ended = contact;
        contact = undefined;
        if (!ended?.moved || !now) {
          return;
        }

        const { first, second, places } = now;
        if (!places) {
          const { first: _, ...before } = now;
          set({ ...before, snaps: [], ...(!cancelled && first && lengthOf(first) > 0 && { first, places: true }) });
          return;
        }

        const matrix = !cancelled && second && between(first!, second, sized);
        if (matrix) {
          set(undefined);
          void shapes.putPlaced(matrix);
        } else {
          const { second: _, ...before } = now;
          void shapes.revert();
          set({ ...before, snaps: [] });
        }
      }
    }
  };

  function back() {
    contact = undefined;
    if (now?.first) {
      void shapes.revert();
      set({ of: now.of, places: false, snaps: [] });
    } else {
      release();
    }
  }

  function release() {
    if (now) {
      contact = undefined;
      void shapes.revert();
      set(undefined);
    }
  }

  /** Where an end of the line drawn now goes for `point`, and whether it snaps there. */
  function near(point: Point): { point: Point; snaps: boolean } {
    const found = shapes.nearOutline(point, !now?.places);
    return { point: found ?? point, snaps: !!found };
  }

  function set(next: Work | undefined) {
    now = next;
    show(next);
  }
}

export type TwoLines = ReturnType<typeof createTwoLines>;

/** What the canvas and the bar show of shapes being put in place. */
export type TwoLinesView = {
  /** The line on the shapes and the one where that is to lie, as far as they are drawn. */
  first: Line | undefined;
  second: Line | undefined;
  /** The second line is the one to draw now. */
  places: boolean;
  /** Ends of the line being drawn that lie on an outline. */
  snaps: readonly Point[];
  keepsSize: boolean;
};

type Line = readonly [from: Point, to: Point];
type Work = { of: readonly VectorShape[]; first?: Line; second?: Line; places: boolean; snaps: readonly Point[] };

/** What moves, turns and, unless it is `sized`, scales the first line onto the second; undefined where one has no length. */
export function between([a, b]: Line, [c, d]: Line, sized: boolean): ShapeMatrix | undefined {
  const [x, y] = [b.x - a.x, b.y - a.y];
  const [u, v] = [d.x - c.x, d.y - c.y];
  const [before, after] = [Math.hypot(x, y), Math.hypot(u, v)];
  if (!before || !after) {
    return undefined;
  }

  const scale = sized ? 1 / (before * after) : 1 / before ** 2;
  const [cos, sin] = [(x * u + y * v) * scale, (x * v - y * u) * scale];
  return [cos, sin, -sin, cos, c.x - cos * a.x + sin * a.y, c.y - sin * a.x - cos * a.y];
}

function lengthOf([a, b]: Line) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** How far a contact moves before it is a line, in CSS pixels. */
const tapSlop = 4;
