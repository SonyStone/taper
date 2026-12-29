import type { Point } from '@taperpaint/core/camera';
import type { CanvasMark, MarkColor, PointShape } from '@taperpaint/core/canvasMarks';

/** The color of what is held: outlines and handles of the selected thing. */
export const markAccent = '#419bcf';

/** The points as a flat list, as marks take them. */
export function flat(points: readonly Point[]): number[] {
  return points.flatMap(({ x, y }) => [x, y]);
}

/** The outline of what is held, on a pale edge that keeps it in view over paint of its own color. */
export function heldOutline(points: readonly Point[], closed = true): CanvasMark[] {
  const line = { kind: 'line', points: flat(points), closed } as const;
  return [{ ...line, color: markEdge, width: 3.5 }, { ...line, color: markAccent, width: 1.5 }];
}

/** The box that picks what lies in it. */
export function boxMarks(corners: readonly Point[]): CanvasMark[] {
  const line = { kind: 'line', points: flat(corners), closed: true } as const;
  return [{ ...line, color: markEdge, width: 3 }, { ...line, dash: [5, 4], color: markAccent, width: 1.25 }];
}

/** Handles to drag, white with a line of the accent color. */
export function handles(points: readonly Point[], look: { shape?: PointShape; size?: number; offset?: readonly [x: number, y: number] } = {}): CanvasMark {
  const { shape = 'square', size = 13, offset } = look;
  return { kind: 'points', points: flat(points), shape, size, fill: '#ffffff', color: markAccent, width: 1.5, ...(offset ? { offset } : {}) };
}

/** `length` CSS pixels from `center` away through `edge`, along the axes of the drawing. */
export function outward(center: Point, edge: Point, length: number): readonly [x: number, y: number] {
  const [x, y] = [edge.x - center.x, edge.y - center.y];
  const distance = Math.hypot(x, y) || 1;
  return [(x / distance) * length, (y / distance) * length];
}

/** What a press or a drag snaps to or takes away, unlike anything that is there. */
export const markSnap = '#d6344a';

export const markEdge: MarkColor = '#ffffffa6';
