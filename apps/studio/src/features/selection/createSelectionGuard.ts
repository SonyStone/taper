import type { PaintCommand } from '@taperpaint/core/protocol';
import type { SelectionSummary } from '@taperpaint/core/selectionMask';
import { createEffect, createMemo, createSignal } from 'solid-js';

/**
 * Watches brush and eraser strokes sent to the engine while a bounded selection is active. When a stroke finishes
 * completely outside the selection bounds (so nothing visibly painted on the canvas), `missed` counts it so the UI
 * can explain why nothing appeared and offer a one-tap Deselect button. Automatically clears when the user deselects or
 * paints inside the selection. Must be created within a Solid owner.
 */
export function createSelectionGuard(options: {
  /** Current selection summary reported by the engine. */
  summary: () => SelectionSummary;
}) {
  const [strokes, setStrokes] = createSignal<number>();
  let stroke:
    | {
        bounds: NonNullable<SelectionSummary['bounds']>;
        reach: number;
        touched: boolean;
      }
    | undefined;

  const limits = createMemo(() => options.summary().selected && !options.summary().inverted);
  // A later selection has not been missed yet.
  createEffect(limits, (on) => {
    if (!on) {
      setStrokes(undefined);
    }
  });
  /** Strokes that missed in a row, while the last of them still needs explaining. */
  const missed = createMemo(() => (limits() ? strokes() : undefined));

  /** Inspects a stroke command (`begin`, `samples`, `end`, `cancel`) to see whether it touched the active selection. */
  function observe(command: PaintCommand) {
    if (command.type === 'begin') {
      const current = options.summary();
      if (!current.selected || current.inverted || !current.bounds) {
        stroke = undefined;
        return;
      }

      const reach = Math.max(command.brush.size / 2, 4);
      stroke = {
        bounds: current.bounds,
        reach,
        touched: touches(command.samples, current.bounds, reach)
      };
      if (stroke.touched) {
        dismiss();
      }

      return;
    }

    if (command.type === 'samples') {
      if (stroke && !stroke.touched && touches(command.samples, stroke.bounds, stroke.reach)) {
        stroke.touched = true;
        dismiss();
      }

      return;
    }

    if (command.type === 'cancel') {
      stroke = undefined;
      return;
    }

    if (command.type === 'end') {
      const finished = stroke;
      stroke = undefined;
      if (finished && !finished.touched && options.summary().selected && !options.summary().inverted) {
        setStrokes((count) => (count ?? 0) + 1);
      }
    }
  }

  /** Nothing needs explaining any more. */
  function dismiss() {
    setStrokes(undefined);
  }

  return { missed, observe, dismiss };
}

function touches(
  samples: readonly { x: number; y: number }[],
  bounds: NonNullable<SelectionSummary['bounds']>,
  reach: number
) {
  const left = bounds.left - reach;
  const right = bounds.right + reach;
  const top = bounds.top - reach;
  const bottom = bounds.bottom + reach;
  return samples.some((sample) => sample.x >= left && sample.x <= right && sample.y >= top && sample.y <= bottom);
}
