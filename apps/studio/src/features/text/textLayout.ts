import type { TextGeometry } from '@taperpaint/core/vectorShapes';
import { alignShares } from '@taperpaint/core/vectorTextLine';
import {
  graphemes, inEms, setText, weightOf, widthOfSpace, type FontChoice, type LetterOutline, type ShapedCluster, type Typeface
} from '../fonts';
import { stretches, styleAt, type SpanStyle } from './textSpans';

/** What was typed and how it is to look; the rest of a {@link TextGeometry} follows from it. */
export type TextSource = Omit<TextGeometry, 'kind' | 'height' | 'outlines' | 'letters' | 'tints' | 'typeset'>;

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
  /** Characters that show as empty squares or in another font, as `SetText` has them, by the font they should be in. */
  missing: readonly { choice: FontChoice; letters: readonly string[] }[];
};

/** The fonts `source` is in, that of the whole text first. All of them must be here to lay it out. */
export function fontsOf(source: TextSource): FontChoice[] {
  return [{}, ...stretches(source.spans, { start: 0, end: source.text.length }).map(({ style }) => style)].map((style) => choiceOf(source, style));
}

/**
 * Sets `source` in lines and letters, with a typeface for every one of its fonts. The width of text that does not wrap
 * comes from its longest line. A line is as high as its largest letters need. Text that stands on a line does not wrap,
 * and is laid out straight; see `textCourse`.
 */
export function layoutText(source: TextSource, typefaceOf: (choice: FontChoice) => Typeface | undefined): TextLayout {
  const { weight, tracking, spans, wraps: asked, ...rest } = source;
  const { text, size, align, line: course } = rest;
  const wraps = asked && !course;
  const looks = new Map<string, Look>();
  const resized: ResizedOutlines = new Map();
  const lookOf = (style: SpanStyle): Look => {
    const key = JSON.stringify(style, Object.keys(style).sort());
    let look = looks.get(key);
    if (!look) {
      look = createLook(source, style, typefaceOf, resized);
      looks.set(key, look);
    }

    return look;
  };
  const whole = lookOf({});
  let start = 0;
  const rows = text.split('\n').flatMap((paragraph) => {
    const from = start;
    // The line break itself is on neither line, but has a look, which an empty line goes by.
    start += paragraph.length + 1;
    const clusters = stretches(spans, { start: from, end: from + paragraph.length }).flatMap((part) => {
      const look = lookOf(part.style);
      const set = setText(text.slice(part.start, part.end), look.typeface);
      set.missing.forEach((letter) => look.missing.add(letter));
      return set.clusters.map((cluster) => look.place(cluster, part.start - from));
    });
    return breakLines(paragraph, clusters, wraps ? source.width / size : Infinity).map((line) => {
      const first = line[0]?.start ?? 0;
      const end = line.at(-1)?.end ?? 0;
      const letters = paragraph.slice(first, end);
      const heights = line.length ? new Set(line.map(({ look }) => look)) : [lookOf(styleAt(spans, from))];
      return {
        clusters: line, text: letters, start: from + first, end: from + end, ...measure(letters, line, from),
        above: Math.max(...Array.from(heights, ({ above }) => above)), below: Math.max(...Array.from(heights, ({ below }) => below)),
        step: Math.max(...Array.from(heights, ({ above, below }) => above + below)),
        rise: Math.max(...Array.from(heights, ({ rise }) => rise))
      };
    });
  });
  const width = wraps ? source.width : Math.max(...rows.map((row) => row.width * size));

  const outlines: LetterOutline[] = [];
  const letters: TextGeometry['letters'] = [];
  const tints: NonNullable<TextGeometry['tints']> = [];
  const places = new Map<LetterOutline, number>();
  // Baselines are as far apart as the largest letters of the lower line need, whatever fonts they are in.
  const baselines: number[] = [];
  for (const { above, step } of rows) {
    baselines.push(baselines.length ? baselines.at(-1)! + step : above);
  }

  const tops = rows.map(({ above }, index) => baselines[index]! - above);
  const total = baselines.at(-1)! + rows.at(-1)!.below;
  const lines = rows.map(({ clusters, inked, above: _above, below: _below, step: _step, rise: _rise, ...row }, at): TextLine => {
    const line = {
      ...row,
      x: (width - (wraps ? inked : row.width) * size) * alignShares[align],
      y: tops[at]! * size, width: row.width * size, height: ((tops[at + 1] ?? total) - tops[at]!) * size,
      stops: row.stops.map(({ offset, x }) => ({ offset, x: x * size }))
    };
    const y = baselines[at]!;
    let x = 0;
    for (let index = 0; index < clusters.length;) {
      const { look } = clusters[index]!;
      const [first, left] = [letters.length, x];
      for (; clusters[index]?.look === look; index++) {
        const { letters: drawn, advance } = clusters[index]!;
        for (const letter of drawn) {
          let place = places.get(letter.outline);
          if (place === undefined) {
            place = outlines.push(letter.outline) - 1;
            places.set(letter.outline, place);
          }

          // Accents turn with the letter they are on.
          const [left, top] = [inEms(line.x / size + x + letter.x), inEms(y + letter.y)];
          letters.push(course ? [place, left, top, inEms(line.x / size + x + advance / 2)] : [place, left, top]);
        }

        x += advance;
      }

      // Spaces at the end of a line have no line under them.
      const ruled = Math.min(x, inked) - left;
      for (const [from, to] of ruled > 0 ? look.rules : []) {
        const place = outlines.push([rule(ruled, from, to, course ? Math.ceil(ruled * ruleSteps) : 1)]) - 1;
        letters.push([place, inEms(line.x / size + left), inEms(y)]);
      }

      if (look.fill !== undefined && letters.length > first) {
        const last = tints.at(-1);
        if (last?.to === first && last.fill === look.fill) {
          last.to = letters.length;
        } else {
          tints.push({ from: first, to: letters.length, fill: look.fill });
        }
      }
    }

    return line;
  });

  return {
    geometry: {
      ...rest, ...(wraps && { wraps }), ...(weight === undefined ? {} : { weight }), ...(tracking ? { tracking } : {}), ...(spans?.length ? { spans } : {}),
      kind: 'text', width, height: total * size, outlines, letters, ...(tints.length ? { tints } : {}),
      typeset: { baseline: inEms(baselines[0]!), rise: inEms(rows[0]!.rise), faces: facesOf(source, lookOf) }
    },
    lines, space: widthOfSpace(whole.typeface) * size,
    missing: [...looks.values()].flatMap(({ choice, missing }) => (missing.size ? [{ choice, letters: [...missing] }] : []))
  };
}

