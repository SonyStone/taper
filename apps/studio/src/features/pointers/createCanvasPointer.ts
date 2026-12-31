import type { Point } from '@taperpaint/core/camera';
import type { PointerKind } from '@taperpaint/core/input';
import { createMemo, createSignal } from 'solid-js';
import { canvasPointer, type CanvasPointerState } from './canvasPointer';

/** Where the pointer over the canvas is and what it holds, as `attachInput` tells it. */
export function createPointerTrack() {
  const [cursor, setCursor] = createSignal<Point>();
  const [by, setBy] = createSignal<PointerKind>();
  const [hand, setHand] = createSignal<'open' | 'closed'>();

  return {
    /** Position of the hovering or drawing pointer in canvas CSS pixels while it is over the canvas and shows. */
    cursor,
    by,
    hand,
    track(point: Point | undefined, kind: PointerKind | undefined) {
      setCursor(point);
      setBy(kind);
    },
    setHand: (next: 'open' | 'closed' | undefined) => void setHand(next)
  };
}

/**
 * What the canvas shows for the pointer now; see {@link canvasPointer}. Moving the pointer does not make it anew, as only
 * the ring follows that.
 */
export function createCanvasPointer(options: { track: ReturnType<typeof createPointerTrack> } & {
  [Key in 'busy' | 'at' | 'tool']: () => CanvasPointerState[Key];
}) {
  const { track } = options;
  const over = createMemo(() => track.cursor() !== undefined);

  return createMemo(() => canvasPointer({
    hand: track.hand(), busy: options.busy(), at: options.at(), tool: options.tool(), by: track.by(), over: over()
  }));
}
