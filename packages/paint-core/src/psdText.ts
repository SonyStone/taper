import type { PsdLayerEffect, PsdText, PsdTextRun } from '@taperpaint/psd';
import { z } from 'zod';
import { isGradient } from './vectorPaint';
import { multiplyMatrix, shapeBounds, type ShapeMatrix, type TextGeometry, type VectorShape } from './vectorShapes';

const finite = z.number().finite();
const rectangle = z.tuple([finite, finite, finite, finite]);

/** The text of a type layer as a drawing keeps it; see `PsdText` of the codec. */
export const psdTextSchema = z.object({
  text: z.string().max(20_000),
  runs: z.array(z.object({
    length: z.number().int().nonnegative(), font: z.string().max(200), size: finite.positive(), leading: finite.nonnegative(), tracking: finite,
    fauxBold: z.boolean(), fauxItalic: z.boolean(), underline: z.boolean(), strikethrough: z.boolean(),
    color: z.tuple([finite, finite, finite])
  })).min(1).max(20_000),
  align: z.enum(['left', 'center', 'right']),
  frame: z.tuple([finite, finite]).optional(),
  transform: z.tuple([finite, finite, finite, finite, finite, finite]),
  bounds: rectangle,
  ink: rectangle
});

/** `text` moved, turned and scaled over the drawing by `matrix`. */
export function movePsdText(text: PsdText, matrix: ShapeMatrix): PsdText {
  return { ...text, transform: multiplyMatrix(matrix, text.transform) };
}

/** What `shape` is as a type layer, with its line as a layer effect; undefined for what cannot be one. */
export function toPsdText(shape: VectorShape): { text: PsdText; stroke?: LayerStroke } | undefined {
  const { geometry, matrix, fill, stroke } = shape;
  // The effect that a line becomes is an even one with round corners.
  if (stroke?.dash || stroke?.art || stroke?.join) {
    return undefined;
  }

  if (geometry.kind !== 'text' || geometry.line || shape.soft || !geometry.typeset || !geometry.text || fill === undefined || isGradient(fill) || isGradient(stroke?.color) || geometry.spans?.some((span) => span.fill === null)) {
    return undefined;
  }

  const { size, width, height, align, wraps, typeset: { baseline, rise } } = geometry;
  const runs = runsOf(geometry, fill);
  if (!runs) {
    return undefined;
  }

  const ink = shapeBounds({ id: '', geometry, matrix: [1, 0, 0, 1, 0, 0] });
  // Photoshop measures from the baseline of the first line and from where the lines are aligned to, or from the corner of
  // a frame, whose first baseline is as far under its top as the letter d is high.
  const anchor = wraps
    ? { x: 0, y: (baseline - rise) * size }
    : { x: width * { left: 0, center: 0.5, right: 1 }[align], y: baseline * size };
  const from = (left: number, top: number, right: number, bottom: number): PsdText['bounds'] =>
    [left - anchor.x, top - anchor.y, right - anchor.x, bottom - anchor.y];
  return {
    text: {
      text: geometry.text, runs, align,
      // A line that reaches over the bottom of a frame would not show, so there is room for one more.
      ...(wraps ? { frame: [width, height - anchor.y + size * geometry.lineHeight] as [number, number] } : {}),
      transform: multiplyMatrix(matrix, [1, 0, 0, 1, anchor.x, anchor.y]),
      bounds: from(0, 0, width, height),
      ink: from(ink.left, ink.top, ink.right, ink.bottom)
    },
    ...(stroke
      ? {
          stroke: {
            kind: 'stroke', position: 'center', size: stroke.width, replaces: false, blend: 'normal', opacity: 1, color: rgb(stroke.color)
          } satisfies LayerStroke
        }
      : {})
  };
}

/** The line of a shape as a layer effect. */
type LayerStroke = Extract<PsdLayerEffect, { kind: 'stroke' }> & { blend: 'normal' };

/** The stretches of the text that look alike, or undefined where the fonts are not those of all of it. */
function runsOf(geometry: TextGeometry, fill: string): PsdTextRun[] | undefined {
  const { text, spans = [], lineHeight, typeset } = geometry;
  if (typeset!.faces.at(-1)!.end !== text.length) {
    return undefined;
  }

  const cuts = new Set([0, text.length, ...spans.flatMap(({ start, end }) => [start, end]), ...typeset!.faces.map(({ end }) => end)]);
  const offsets = [...cuts].filter((cut) => cut <= text.length).sort((a, b) => a - b);
  return offsets.slice(1).map((end, index) => {
    const start = offsets[index]!;
    const face = typeset!.faces.find((face) => face.end >= end)!;
    const span = spans.find((span) => start >= span.start && end <= span.end);
    const size = span?.size ?? geometry.size;
    return {
      length: end - start, font: face.postScript, size, leading: size * lineHeight, tracking: span?.tracking ?? geometry.tracking ?? 0,
      fauxBold: false, fauxItalic: !!face.slanted, underline: span?.underline ?? !!geometry.underline,
      strikethrough: span?.strike ?? !!geometry.strike, color: rgb(span?.fill ?? fill)
    };
  });
}

function rgb(color: string): [number, number, number] {
  return [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)) as [number, number, number];
}
