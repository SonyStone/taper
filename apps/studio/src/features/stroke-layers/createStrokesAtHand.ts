import type { PaintCommand } from '@taperpaint/core/protocol';
import { createEffect, createMemo } from 'solid-js';
import type { VectorLayerView } from '../shapes';

type AtHand = Extract<PaintCommand, { type: 'strokes-at-hand' }>;

/**
 * Tells the engine which strokes are selected, as those that a pen is about to change, so that the first step of a drag
 * shows at once. Must be created within a Solid owner.
 */
export function createStrokesAtHand(options: {
  /** The layer that is worked on, while a tool that changes its strokes is active. */
  layer: () => VectorLayerView | undefined;
  /** The selected shapes of it. */
  chosen: () => readonly { id: string }[];
  /** Whether the engine takes commands. */
  ready: () => boolean;
  send: (command: AtHand) => void;
}) {
  const atHand = createMemo((): AtHand | undefined => {
    const layer = options.ready() ? options.layer() : undefined;
    return layer && { type: 'strokes-at-hand', layerId: layer.id, ids: layer.strokes ? options.chosen().map(({ id }) => id) : [] };
  }, { equals: (a, b) => a?.layerId === b?.layerId && a?.ids.join() === b?.ids.join() });
  createEffect(atHand, (next, before) => {
    // One without strokes to name is of interest only if there were some.
    if (next && (next.ids.length || before?.ids.length)) {
      options.send(next);
    }
  });
}
