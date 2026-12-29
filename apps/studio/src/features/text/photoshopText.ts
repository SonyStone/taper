import type { Point } from '@taperpaint/core/camera';
import { nodeShows, type PsdOrigin } from '@taperpaint/core/document';
import { multiplyMatrix, placeShape, shapeAt, type ShapeMatrix } from '@taperpaint/core/vectorShapes';
import type { FontChoice, Fonts } from '../fonts';
import { layoutText, sourceOf, type TextLayout, type TextSource } from './textLayout';
import { styleSpans } from './textSpans';
import { spanStyle, wholeStyle, type TextShape } from './writtenText';

/** The text of a type layer in a Photoshop document. */
type PsdText = NonNullable<PsdOrigin['text']>;

/** The layers of an engine state that show the text of a Photoshop document, bottom to top. */
export function photoshopTexts(
  nodes: readonly { id: string; parentId?: string; visible: boolean; psd?: PsdOrigin }[]
): { layerId: string; text: PsdText }[] {
  return nodes.flatMap(({ id, psd }) => (psd?.content === 'text' && psd.text && nodeShows(nodes, id) ? [{ layerId: id, text: psd.text }] : []));
}

/** The topmost of `originals` whose lines are at `point`, or within `reach` of it. */
export function originalAt<Original extends { text: PsdText }>(
  originals: readonly Original[], point: Point, reach: number
): Original | undefined {
  return originals.findLast(({ text }) => {
    const [left, top, right, bottom] = text.frame ? [0, 0, ...text.frame] : text.bounds;
    const box = {
      id: '', geometry: { kind: 'rect' as const, width: right - left, height: bottom - top },
      matrix: multiplyMatrix(text.transform, [1, 0, 0, 1, left, top]), fill: '#000000'
    };
    return shapeAt([box], point, reach) !== undefined;
  });
}

/**
 * `text` as a shape in the fonts that `fontOf` gives for PostScript names, its letters where Photoshop has them. It is
 * laid out with `typefaceOf`; without it the shape has no letters, and `source` says which fonts it takes.
 */
export function shapeOf(
  text: PsdText, fontOf: (postScript: string) => FontChoice, typefaceOf?: Fonts['typeface']
): { shape: TextShape; source: TextSource; layout?: TextLayout } {
  // Most of the letters give the whole text its look, and the others differ from them.
  const main = text.runs.reduce((longest, run) => (run.length > longest.length ? run : longest));
  const lookOfRun = (run: PsdText['runs'][number]) => {
    const { font, weight = 400, italic } = fontOf(run.font);
    return {
      font, size: run.size, weight: run.fauxBold ? Math.max(700, weight) : weight, italic: !!italic || run.fauxItalic,
      underline: run.underline, strike: run.strikethrough, tracking: run.tracking,
      fill: `#${run.color.map((value) => value.toString(16).padStart(2, '0')).join('')}`
    };
  };
  const { fill, weight, ...look } = lookOfRun(main);
  const { frame, transform, align } = text;
  const source: TextSource = {
    ...look, text: text.text, align, lineHeight: Math.min(10, main.leading / main.size || 1.2),
    bold: weight === 700, ...(weight === 400 || weight === 700 ? {} : { weight }),
    width: frame ? frame[0] : 0, ...(frame ? { wraps: true } : {})
  };
  const blank: TextShape = {
    id: crypto.randomUUID(), matrix: [1, 0, 0, 1, 0, 0], fill,
    geometry: { ...source, kind: 'text', height: 0, outlines: [], letters: [] }
  };
  let start = 0;
  for (const run of text.runs) {
    const end = start + run.length;
    if (end > start) {
      source.spans = styleSpans(source.spans, { start, end }, spanStyle(lookOfRun(run)), wholeStyle(blank));
    }

    start = end;
  }

  if (!typefaceOf) {
    return { shape: blank, source };
  }

  const layout = layoutText(source, typefaceOf);
  const { geometry } = layout;
  const { baseline, rise } = geometry.typeset!;
  // Photoshop measures from the baseline of the first line and from where the lines are aligned to, or from the frame,
  // whose first baseline is as far under its top as the letter d is high.
  const corner: ShapeMatrix = frame
    ? [1, 0, 0, 1, 0, (rise - baseline) * source.size]
    : [1, 0, 0, 1, -geometry.width * { left: 0, center: 0.5, right: 1 }[align], -baseline * source.size];
  // The scale of the transform goes into the size of the letters.
  const shape = placeShape({ ...blank, geometry }, multiplyMatrix(transform, corner)) as TextShape;
  return { shape, source, layout: shape.geometry === geometry ? layout : layoutText(sourceOf(shape.geometry), typefaceOf) };
}
