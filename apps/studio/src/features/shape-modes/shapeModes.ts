import { areasMode } from '../areas';
import { bendMode } from '../bend';
import { lineWidthMode } from '../line-width';
import { parallelMode } from '../parallel';
import { penMode } from '../pen';
import { pencilMode } from '../pencil';
import { reshapeMode } from '../reshape';
import { shapeGradientMode } from '../shape-gradient';
import type { ShapeMode } from '../shapes';
import { twoLinesMode } from '../two-lines';

/**
 * The modes of the shape tool; see `defineShapeMode`. A new one needs only its line here. The first that wants a contact
 * of the canvas, a key or an undo gets it, so what is begun on shapes and ends goes before what stays chosen.
 * The bar has the buttons that begin one in the same order.
 */
export const shapeModes: readonly ShapeMode[] = [
  twoLinesMode,
  parallelMode,
  bendMode,
  penMode,
  pencilMode,
  areasMode,
  lineWidthMode,
  reshapeMode,
  shapeGradientMode
];
