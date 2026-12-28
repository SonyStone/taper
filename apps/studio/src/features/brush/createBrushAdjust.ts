import type { Brush } from '@taperpaint/core/brush';
import type { Point } from '@taperpaint/core/camera';
import { createSignal, type Accessor } from 'solid-js';
import { maxBrushSize } from '../brush-library';

/**
 * Adjusts the brush by dragging on the canvas with Ctrl+Alt (Cmd+Option on a Mac also works), as in Photoshop:
 * dragging right enlarges the brush and left shrinks it, exponentially so that small and very large brushes are equally
 * reachable; dragging up raises how much a stroke does, its opacity or a retouching tool's strength, and down lowers it. The drag starts from the brush as it was at
 * contact, so returning to the anchor restores it. Must be created within a Solid owner.
 */
export function createBrushAdjust(options: {
  brush: Accessor<Brush>;
  update: (patch: Partial<Pick<Brush, 'size'>>) => void;
  /** How much a stroke does, from 0 to 1; see `createBrushStrength`. */
  strength: { read: () => number; write: (value: number) => void };
  /** Whether the active tool has a brush to adjust; the lasso has none. */
  available: () => boolean;
}) {
  const [anchor, setAnchor] = createSignal<Point>();
  let start: { point: Point; size: number; strength: number } | undefined;

  return {
    /** Where the drag started, in canvas CSS pixels, while adjusting; the HUD is drawn there. */
    anchor,
    strength: options.strength.read,
    /** Canvas drag handler for `attachInput`. */
    adjust: {
      enabled: (event: Pick<PointerEvent, 'altKey' | 'ctrlKey' | 'metaKey'>) =>
        event.altKey && (event.ctrlKey || event.metaKey) && options.available(),
      begin(point: Point) {
        start = { point, size: options.brush().size, strength: options.strength.read() };
        setAnchor(point);
      },
      move(point: Point) {
        if (!start) {
          return;
        }

        const size = start.size * 2 ** ((point.x - start.point.x) / pixelsPerDoubling);
        const strength = start.strength - (point.y - start.point.y) / pixelsPerStrength;
        options.update({ size: Math.round(Math.min(maxBrushSize(options.brush()), Math.max(1, size))) });
        options.strength.write(Math.round(Math.min(1, Math.max(0.01, strength)) * 100) / 100);
      },
      end() {
        start = undefined;
        setAnchor(undefined);
      }
    }
  };
}

/** Horizontal drag, in CSS pixels, that doubles or halves the brush size. */
const pixelsPerDoubling = 120;

/** Vertical drag, in CSS pixels, across the whole range of strengths. */
const pixelsPerStrength = 250;