/** The {@link TextSource} of laid out text. */
export function sourceOf({ kind: _, height: __, outlines: ___, letters: ____, tints: _____, typeset: ______, ...source }: TextGeometry): TextSource {
  return source;
}

function choiceOf({ font, bold, weight, italic }: TextSource, style: SpanStyle): FontChoice {
  return { font: style.font ?? font, weight: style.weight ?? weightOf({ bold, weight }), italic: style.italic ?? italic };
}

/** Which fonts the stretches of `source` are in, for other programs. */
function facesOf(source: TextSource, lookOf: (style: SpanStyle) => Look): NonNullable<TextGeometry['typeset']>['faces'] {
  const faces: NonNullable<TextGeometry['typeset']>['faces'] = [];
  const parts = stretches(source.spans, { start: 0, end: source.text.length });
  for (const { end, style } of parts.length ? parts : [{ end: 0, style: {} }]) {
    const { postScript, leans } = lookOf(style).typeface;
    const last = faces.at(-1);
    if (last?.postScript === postScript && !!last.slanted === leans) {
      last.end = end;
    } else {
      faces.push({ end, postScript, ...(leans ? { slanted: true } : {}) });
    }
  }

  return faces;
}

/** How a stretch of the text is set. Lengths are in ems of the whole text. */
type Look = ReturnType<typeof createLook>;

function createLook(
  source: TextSource, style: SpanStyle, typefaceOf: (choice: FontChoice) => Typeface | undefined, resized: ResizedOutlines
) {
  const choice = choiceOf(source, style);
  const typeface = typefaceOf(choice);
  if (!typeface) {
    throw new Error(`The font ${choice.font} is not loaded.`);
  }

  const [face] = typeface.faces;
  const scale = (style.size ?? source.size) / source.size;
  /** The baseline below the top of a line, whose letters stand in the middle of it. */
  const baseline = (source.lineHeight - face!.ascent - face!.descent) / 2 + face!.ascent;
  const rules = [
    ...(style.underline ?? source.underline ? [face!.underline] : []), ...(style.strike ?? source.strike ? [-face!.xHeight / 2] : [])
  ].map((middle) => [(middle - face!.thickness / 2) * scale, (middle + face!.thickness / 2) * scale] as const);
  const tracking = (style.tracking ?? source.tracking ?? 0) * scale;
  const look = {
    choice, typeface, fill: style.fill, rules,
    above: baseline * scale, below: (source.lineHeight - baseline) * scale, rise: face!.rise * scale,
    missing: new Set<string>(),
    /** `cluster` as part of a paragraph where the stretch starts at `offset`. */
    place: ({ start, end, advance, letters }: ShapedCluster, offset: number): PlacedCluster => ({
      start: start + offset, end: end + offset, advance: advance * scale + tracking, look,
      letters: letters.map(({ outline, x, y }) => ({ outline: scaled(outline, scale, resized), x: x * scale, y: y * scale }))
    })
  };
  return look;
}

type PlacedCluster = ShapedCluster & { look: Look };

/** `outline` larger by `scale`, the same one each time for the same `resized`. */
function scaled(outline: LetterOutline, scale: number, resized: ResizedOutlines): LetterOutline {
  if (scale === 1) {
    return outline;
  }

  let sizes = resized.get(outline);
  if (!sizes) {
    resized.set(outline, sizes = new Map());
  }

  let result = sizes.get(scale);
  if (!result) {
    result = outline.map((contour) => contour.map((value) => inEms(value * scale)));
    sizes.set(scale, result);
  }

  return result;
}

/** Outlines by the one they were made of and how much larger they are. */
type ResizedOutlines = Map<LetterOutline, Map<number, LetterOutline>>;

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
function breakLines<Cluster extends ShapedCluster>(text: string, clusters: readonly Cluster[], width: number): (readonly Cluster[])[] {
  if (width === Infinity) {
    return [clusters];
  }

  const words: { clusters: Cluster[]; space: boolean }[] = [];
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

  const lines: Cluster[][] = [[]];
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

/** Pieces of an em that the line under text on a line bends in. */
const ruleSteps = 4;

/** A bar from the origin to `width`, its long sides in `steps` pieces, wound as letters are, so that it adds to those it crosses. */
function rule(width: number, top: number, bottom: number, steps: number): number[] {
  const across = Array.from({ length: steps + 1 }, (_, step) => (width * step) / steps);
  const corners = [[0, bottom] as const, ...across.map((x) => [x, top] as const), ...across.toReversed().map((x) => [x, bottom] as const)];
  return corners.flatMap(([x, y], index) => {
    const from = corners[index - 1];
    return from ? [(from[0] + x) / 2, (from[1] + y) / 2, x, y] : [x, y];
  }).map(inEms);
}
