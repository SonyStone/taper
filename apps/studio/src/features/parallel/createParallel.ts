import type { Point } from '@taperpaint/core/camera';
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { loadGeometry } from '@taperpaint/geometry';
import { createEffect, createMemo, createSignal } from 'solid-js';
import type { Shapes } from '../shapes';
import { distanceAt, edgesOf, parallelPaint, parallelPath, type Edges, type ParallelLook } from './parallelShape';

/**
 * Outlines beside the selected shapes. `start` shows one over the canvas, which `update` or a drag on the canvas moves
 * nearer and farther, and `finish` puts it on their layer as a path of its own, in one undo step, and selects it. Until
 * then the drawing is as it was. It ends by itself when the shapes change or others are selected. The distance and the
 * corners stay as they were last. Must be created within a Solid owner.
 */
export function createParallel(options: {
  /** The shape tool is active and takes hold of shapes. */
  active: () => boolean;
  shapes: Pick<Shapes, 'chosen' | 'draw' | 'insert' | 'settings'> & { canvasAction: Pick<Shapes['canvasAction'], 'enabled'> };
  /** Foreground and background colors, `#rrggbb`. */
  colors: () => { foreground: string; background: string };
  /** CSS pixels a document pixel takes. */
  scale: () => number;
}) {
  const { shapes } = options;
  const [shown, show] = createSignal<Work>();
  /** The same between an event and Solid's next flush. */
  let now: Work | undefined;
  let look: ParallelLook | undefined;
  /** The distance before a drag on the canvas. */
  let before: number | undefined;

  createEffect(() => shown() && { of: shown()!.of, chosen: options.active() ? shapes.chosen() : [] }, (found) => {
    // The engine may send the same shapes again.
    if (found && found.of !== found.chosen && JSON.stringify(found.of) !== JSON.stringify(found.chosen)) {
      release();
    }
  });

  return {
    /** What is chosen for the outline that shows, for the bar with it; undefined while there is none. */
    view: createMemo((): ParallelView | undefined => {
      const work = shown();
      return work && { ...work.look, problem: work.problem, lines: work.edges.lines.length > 0 };
    }),
    /** Shows an outline beside the selected shapes; what computes it is loaded with the first call. */
    async start(): Promise<void> {
      const geometry = await loadGeometry();
      const of = shapes.chosen();
      if (of.length && options.active()) {
        look ??= { distance: Math.max(1, Math.round(firstDistance / options.scale())), pointed: false, around: false };
        set({ of, geometry, edges: edgesOf(geometry, of), look });
      }
    },
    /** Changes the distance, which is rounded to whole pixels, or how the outline runs. */
    update,
    /** Puts the outline into the drawing: under the shapes if it is around them, or else over them. */
    finish(): Promise<OperationSettlement | undefined> | undefined {
      const work = now;
      if (!work?.shape) {
        return undefined;
      }

      // Until it is on its layer it goes on showing.
      setNow(undefined);
      return shapes.insert(work.shape, work.look.distance > 0 && work.edges.areas.length > 0).finally(() => {
        if (!now) {
          shapes.draw(undefined);
        }
      });
    },
    /** Lets go of the outline without keeping it. */
    release,
    /** Undo of what is not in the drawing yet; false when the drawing's own history is next. */
    step(direction: 'undo' | 'redo'): boolean {
      if (!now) {
        return false;
      }

      release();
      return direction === 'undo';
    },
    /** While an outline shows, drags lead it through the point of the pen. */
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'altKey' | 'pointerType'>) => now !== undefined && shapes.canvasAction.enabled(event),
      run(point: Point) {
        before = now?.look.distance;
        lead(point);
      },
      move: (point: Point) => lead(point),
      end(cancelled: boolean) {
        if (cancelled && before !== undefined) {
          update({ distance: before });
        }
      }
    }
  };

  function update(patch: Partial<ParallelLook>) {
    if (now) {
      const distance = Math.max(-farthest, Math.min(farthest, Math.round(patch.distance ?? now.look.distance)));
      look = { ...now.look, ...patch, distance };
      set({ ...now, look });
    }
  }

  function lead(point: Point) {
    if (now) {
      update({ distance: distanceAt(now.edges, point, now.look.around) });
    }
  }

  function release() {
    if (now) {
      setNow(undefined);
      shapes.draw(undefined);
    }
  }

  /** Shows the outline that `work` asks for. */
  function set({ shape: _, problem: __, ...work }: Work) {
    let path: ReturnType<typeof parallelPath>;
    let problem: ParallelView['problem'];
    try {
      path = parallelPath(work.geometry, work.edges, work.look);
      problem = path ? undefined : 'room';
    } catch {
      // Rare ones of thousands of curves; another distance is another matter.
      problem = 'unknown';
    }

    const { foreground, background } = options.colors();
    const inwards = work.look.distance < 0 && work.edges.areas.length > 0;
    const shape = path && {
      ...path, id: crypto.randomUUID(), ...parallelPaint(work.of, inwards, {
        colors: [background, foreground], width: shapes.settings().width, follows: !work.edges.areas.length && !work.look.around
      })
    };
    setNow({ ...work, ...(shape && { shape }), problem });
    shapes.draw(shape);
  }

  function setNow(next: Work | undefined) {
    now = next;
    show(next);
  }
}

export type Parallel = ReturnType<typeof createParallel>;

/** What the bar with an outline beside shapes shows. */
export type ParallelView = ParallelLook & {
  /** Why there is no outline at that distance: it has no room, or the module cannot tell where it goes. */
  problem: 'room' | 'unknown' | undefined;
  /** Some of the shapes are open lines, which it may go round. */
  lines: boolean;
};

/** The shapes `of` which there is an outline, and it, if there is room for one. */
type Work = {
  of: readonly VectorShape[]; geometry: Awaited<ReturnType<typeof loadGeometry>>; edges: Edges; look: ParallelLook; shape?: VectorShape; problem?: ParallelView['problem'];
};

/** How far from the shapes the first outline is, in CSS pixels. */
const firstDistance = 24;
/** The largest distance, in pixels of the drawing. */
const farthest = 5000;
