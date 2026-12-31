import type { Brush } from '@taperpaint/core/brush';

/** Preset-backed tools, in the order used by saved tool state. */
export const brushSlots = ['brush', 'eraser'] as const satisfies readonly Brush['tool'][];

/** These tools apply the current color, and only inside the selection while there is one. */
const selectionPainters = ['fill', 'gradient'] as const;

/** These tools put shapes and text on vector layers, or take hold of what is there. */
const shapeTools = ['select', 'shape', 'text'] as const;

/** Tools offered by the selection bar, including the tool that creates a selection. */
export type SelectionBarTool = 'lasso' | (typeof selectionPainters)[number];

/** Stable IDs shared by commands and stored settings. Order is visible to operator discovery. */
export const paintTools = [...brushSlots, 'lasso', ...selectionPainters, ...shapeTools, 'local-undo'] as const;

export type PaintTool = (typeof paintTools)[number];

/** Toggle commands return to the previous slot. */
export const toggleTools = ['eraser', 'lasso', ...selectionPainters, 'shape', 'text', 'local-undo'] as const satisfies readonly PaintTool[];

export type ToggleTool = (typeof toggleTools)[number];

/** The tool of an editor that nothing was painted with yet, and of one opened again after work with anything but a brush. */
export const firstTool = 'select' satisfies PaintTool;

/** Narrows a stored value before using it to select a preset slot. */
export function isBrushSlot(value: unknown): value is (typeof brushSlots)[number] {
  return brushSlots.some((slot) => slot === value);
}

/** Whether `tool` works with the shapes of vector layers, text among them. */
export function placesShapes(tool: PaintTool): tool is (typeof shapeTools)[number] {
  return shapeTools.some((placer) => placer === tool);
}

/** Whether `tool` applies the color to an area rather than along a stroke. */
export function paintsSelection(tool: PaintTool): tool is (typeof selectionPainters)[number] {
  return selectionPainters.some((painter) => painter === tool);
}
