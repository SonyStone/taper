import type { Point } from '@taperpaint/core/camera';
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { createEffect, createMemo, createSignal } from 'solid-js';
import { openLine } from '../pen';
import type { Shapes } from '../shapes';
import { bendWarp, locateOnWarp, moveWarp, moveWarpHandle, regridWarp, warpCells, type Warp } from '../transform';
import { createBender, type Bender, type BentParts } from './bendShapes';

/**
 * Bends the selected shapes together by a grid of points over the box around them. `start` shows the grid, drags of its
 * points or of what lies between them bend it, one beside it moves all, and the shapes follow, sharp as they are.
 * `finish`, or a tap beside the grid, keeps them so in one undo step, and `release` drops it. Until then undo and redo
 * go through the changes of the grid. It ends by itself when the shapes change or others are selected. Touch keeps
 * navigating. Must be created within a Solid owner.
 */
export function createBend(options: {
  /** The shape tool is active and takes hold of shapes. */
  active: () => boolean;
  shapes: Pick<Shapes, 'chosen' | 'framed' | 'layerOfChosen' | 'showParts' | 'putParts' | 'revert'> & { canvasAction: Pick<Shapes['canvasAction'], 'enabled'> };
  /** CSS pixels a document pixel takes. */
  scale: () => number;
  canEdit: () => boolean;
}) {
  const { shapes } = options;
  const [shown, show] = createSignal<Work>();
  /** The same between an event and Solid's next flush. */
  let now: Work | undefined;
  let contact: Contact | undefined;

  createEffect(() => shown() && { of: shown()!.of, chosen: options.active() ? shapes.chosen() : [] }, (found) => {
    // The engine may send the same shapes again.
    if (found && found.of !== found.chosen && JSON.stringify(found.of) !== JSON.stringify(found.chosen)) {
      release();
    }
  });

  return {
    /** The grid that shows; undefined while there is none. */
    view: createMemo((): BendView | undefined => {
      const work = shown();
      return work && {
        warp: work.warp, cells: warpCells(work.warp), changed: work.warp !== work.bender.warp,
        letters: work.of.some((shape) => shape.geometry.kind === 'text' && !openLine(shape))
      };
    }),
    /** Shows the grid over the selected shapes. */
    async start(): Promise<void> {
      const [of, around, layerId] = [shapes.chosen(), shapes.framed(), shapes.layerOfChosen()];
      const bender = around && layerId !== undefined && options.canEdit() ? await createBender(of, around) : undefined;
      // Others may have been selected while letters were made paths.
      if (bender && options.active() && !now && shapes.chosen().length === of.length && shapes.chosen().every((shape, index) => shape === of[index])) {
        set({ of, layerId: layerId!, bender, warp: bender.warp, undo: [], redo: [] });
      }
    },
    /** Puts the grid on `cells` by `cells` patches, which keeps its shape: more bend less of it at a time. */
    setGrid(cells: number) {
      if (now && cells !== warpCells(now.warp)) {
        change(regridWarp(now.warp, cells));
      }
    },
    finish,
    release,
    /** Undo and redo of the grid; false when the drawing's own history is next. */
    step(direction: 'undo' | 'redo'): boolean {
      if (!now) {
        return false;
      }

      const taken = now[direction].at(-1);
      if (taken) {
        const other = direction === 'undo' ? 'redo' : 'undo';
        set({ ...now, warp: taken, [direction]: now[direction].slice(0, -1), [other]: [...now[other], now.warp] });
      } else if (direction === 'undo') {
        release();
      }

      return true;
    },
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'altKey' | 'pointerType'>) => now !== undefined && shapes.canvasAction.enabled(event),
      run(point: Point) {
        contact = now && { ...held(now.warp, point), start: point, warp: now.warp, moved: false };
      },
      move(point: Point) {
        if (!contact || !now) {
          return;
        }

        const { start, warp, at, index } = contact;
        contact.moved ||= Math.hypot(point.x - start.x, point.y - start.y) * options.scale() > tapSlop;
        if (contact.moved) {
          const by = { x: point.x - start.x, y: point.y - start.y };
          const next = index !== undefined ? moveWarpHandle(warp, index, by) : at ? bendWarp(warp, at, by) : moveWarp(warp, by);
          set({ ...now, warp: next }, true);
        }
      },
      end(cancelled: boolean) {
        const ended = contact;
        contact = undefined;
        if (!ended || !now) {
          return;
        }

        if (ended.moved && cancelled) {
          set({ ...now, warp: ended.warp });
        } else if (ended.moved) {
          set({ ...now, undo: [...now.undo, ended.warp], redo: [] });
        } else if (!cancelled && !ended.at && ended.index === undefined) {
          void finish();
        }
      }
    }
  };

  /** The point of the grid under `point`, or else the place on it. */
  function held(warp: Warp, point: Point): Pick<Contact, 'at' | 'index'> {
    const reach = pointReach / options.scale();
    const near = warp.map((other, index) => ({ index, distance: Math.hypot(other.x - point.x, other.y - point.y) }))
      .reduce((best, next) => (next.distance < best.distance ? next : best));
    return near.distance <= reach ? { index: near.index } : { at: locateOnWarp(warp, point, reach / 2) };
  }

  function change(warp: Warp) {
    if (now) {
      set({ ...now, warp, undo: [...now.undo, now.warp], redo: [] });
    }
  }

  /** Keeps the shapes as the grid has them. Resolves once the drawing has them. */
  async function finish(): Promise<OperationSettlement | undefined> {
    const work = now;
    if (!work) {
      return undefined;
    }

    setNow(undefined);
    if (work.warp === work.bender.warp) {
      await shapes.revert();
      return undefined;
    }

    return shapes.putParts(work.layerId, partsOf(work));
  }

  function release() {
    if (now) {
      contact = undefined;
      setNow(undefined);
      void shapes.revert();
    }
  }

  function set(work: Work, rough = false) {
    setNow(work);
    shapes.showParts(work.layerId, partsOf(work, rough), !rough);
  }

  function partsOf({ bender, warp }: Work, rough = false): BentParts {
    return bender.bend(warp, tolerance / options.scale(), rough);
  }

  function setNow(next: Work | undefined) {
    now = next;
    show(next);
  }
}

export type Bend = ReturnType<typeof createBend>;

/** What the canvas and the bar show of a grid that bends shapes. */
export type BendView = {
  warp: Warp;
  /** Its patches per side. */
  cells: number;
  changed: boolean;
  /** Letters among the shapes are paths once they are bent. */
  letters: boolean;
};

/** The shapes `of` layer `layerId` and the grid over them, with those that undo and redo go to, the next one last. */
type Work = { of: readonly VectorShape[]; layerId: string; bender: Bender; warp: Warp; undo: Warp[]; redo: Warp[] };

/** What a drag holds of `warp`: the point `index` of it, the place `at` on it, or without either all of it. */
type Contact = { index?: number | undefined; at?: Point | undefined; start: Point; warp: Warp; moved: boolean };

/** How far from a point of the grid a press takes hold of it, in CSS pixels. */
const pointReach = 14;
/** How far a contact moves before it is a drag, in CSS pixels. */
const tapSlop = 4;
/** How far the bent outlines may be off, in CSS pixels as they are bent. */
const tolerance = 0.25;
