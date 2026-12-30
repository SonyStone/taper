import { TILE_SIZE } from '@taperpaint/core/brush';
import type { Point } from '@taperpaint/core/camera';
import type { PaintCommand } from '@taperpaint/core/protocol';
import { createEffect, createMemo } from 'solid-js';

type Near = Extract<PaintCommand, { type: 'refine-near' }>;

/**
 * Tells the engine where the pointer is while strokes are still painted in full, so that what one looks at is done first.
 * Must be created within a Solid owner.
 */
export function createRefineNear(options: {
  /** Whether some strokes show only roughly. */
  refining: () => boolean;
  /** Where the pointer is on the drawing, or undefined away from it. */
  pointer: () => Point | undefined;
  send: (command: Near) => void;
}) {
  // It paints by tiles, so within one it makes no difference where.
  const near = createMemo((): Point | undefined => {
    const at = options.refining() ? options.pointer() : undefined;
    return at && { x: (Math.floor(at.x / TILE_SIZE) + 0.5) * TILE_SIZE, y: (Math.floor(at.y / TILE_SIZE) + 0.5) * TILE_SIZE };
  }, { equals: (a, b) => a?.x === b?.x && a?.y === b?.y });
  createEffect(near, (at) => {
    if (at) {
      options.send({ type: 'refine-near', at });
    }
  });
}
