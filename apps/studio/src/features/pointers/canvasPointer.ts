import type { PointerKind } from '@taperpaint/core/input';
import { cursors, type CursorName } from './cursors';

/**
 * What the canvas shows for a pointer: a CSS cursor and, where the page draws one, the ring of the brush. They come from
 * here together, so that the system's pointer is only ever hidden for a ring that stands in for it. The one exception is
 * a pen that draws without a ring, as the settings have it: its tip is the pointer.
 */
export function canvasPointer(state: CanvasPointerState): CanvasPointer {
  const { tool, by, over } = state;
  const cursor = state.hand ? handCursors[state.hand] : state.busy ? 'busy' : state.at;
  if (cursor) {
    return { cursor: cursors[cursor] };
  }

  if (typeof tool === 'string') {
    return { cursor: cursors[tool] };
  }

  if (by === 'drawing-pen') {
    return { cursor: 'none' };
  }

  return over ? { cursor: 'none', ring: tool } : { cursor: cursors.cross };
}

export type CanvasPointerState = {
  /** The main button would move the view, or a button does. */
  hand: 'open' | 'closed' | undefined;
  /** The canvas takes no press yet, as the drawing or a file is being opened. */
  busy: boolean;
  /** What a press does in place of the tool, such as picking a color or moving what is transformed. */
  at: CursorName | undefined;
  /** What the tool shows by itself: a pointer, or the ring of its brush. */
  tool: CursorName | BrushFootprint;
  /** Whose pointer it is, and whether it is over the canvas. */
  by: PointerKind | undefined;
  over: boolean;
};

export type CanvasPointer = {
  /** A value of the CSS `cursor` property. */
  cursor: string;
  /** The page draws this ring where the pointer is. */
  ring?: BrushFootprint;
};

/** The footprint of a brush. */
export type BrushFootprint = {
  /** Diameter in CSS pixels. */
  size: number;
  /** Square, for block erasers. */
  square: boolean;
};

const handCursors = { open: 'grab', closed: 'grabbing' } as const;
