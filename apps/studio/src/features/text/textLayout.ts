import type { TextGeometry } from '@taperpaint/core/vectorShapes';
import { graphemes, inEms, setText, widthOfSpace, type LetterOutline, type ShapedCluster, type Typeface } from '../fonts';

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
  /** The places of the caret from its start to its end: the offset of each, and how far into the line it is. */
  stops: readonly { offset: number; x: number }[];
};

/** Text set in lines. */
export type TextLayout = {
  geometry: TextGeometry;
  lines: readonly TextLine[];
  /** How wide a space is. */
  space: number;
  /** Characters that show as empty squares or in another font, as `SetText` has them. */
  missing: readonly string[];
};

/** Sets `source` in lines and letters. The width of text that does not wrap comes from its longest line. */
export function layoutText(source: TextSource, typeface: Typeface): TextLayout {
  const { weight, ...rest } = source;
  const { text, size, align, wraps, underline, strike } = rest;
  const step = size * source.lineHeight;
  const missing: string[] = [];
  let start = 0;
  const rows = text.split('\n').flatMap((paragraph) => {
    const set = setText(paragraph, typeface);
    missing.push(...set.missing);
    const lines = breakLines(paragraph, set.clusters, wraps ? source.width / size : Infinity).map((clusters) => {
      const from = clusters[0]?.start ?? 0;
      const end = clusters.at(-1)?.end ?? 0;
      const line = paragraph.slice(from, end);
      return { clusters, text: line, start: start + from, end: start + end, ...measure(line, clusters, start) };
    });
    // The line break itself is on neither line.
    start += paragraph.length + 1;
    return lines;
  });
  const width = wraps ? source.width : Math.max(...rows.map((row) => row.width * size));

  const [face] = typeface.faces;
  /** The baseline below the top of a line, whose letters stand in the middle of it. */
  const baseline = (source.lineHeight - face!.ascent - face!.descent) / 2 + face!.ascent;
  const outlines: LetterOutline[] = [];
  const letters: TextGeometry['letters'] = [];
  const places = new Map<LetterOutline, number>();
  const lines = rows.map(({ clusters, inked, ...row }, index): TextLine => {
    const line = {
      ...row,
      x: (width - (wraps ? inked : row.width) * size) * { left: 0, center: 0.5, right: 1 }[align],
      y: index * step, width: row.width * size, height: step,
      stops: row.stops.map(({ offset, x }) => ({ offset, x: x * size }))
    };
    const y = line.y / size + baseline;
    let x = line.x / size;
    for (const cluster of clusters) {
      for (const letter of cluster.letters) {
        let place = places.get(letter.outline);
        if (place === undefined) {
          place = outlines.push(letter.outline) - 1;
          places.set(letter.outline, place);
        }

        letters.push([place, inEms(x + letter.x), inEms(y + letter.y)]);
      }

      x += cluster.advance;
    }

    const { underline: under, thickness, xHeight } = face!;
    for (const middle of inked ? [...(underline ? [under] : []), ...(strike ? [-xHeight / 2] : [])] : []) {
      const place = outlines.push([rule(inked, middle - thickness / 2, middle + thickness / 2)]) - 1;
      letters.push([place, inEms(line.x / size), inEms(y)]);
    }

    return line;
  });

  return {
    geometry: { ...rest, ...(weight === undefined ? {} : { weight }), kind: 'text', width, height: lines.length * step, outlines, letters },
    lines, space: widthOfSpace(typeface) * size, missing
  };
}

/** The {@link TextSource} of laid out text. */
export function sourceOf({ kind: _, height: __, outlines: ___, letters: ____, ...source }: TextGeometry): TextSource {
  return source;
}

/** How wide a line is in ems, also without the spaces at its end, and where the caret can stand in it. */
function measure(line: string, clusters: readonly ShapedCluster[], start: number) {
  const stops = [];
  const printed = (clusters[0]?.start ?? 0) + line.trimEnd().length;
  let [width, inked] = [0, 0];
  for (const cluster of clusters) {
    // Letters that the font joined, such as fi, are still as many characters to a reader, and share its width.
    const from = cluster.start - clusters[0]!.start;
    const characters = [...graphemes(line.slice(from, cluster.end - clusters[0]!.start))];
    characters.forEach(({ index }, count) => {
      stops.push({ offset: start + cluster.start + index, x: width + (cluster.advance * count) / characters.length });
    });
    width += cluster.advance;
    if (cluster.start < printed) {
      inked = width;
    }
  }

  stops.push({ offset: start + (clusters.at(-1)?.end ?? 0), x: width });
  return { width, inked, stops };
}

/**
 * The lines of a paragraph. They break after spaces, which stay at the end of a line however far they reach, beside
 * Chinese and Japanese characters, and within a word only where it does not fit a line of its own.
 */
function breakLines(text: string, clusters: readonly ShapedCluster[], width: number): (readonly ShapedCluster[])[] {
  if (width === Infinity) {
    return [clusters];
  }

  const words: { clusters: ShapedCluster[]; space: boolean }[] = [];
  let before = '';
  for (const cluster of clusters) {
    const character = text.slice(cluster.start, cluster.end);
    const space = breakingSpace.test(character);
    const last = words.at(-1);
    if (!last || last.space !== space || (!space && breaksBetween(before, character))) {
      words.push({ clusters: [cluster], space });
    } else {
      last.clusters.push(cluster);
    }

    before = character;
  }

  const lines: ShapedCluster[][] = [[]];
  let used = 0;
  const end = () => {
    lines.push([]);
    used = 0;
  };
  for (const { clusters: word, space } of words) {
    const advance = word.reduce((sum, cluster) => sum + cluster.advance, 0);
    if (!space && lines.at(-1)!.length && used + advance > width) {
      end();
    }

    if (space || advance <= width) {
      lines.at(-1)!.push(...word);
      used += advance;
      continue;
    }

    for (const cluster of word) {
      if (lines.at(-1)!.length && used + cluster.advance > width) {
        end();
      }

      lines.at(-1)!.push(cluster);
      used += cluster.advance;
    }
  }

  return lines;
}

/** Whether a line may end between two characters without a space: beside one that is a word, but not before a comma. */
function breaksBetween(before: string, after: string): boolean {
  return (ideograph.test(before) || ideograph.test(after)) && !/[\p{Pe}\p{Pf}\p{Po}々ー]/u.test(after) && !/[\p{Ps}\p{Pi}]/u.test(before);
}

const ideograph = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
/** Any but those that hold two words together. */
const breakingSpace = /^[^\S  ]/u;

/** A bar from the origin to `width`, wound as letters are, so that it adds to those it crosses. */
function rule(width: number, top: number, bottom: number): number[] {
  const corners = [[0, bottom], [0, top], [width, top], [width, bottom], [0, bottom]] as const;
  return corners.flatMap(([x, y], index) => {
    const from = corners[index - 1];
    return from ? [(from[0] + x) / 2, (from[1] + y) / 2, x, y] : [x, y];
  }).map(inEms);
}
