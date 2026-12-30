import type { Camera, ViewSize } from '../camera';
import { dirtyRegion, type DirtyRegion, type DrawingArea } from './dirtyRegion';
import type { PaintBounds } from './paintBounds';

/** Tracks one viewport independently. A dormant view falls back to a full redraw after 4096 distinct tiles.
 * A completed frame acknowledges only its own revision, preserving invalidations received during GPU/I/O waits.
 */
export function createViewDamage(limit = 4096) {
  let revision = 0;
  /** Counts the changes of pixels alone: another way of compositing the same pixels leaves it as it is. */
  let content = 0;
  let signature: string | undefined;
  /** All that the next frame has to draw. */
  let due = nothing();
  due.full = true;
  /** The part of it that came after the latest plan, which the frame of that plan may lack. */
  let later = nothing();
  const change = (act: (damage: Damage) => void) => {
    revision++;
    for (const damage of [due, later]) {
      act(damage);
      if (damage.tiles.size > limit) {
        everything(damage);
      }
    }
  };
  return {
    /** Accumulates tile-local writes. A whole-tile invalidation dominates until presentation. */
    mark(key: string, bounds?: PaintBounds) {
      content++;
      change((damage) => markTile(damage, key, bounds));
    },
    /** Accumulates a part of the drawing whose pixels show another way, as when a page of it came in. */
    markArea(area: DrawingArea) {
      content++;
      change((damage) => {
        if (!damage.full) {
          damage.area = damage.area ? around(damage.area, area) : area;
        }
      });
    },
    /** Invalidates the whole view: any of its pixels may have changed, as when page coverage was refined. */
    invalidate() {
      content++;
      this.recompose();
    },
    /** Redraws the whole view because its layers composite in another way; their pixels are the same but for marks. */
    recompose() {
      change(everything);
    },
    /** Captures the work for one frame; camera, layer settings and backing dimensions belong in signature. */
    plan(nextSignature: string, camera: Camera, size: ViewSize, pixels: ViewSize): DamagePlan {
      const redraw = due.full || signature !== nextSignature;
      later = nothing();
      return {
        revision,
        content,
        signature: nextSignature,
        changed: due.full ? undefined : { region: dirtyRegion(due.tiles, camera, size, pixels, due.area), painted: due.tiles.size > 0 },
        full: redraw,
        region: redraw ? { x: 0, y: 0, ...pixels } : dirtyRegion(due.tiles, camera, size, pixels, due.area)
      };
    },
    /**
     * Call only after successful presentation, including a cached view with exclusively offscreen changes. What came
     * after the plan stays due.
     */
    presented(plan: DamagePlan) {
      signature = plan.signature;
      due = later;
      later = nothing();
    }
  };
}

/** What a view does not show yet. */
type Damage = { full: boolean; tiles: Map<string, PaintBounds | undefined>; area?: DrawingArea };

function nothing(): Damage {
  return { full: false, tiles: new Map() };
}

function everything(damage: Damage) {
  damage.full = true;
  damage.tiles.clear();
  damage.area = undefined;
}

function markTile({ full, tiles }: Damage, key: string, bounds: PaintBounds | undefined) {
  if (full) {
    return;
  }

  const previous = tiles.get(key);
  if (!bounds || !tiles.has(key)) {
    tiles.set(key, bounds);
  } else if (previous) {
    const x = Math.min(previous.x, bounds.x);
    const y = Math.min(previous.y, bounds.y);
    tiles.set(key, {
      x,
      y,
      width: Math.max(previous.x + previous.width, bounds.x + bounds.width) - x,
      height: Math.max(previous.y + previous.height, bounds.y + bounds.height) - y
    });
  }
}

function around(a: DrawingArea, b: DrawingArea): DrawingArea {
  return { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) };
}

/** Immutable frame decision, retained across asynchronous tile reads. */
export type DamagePlan = {
  revision: number;
  /** Equal in two frames of a target when every pixel of every layer is the same in both. */
  content: number;
  signature: string;
  /**
   * What changed since the last presented frame besides what the signature names, and where in this view that is, if it
   * is in it; undefined when all of the view may have changed. `painted` when tiles did, not only the pages of them.
   */
  changed: { region: DirtyRegion | undefined; painted: boolean } | undefined;
  full: boolean;
  region: DirtyRegion | undefined;
};
