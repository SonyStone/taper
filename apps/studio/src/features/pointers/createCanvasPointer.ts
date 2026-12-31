import type { Point, ViewSize } from '@taperpaint/core/camera';
import type { PointerKind } from '@taperpaint/core/input';
import { createMemo, createSignal } from 'solid-js';
import { canvasPointer, type CanvasPointerState } from './canvasPointer';
import { createPageZoom } from './createPageZoom';
import { ringSide } from './cursors';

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
 * the ring follows that. Must be created within a Solid owner.
 */
export function createCanvasPointer(options: { track: ReturnType<typeof createPointerTrack>; /** Of the canvas, in CSS pixels. */ size: () => ViewSize } & {
  [Key in 'busy' | 'at' | 'tool']: () => CanvasPointerState[Key];
}) {
  const { track } = options;
  const zoom = createPageZoom();
  const over = createMemo(() => track.cursor() !== undefined);
  const inside = createMemo(() => {
    const [tool, point] = [options.tool(), track.by() === 'mouse' ? track.cursor() : undefined];
    if (!point || typeof tool === 'string') {
      return false;
    }

    const reach = ringSide(tool.size) / 2;
    const { width, height } = options.size();
    return point.x >= reach && point.y >= reach && point.x <= width - reach && point.y <= height - reach;
  });

  return createMemo(() => canvasPointer({
    hand: track.hand(), busy: options.busy(), at: options.at(), tool: options.tool(), by: track.by(), over: over(),
    inside: inside(), zoom: zoom()
  }));
}
