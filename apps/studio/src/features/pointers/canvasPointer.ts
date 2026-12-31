import type { PointerKind } from '@taperpaint/core/input';
import { cursors, ringCursor, type CursorName } from './cursors';

/**
 * What the canvas shows for a pointer: a CSS cursor and, where the page draws one, the ring of the brush. They come from
 * here together, so that the system's pointer is only ever hidden for a ring that stands in for it. The one exception is
 * a pen that draws without a ring, as the settings have it: its tip is the pointer.
 *
 * The ring of a mouse is the system's pointer itself, which keeps up with the hand however busy the page is. Browsers take
 * only pictures up to a size and wholly on the page, so the page draws the others: at the edges of the canvas by itself, and
 * a larger one around a cross of the system. A pen has the page's, as not every system shows its own for one.
 */
export function canvasPointer(state: CanvasPointerState): CanvasPointer {
  const { tool, by, over, zoom } = state;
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

  if (by === 'mouse' && zoom) {
    const picture = ringCursor(tool, zoom);
    if (!picture) {
      return { cursor: cursors.cross, ...(over && { ring: tool }) };
    }

    if (!over || state.inside) {
      return { cursor: picture };
    }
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
  /** Whether the ring around it is wholly over the canvas. */
  inside: boolean;
  /** What the browser enlarges the page by, once that is known; see `createPageZoom`. */
  zoom: number | undefined;
};

export type CanvasPointer = {
  /** A value of the CSS `cursor` property. */
  cursor: string;
  /** The page draws this ring where the pointer is. */
  ring?: BrushFootprint;
};

/** What a brush paints at once. */
export type BrushFootprint = {
  /** Diameter in CSS pixels. */
  size: number;
  /** Square, for block erasers. */
  square: boolean;
};

const handCursors = { open: 'grab', closed: 'grabbing' } as const;
