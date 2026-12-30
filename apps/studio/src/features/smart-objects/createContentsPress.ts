import type { Point } from '@taperpaint/core/camera';
import { liesOn, type SmartObject } from '@taperpaint/core/smartObject';
import { createEventListener } from '@solid-primitives/event-listener';
import type { Accessor } from 'solid-js';

/**
 * Opens the contents of a smart object by two presses on it with a tool that cannot paint it, which the first of them
 * says. Must be created within a Solid owner.
 */
export function createContentsPress(options: {
  canvas: Accessor<HTMLCanvasElement | undefined>;
  /** The smart object a tool was refused on just now. */
  refused: () => { id: string; object: SmartObject } | undefined;
  toDocument: (point: Point) => Point;
  open: (id: string) => void;
}) {
  createEventListener(options.canvas, 'dblclick', ({ offsetX, offsetY }: MouseEvent) => {
    const refused = options.refused();
    if (refused && liesOn(refused.object, options.toDocument({ x: offsetX, y: offsetY }))) {
      options.open(refused.id);
    }
  });
}
