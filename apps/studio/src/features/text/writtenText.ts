import type { Point } from '@taperpaint/core/camera';
import type { Paint } from '@taperpaint/core/vectorPaint';
import { applyMatrix, invertMatrix, multiplyMatrix, type TextGeometry, type VectorShape } from '@taperpaint/core/vectorShapes';
import { alignShares } from '@taperpaint/core/vectorTextLine';
import { weightOf, type Fonts } from '../fonts';
import { layoutText, sourceOf, type TextLayout, type TextSource } from './textLayout';
import { clearSpans, stretches, styleSpans, type SpanStyle, type TextRange, type WholeStyle } from './textSpans';

/** A shape that is text. */
export type TextShape = VectorShape & { geometry: TextGeometry };

export function isText(shape: VectorShape | undefined): shape is TextShape {
  return shape?.geometry.kind === 'text';
}

/** How text looks, apart from its paint. */
export type TextStyle = {
  /** A key of `builtInFonts`, or the name of a family. */
  font: string;
  /** Size of the letters, in pixels of the drawing. */
  size: number;
  /** From line to line, as a multiple of the size. */
  lineHeight: number;
  align: TextSource['align'];
  bold: boolean;
  /** How heavy the letters are, where that is neither 400 nor the 700 of `bold`. */
  weight?: number | undefined;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  /** Space added after each letter, as a share of the size. */
  tracking: number;
};

/** A change of the look; `fill` is a color, or null for hollow letters. Lines and alignment are those of the whole text. */
export type TextPatch = Partial<TextStyle> & { fill?: string | null | undefined };

/** `shape` with what `patch` changes, set anew. The side its lines are aligned to, or their middle, stays in place, as it does on a line by itself. */
export function rewrite(shape: TextShape, patch: Partial<TextSource>, typefaceOf: Fonts['typeface']): { shape: TextShape; layout: TextLayout } {
  const { geometry } = shape;
  const layout = layoutText({ ...sourceOf(geometry), ...patch }, typefaceOf);
  const by = geometry.line ? 0 : (geometry.width - layout.geometry.width) * alignShares[geometry.align];
  return { shape: { ...shape, geometry: layout.geometry, matrix: shifted(shape, by) }, layout };
}

/** What {@link rewrite} needs to give `shape` a new look, in `range` or all over, where it takes the place of what stretches had. */
export function restyle(shape: TextShape, patch: TextPatch, range?: TextRange): { shape: TextShape; source: TextSource } {
  const source = sourceOf(shape.geometry);
  const { fill, ...style } = patch;
  const own = spanStyle(patch);
  if (range) {
    const { lineHeight = source.lineHeight, align = source.align } = patch;
    return { shape, source: { ...source, lineHeight, align, spans: styleSpans(source.spans, range, own, wholeStyle(shape)) } };
  }

  const { fill: before, ...hollow } = shape;
  const color = fill === undefined ? before : (fill ?? undefined);
  return {
    shape: { ...hollow, ...(color && { fill: color }) },
    source: { ...source, ...restyled(styleOf(source), style), spans: clearSpans(source.spans, Object.keys(own) as (keyof SpanStyle)[]) }
  };
}

/** `shape` with all letters painted with the fill it has, which needs no fonts. */
export function inOneColor({ geometry, ...shape }: TextShape): TextShape {
  const { tints: _, spans, ...rest } = geometry;
  const left = clearSpans(spans, ['fill']);
  return { ...shape, geometry: { ...rest, ...(left.length ? { spans: left } : {}) } };
}

/**
 * How the letters of `shape` in `range` look, or what stands at an empty one. Of different ones it is the first that
 * counts; they are bold, italic, underlined or struck through if all of them are.
 */
export function lookOf(shape: TextShape, { start, end }: TextRange): TextStyle & { fill: Paint | null } {
  const whole = wholeStyle(shape);
  const parts = stretches(shape.geometry.spans, { start, end: Math.max(end, start + 1) }).map(({ style }) => ({ ...whole, ...style }));
  const [first] = parts;
  const { weight } = parts.find((part) => part.weight < 600) ?? first!;
  const { lineHeight, align } = shape.geometry;
  return {
    font: first!.font, size: first!.size, tracking: first!.tracking, lineHeight, align, ...weighing(weight), fill: first!.fill,
    italic: parts.every((part) => part.italic), underline: parts.every((part) => part.underline), strike: parts.every((part) => part.strike)
  };
}

/** What stretches of `shape` differ from. */
export function wholeStyle({ geometry, fill }: TextShape): WholeStyle {
  const { font, size, italic, underline, strike, tracking = 0 } = geometry;
  return { font, size, weight: weightOf(geometry), italic: !!italic, underline: !!underline, strike: !!strike, tracking, fill: fill ?? null };
}

/** What `patch` means for a stretch of text. */
export function spanStyle({ font, size, bold, weight, italic, underline, strike, tracking, fill }: TextPatch): SpanStyle {
  const style: SpanStyle = {
    font, size, weight: weight ?? (bold === undefined ? undefined : weightOf({ bold })), italic, underline, strike, tracking, fill
  };
  return Object.fromEntries(Object.entries(style).filter(([, value]) => value !== undefined));
}

/** `style` with `patch`: one weight takes the place of the other, whichever way it is given. */
export function restyled(style: TextStyle, patch: Partial<TextStyle>): TextStyle {
  return { ...style, ...patch, ...weighing(patch.weight ?? (patch.bold === undefined ? weightOf(style) : weightOf({ bold: patch.bold }))) };
}

/**
 * `shape` after a drag of its left or right side, -1 or 1, from `start` to `end` on the drawing: its lines break to
 * fit between the two sides from then on.
 */
export function resizeLines(shape: TextShape, side: -1 | 1, start: Point, end: Point, typefaceOf: Fonts['typeface']): TextShape {
  const back = invertMatrix(shape.matrix);
  if (!back) {
    return shape;
  }

  const { geometry } = shape;
  const width = Math.max(geometry.size, geometry.width + side * (applyMatrix(back, end).x - applyMatrix(back, start).x));
  const { geometry: next } = layoutText({ ...sourceOf(geometry), wraps: true, width }, typefaceOf);
  return { ...shape, geometry: next, matrix: side < 0 ? shifted(shape, geometry.width - width) : shape.matrix };
}

function styleOf({ font, size, lineHeight, align, bold, weight, italic, underline, strike, tracking = 0 }: TextSource): TextStyle {
  return { font, size, lineHeight, align, bold: !!bold, weight, italic: !!italic, underline: !!underline, strike: !!strike, tracking };
}

/** A weight as {@link TextStyle} has it. */
function weighing(weight: number): Pick<TextStyle, 'bold' | 'weight'> {
  return { bold: weight === 700, weight: weight === 400 || weight === 700 ? undefined : weight };
}

/** The placement of `shape` moved by `x` along its own lines. */
function shifted({ matrix }: TextShape, x: number) {
  return x ? multiplyMatrix(matrix, [1, 0, 0, 1, x, 0]) : matrix;
}
