import type { DocumentRect } from './layersInView';
import { bool, finite, list, nonnegative, optional, positive, positiveInteger, record, string } from './protocol/predicates';

/**
 * Something the editor draws over the drawing: an outline, a handle, a name. It is placed on the drawing and sized in
 * CSS pixels, and the frame that shows the drawing shows it too, with the same camera, so it never trails behind a view
 * that moves, zooms or turns. It is no part of the drawing: exports, captures, color picking and small pictures lack it.
 *
 * Points are flat lists of document coordinates, `[x, y, x, y, …]`. Marks are drawn in order, one over another.
 */
export type CanvasMark = LineMark | SegmentsMark | CurveMark | StemMark | AreaMark | PointsMark | LabelMark | PictureMark;

/** `#rrggbb` or `#rrggbbaa`, in sRGB. */
export type MarkColor = `#${string}`;

/** A line through `points`, joined at them; `closed` leads it back to the first one. */
export type LineMark = {
  kind: 'line';
  points: readonly number[];
  closed?: boolean;
  /** CSS pixels a dash and the gap after it take. The line is whole without it. */
  dash?: readonly [on: number, off: number];
} & Stroke;

/** Lines apart from each other: each four numbers are the ends of one. */
export type SegmentsMark = { kind: 'segments'; points: readonly number[]; dash?: readonly [on: number, off: number] } & Stroke;

/**
 * Cubic Bézier curves, each from where the one before it ends: a start, then two control points and an end for each.
 * With `closed` the last curve must end at the start, where the two are joined.
 */
export type CurveMark = { kind: 'curve'; points: readonly number[]; closed?: boolean } & Stroke;

/** A line from the point `at` to `offset` CSS pixels away from it, along the axes of the drawing. */
export type StemMark = { kind: 'stem'; at: readonly [x: number, y: number]; offset: readonly [x: number, y: number] } & Stroke;

/** A filled convex outline. */
export type AreaMark = { kind: 'area'; points: readonly number[]; color: MarkColor };

/** The same mark at every one of `points`, upright on the screen however the view is turned. */
export type PointsMark = {
  kind: 'points';
  points: readonly number[];
  shape: PointShape;
  /** CSS pixels across, its line included. */
  size: number;
  fill?: MarkColor;
  /** CSS pixels from the point, along the axes of the drawing. */
  offset?: readonly [x: number, y: number];
  /** Keeps marks beyond this part of the canvas at its nearest edge, in CSS pixels. */
  within?: DocumentRect;
} & Partial<Stroke>;

/** `target` is a circle with a cross in it. */
export type PointShape = (typeof pointShapes)[number];
export const pointShapes = ['circle', 'square', 'diamond', 'triangle', 'cross', 'target'] as const;

/** One line of text, level on the screen, its left end `offset` CSS pixels from the point `at`, along the screen. */
export type LabelMark = {
  kind: 'label';
  at: readonly [x: number, y: number];
  text: string;
  color: MarkColor;
  /** Of the letters, in CSS pixels; 12 by default. */
  size?: number;
  bold?: boolean;
  offset?: readonly [x: number, y: number];
  /** The color of a box around the text. */
  box?: MarkColor;
};

/** Colors in flat squares over a rectangle of the drawing: straight RGBA bytes, row by row. */
export type PictureMark = { kind: 'picture'; rect: DocumentRect; width: number; height: number; pixels: Uint8Array };

type Stroke = {
  color: MarkColor;
  /** CSS pixels. */
  width: number;
};

/** Marks one part of the editor draws, over those of parts with a lower `order`. None take the part away. */
export type CanvasMarks = { part: string; order: number; marks: readonly CanvasMark[] };

export function validCanvasMarks(value: Record<string, unknown>): boolean {
  return string(value.part) && value.part.length > 0 && finite(value.order) && list(value.marks, validMark);
}

function validMark(value: unknown): boolean {
  if (!record(value)) {
    return false;
  }

  const points = (least: number, step: number) =>
    list(value.points, finite) && (value.points as number[]).length >= least && ((value.points as number[]).length - least) % step === 0;
  const stroke = () => markColor(value.color) && positive(value.width);
  const dash = () => optional(value.dash, (dash) => pair(dash) && (dash as number[]).every((length) => length > 0));
  switch (value.kind) {
    case 'line': return points(4, 2) && optional(value.closed, bool) && dash() && stroke();
    case 'segments': return points(0, 4) && dash() && stroke();
    case 'curve': return points(8, 6) && optional(value.closed, bool) && stroke();
    case 'stem': return pair(value.at) && pair(value.offset) && stroke();
    case 'area': return points(6, 2) && markColor(value.color);
    case 'points':
      return points(0, 2) && pointShapes.includes(value.shape as PointShape) && positive(value.size) && optional(value.fill, markColor) &&
        optional(value.color, markColor) && optional(value.width, positive) && optional(value.offset, pair) && optional(value.within, rect);
    case 'label':
      return pair(value.at) && string(value.text) && markColor(value.color) && optional(value.size, positive) &&
        optional(value.bold, bool) && optional(value.offset, pair) && optional(value.box, markColor);
    case 'picture':
      return rect(value.rect) && positiveInteger(value.width) && positiveInteger(value.height) && value.pixels instanceof Uint8Array &&
        value.pixels.length === value.width * value.height * 4;
    default: return false;
  }
}

function markColor(value: unknown): value is MarkColor {
  return string(value) && /^#(?:[\da-f]{6}|[\da-f]{8})$/i.test(value);
}

function pair(value: unknown) {
  return list(value, finite) && (value as number[]).length === 2;
}

function rect(value: unknown) {
  return record(value) && finite(value.left) && finite(value.top) && nonnegative(value.width) && nonnegative(value.height);
}
