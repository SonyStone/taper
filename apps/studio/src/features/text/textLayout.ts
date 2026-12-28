import type { TextGeometry } from '@taperpaint/core/vectorShapes';
import { inEms, type Glyph } from './trueType';
import { characters, fontOf, glyphOf, measureText, outlineOf, type Font, type Typefaces } from './typefaces';

/** What was typed and how it is to look; the rest of a {@link TextGeometry} follows from it. */
export type TextSource = Omit<TextGeometry, 'kind' | 'height' | 'outlines' | 'letters'>;

/** A line as it shows, in the space of the text's box. Offsets count into the text as a textarea counts them. */
export type TextLine = {
  text: string;
  start: number;
  end: number;
  x: number;
  y: number;
  /** With the spaces at its end, which do not count when lines are aligned. */
  width: number;
  height: number;
};

/** Text set in lines. */
export type TextLayout = { geometry: TextGeometry; lines: readonly TextLine[]; font: Font };

/** Sets `source` in lines and letters. The width of text that does not wrap comes from its longest line. */
export function layoutText(source: TextSource, typefaces: Typefaces): TextLayout {
  const font = fontOf(source, typefaces);
  const { text, size, align, wraps, underline, strike } = source;
  const step = size * source.lineHeight;
  const rows = breakLines(text, font, wraps ? source.width : Infinity).map((row) => {
    const line = text.slice(row.start, row.end);
    return { ...row, text: line, width: measureText(line, font), inked: measureText(wraps ? line.trimEnd() : line, font) };
  });
  const width = wraps ? source.width : Math.max(...rows.map((row) => row.width));
  const lines = rows.map(({ inked, ...row }, index): TextLine => ({
    ...row, x: (width - inked) * { left: 0, center: 0.5, right: 1 }[align], y: index * step, height: step
  }));

  const { face, italic } = font;
  /** The baseline below the top of a line, whose letters stand in the middle of it. */
  const baseline = (source.lineHeight - face.ascent - face.descent) / 2 + face.ascent;
  const outlines: number[][][] = [];
  const letters: TextGeometry['letters'] = [];
  const places = new Map<Glyph, number>();
  for (const line of lines) {
    const y = inEms(line.y / size + baseline);
    let x = line.x / size;
    for (const character of characters(line.text)) {
      const glyph = glyphOf(character, font);
      if (glyph.outline.length) {
        let place = places.get(glyph);
        if (place === undefined) {
          place = outlines.push(outlineOf(glyph, italic)) - 1;
          places.set(glyph, place);
        }

        letters.push([place, inEms(x), y]);
      }

      x += glyph.advance;
    }

    const ruled = measureText(line.text.trimEnd(), font) / size;
    for (const middle of ruled ? [...(underline ? [face.underline] : []), ...(strike ? [-face.xHeight / 2] : [])] : []) {
      const place = outlines.push([rule(ruled, middle - face.thickness / 2, middle + face.thickness / 2)]) - 1;
      letters.push([place, inEms(line.x / size), y]);
    }
  }

  return { geometry: { ...source, kind: 'text', width, height: lines.length * step, outlines, letters }, lines, font };
}

/** The {@link TextSource} of laid out text. */
export function sourceOf({ kind: _, height: __, outlines: ___, letters: ____, ...source }: TextGeometry): TextSource {
  return source;
}

/**
 * Where lines start and end. They break after spaces, which stay at the end of a line however far they reach, and
 * within a word only where it does not fit a line of its own.
 */
function breakLines(text: string, font: Font, width: number): { start: number; end: number }[] {
  const lines: { start: number; end: number }[] = [];
  let start = 0;
  for (const paragraph of text.split('\n')) {
    let at = start;
    let used = 0;
    const end = () => {
      lines.push({ start, end: at });
      start = at;
      used = 0;
    };
    for (const token of width === Infinity ? [paragraph] : (paragraph.match(/\s+|\S+/gu) ?? [])) {
      const advance = measureText(token, font);
      const spaces = !token.trim();
      if (!spaces && at > start && used + advance > width) {
        end();
      }

      if (spaces || advance <= width) {
        at += token.length;
        used += advance;
        continue;
      }

      for (const character of characters(token)) {
        const wide = measureText(character, font);
        if (at > start && used + wide > width) {
          end();
        }

        at += character.length;
        used += wide;
      }
    }

    end();
    // The line break itself is on neither line.
    start = at + 1;
  }

  return lines;
}

/** A bar from the origin to `width`, wound as letters are, so that it adds to those it crosses. */
function rule(width: number, top: number, bottom: number): number[] {
  const corners = [[0, bottom], [0, top], [width, top], [width, bottom], [0, bottom]] as const;
  return corners.flatMap(([x, y], index) => {
    const from = corners[index - 1];
    return from ? [(from[0] + x) / 2, (from[1] + y) / 2, x, y] : [x, y];
  }).map(inEms);
}
