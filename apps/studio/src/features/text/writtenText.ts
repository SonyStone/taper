import type { Point } from '@taperpaint/core/camera';
import { applyMatrix, invertMatrix, multiplyMatrix, type TextGeometry, type VectorShape } from '@taperpaint/core/vectorShapes';
import { layoutText, sourceOf, type TextLayout, type TextSource } from './textLayout';
import type { Typefaces } from './typefaces';

/** A shape that is text. */
export type TextShape = VectorShape & { geometry: TextGeometry };

export function isText(shape: VectorShape | undefined): shape is TextShape {
  return shape?.geometry.kind === 'text';
}

/** `shape` with what `patch` changes, set anew. The side its lines are aligned to, or their middle, stays in place. */
export function rewrite(shape: TextShape, patch: Partial<TextSource>, typefaces: Typefaces): { shape: TextShape; layout: TextLayout } {
  const { geometry } = shape;
  const layout = layoutText({ ...sourceOf(geometry), ...patch }, typefaces);
  const share = { left: 0, center: 0.5, right: 1 }[geometry.align];
  return { shape: { ...shape, geometry: layout.geometry, matrix: shifted(shape, (geometry.width - layout.geometry.width) * share) }, layout };
}

/**
 * `shape` after a drag of its left or right side, -1 or 1, from `start` to `end` on the drawing: its lines break to
 * fit between the two sides from then on.
 */
export function resizeLines(shape: TextShape, side: -1 | 1, start: Point, end: Point, typefaces: Typefaces): TextShape {
  const back = invertMatrix(shape.matrix);
  if (!back) {
    return shape;
  }

  const { geometry } = shape;
  const width = Math.max(geometry.size, geometry.width + side * (applyMatrix(back, end).x - applyMatrix(back, start).x));
  const { geometry: next } = layoutText({ ...sourceOf(geometry), wraps: true, width }, typefaces);
  return { ...shape, geometry: next, matrix: side < 0 ? shifted(shape, geometry.width - width) : shape.matrix };
}

/** The placement of `shape` moved by `x` along its own lines. */
function shifted({ matrix }: TextShape, x: number) {
  return x ? multiplyMatrix(matrix, [1, 0, 0, 1, x, 0]) : matrix;
}
