import type * as HarfBuzz from 'harfbuzzjs';

/** The contours of a letter as `TextGeometry` keeps them: `[x, y, cx, cy, x, y, …]` in ems, y down from the baseline. */
export type LetterOutline = number[][];

/** What belongs together in shaped text: one letter, or several that the font joins, with their marks. */
export type ShapedCluster = {
  /** Where it starts and ends in the text. */
  start: number;
  end: number;
  /** How far it moves what follows, in ems. */
  advance: number;
  /** Its outlines, each from where the cluster begins on the baseline, in ems. A space has none. */
  letters: { outline: LetterOutline; x: number; y: number }[];
};

/** A font face in one weight. Lengths are in ems, up and down from the baseline as positive numbers. */
export type Face = {
  /** How far lines of it reach over and under the baseline. */
  ascent: number;
  descent: number;
  /** Height of a letter such as x, and of the letter d. */
  xHeight: number;
  rise: number;
  /** The name documents of other programs know it by. */
  postScript: string;
  /** How far the middle of an underline lies under the baseline, and how thick it is. */
  underline: number;
  thickness: number;
  /** Whether it has a letter of its own for a code point. */
  has: (code: number) => boolean;
  /**
   * Sets text of one `script`, an ISO 15924 tag, from left to right: with the kerning, the ligatures and the marks the
   * font asks for. A character it lacks shows as whatever the font has for that; see `has`.
   */
  shape: (text: string, script: string | undefined) => ShapedCluster[];
};

/** A face that a font file holds. */
export type FileFace = {
  /** Its place in the file. */
  index: number;
  family: string;
  /** The least and the most weight it can take, the same for most fonts. */
  weight: [least: number, most: number];
  italic: boolean;
  /** The name documents of other programs know it by. */
  postScript: string;
};

export type Shaper = {
  /** Lists the faces of a TrueType or OpenType file or collection. Throws a readable error for anything else. */
  read(bytes: Uint8Array): FileFace[];
  /** Opens a face of a file at `weight`, which only variable fonts mind. */
  open(bytes: Uint8Array, face?: { index?: number | undefined; weight?: number | undefined }): Face;
};

/** Loads HarfBuzz, half a megabyte that only text needs. */
export async function loadShaper(): Promise<Shaper> {
  return createShaper(await import('harfbuzzjs'));
}

function createShaper(hb: typeof HarfBuzz): Shaper {
  /** What the drawing functions collect; they run within one call of `drawGlyph`. */
  let pen: ReturnType<typeof createPen>;
  const drawing = new hb.DrawFuncs();
  drawing.setMoveToFunc((x, y) => pen.move(x, y));
  drawing.setLineToFunc((x, y) => pen.line(x, y));
  drawing.setQuadraticToFunc((cx, cy, x, y) => pen.curve(cx, cy, x, y));
  drawing.setCubicToFunc((ax, ay, bx, by, x, y) => pen.cubic(ax, ay, bx, by, x, y));
  drawing.setClosePathFunc(() => pen.close());

  return {
    read(bytes) {
      const blob = new hb.Blob(bytes);
      return Array.from({ length: faceCount(bytes) }, (_, index) => {
        const face = new hb.Face(blob, index);
        if (!outlineTables.some((name) => face.referenceTable(name)?.length)) {
          throw new Error('It has pictures instead of outlines, which text cannot be made of.');
        }

        const axis = face.getAxisInfos().wght;
        const os2 = view(face.referenceTable('OS/2'));
        const weight = os2 && os2.byteLength >= 64 ? Math.max(1, Math.min(1000, os2.getUint16(4))) : 400;
        return {
          index,
          family: face.getName(typographicFamily, 'en') || face.getName(family, 'en') || 'Unnamed font',
          weight: axis ? [Math.max(1, Math.round(axis.min)), Math.min(1000, Math.round(axis.max))] : [weight, weight],
          italic: !!os2 && os2.byteLength >= 64 && (os2.getUint16(62) & 1) === 1,
          postScript: face.getName(postScriptName, 'en')
        };
      });
    },
    open(bytes, { index = 0, weight } = {}) {
      const face = new hb.Face(new hb.Blob(bytes), index);
      const font = new hb.Font(face);
      if (weight !== undefined && face.getAxisInfos().wght) {
        font.setVariations([new hb.Variation('wght', weight)]);
      }

      const em = face.upem;
      const metric = (tag: Parameters<typeof font.getMetricPosition>[0]) => font.getMetricPositionWithFallback(tag) / em;
      const { ascender, descender } = font.hExtents();
      // PostScript outlines turn the other way, and would cut holes where an underline or another font's letter crosses.
      const turned = !face.referenceTable('glyf')?.length;
      const outlines = new Map<number, LetterOutline>();
      const outlineOf = (glyph: number) => {
        let outline = outlines.get(glyph);
        if (!outline) {
          pen = createPen(em);
          font.drawGlyph(glyph, drawing);
          outline = pen.contours(turned);
          outlines.set(glyph, outline);
        }

        return outline;
      };
      const known = new Map<number, boolean>();
      const d = font.nominalGlyph(100);

      return {
        postScript: face.getName(postScriptName, 'en'),
        rise: d === undefined ? ascender / em : -Math.min(0, ...outlineOf(d).flatMap((contour) => contour.filter((_, index) => index % 2))),
        ascent: ascender / em,
        descent: -descender / em,
        xHeight: metric(hb.MetricsTag.X_HEIGHT),
        underline: -metric(hb.MetricsTag.UNDERLINE_OFFSET),
        thickness: metric(hb.MetricsTag.UNDERLINE_SIZE),
        has(code) {
          let has = known.get(code);
          if (has === undefined) {
            has = font.nominalGlyph(code) !== undefined;
            known.set(code, has);
          }

          return has;
        },
        shape(text, script) {
          const buffer = new hb.Buffer();
          buffer.addText(text);
          buffer.setDirection(hb.Direction.LTR);
          if (script) {
            buffer.setScript(script);
          }

          buffer.guessSegmentProperties();
          hb.shape(font, buffer);
          const positions = buffer.getGlyphPositions();
          const clusters: ShapedCluster[] = [];
          buffer.getGlyphInfos().forEach(({ codepoint, cluster }, index) => {
            let last = clusters.at(-1);
            if (last?.start !== cluster) {
              if (last) {
                last.end = cluster;
              }

              last = { start: cluster, end: text.length, advance: 0, letters: [] };
              clusters.push(last);
            }

            const { xAdvance, xOffset, yOffset } = positions[index]!;
            const outline = outlineOf(codepoint);
            if (outline.length) {
              last.letters.push({ outline, x: last.advance + xOffset / em, y: -yOffset / em });
            }

            last.advance += xAdvance / em;
          });
          return clusters;
        }
      };
    }
  };
}

/** Collects the contours of one glyph, drawn in units of the font with y up. */
function createPen(em: number) {
  const contours: LetterOutline = [];
  let current: number[] = [];
  let [atX, atY] = [0, 0];
  const curve = (cx: number, cy: number, x: number, y: number) => {
    current.push(cx, cy, x, y);
    [atX, atY] = [x, y];
  };
  const line = (x: number, y: number) => {
    if (x !== atX || y !== atY) {
      curve((atX + x) / 2, (atY + y) / 2, x, y);
    }
  };
  const close = () => {
    if (current.length > 2) {
      line(current[0]!, current[1]!);
      contours.push(current);
    }

    current = [];
  };

  return {
    move(x: number, y: number) {
      close();
      current = [x, y];
      [atX, atY] = [x, y];
    },
    line,
    curve,
    /** A cubic curve as quadratic ones no further from it than `closeness`. */
    cubic(ax: number, ay: number, bx: number, by: number, x: number, y: number) {
      const [x0, y0] = [atX, atY];
      const off = (Math.hypot(x - 3 * bx + 3 * ax - x0, y - 3 * by + 3 * ay - y0) * Math.sqrt(3)) / 36 / em;
      const steps = Math.max(1, Math.ceil(Math.cbrt(off / closeness)));
      const at = (t: number, p: number, q: number, r: number, s: number) =>
        (1 - t) ** 3 * p + 3 * t * (1 - t) ** 2 * q + 3 * t ** 2 * (1 - t) * r + t ** 3 * s;
      const slope = (t: number, p: number, q: number, r: number, s: number) =>
        3 * (1 - t) ** 2 * (q - p) + 6 * t * (1 - t) * (r - q) + 3 * t ** 2 * (s - r);
      for (let step = 0; step < steps; step++) {
        const [from, to] = [step / steps, (step + 1) / steps];
        // The control point that keeps the middle of the piece where it is, given its ends and their slopes.
        const pull = (p: number, q: number, r: number, s: number) =>
          (at(from, p, q, r, s) + at(to, p, q, r, s)) / 2 + ((slope(from, p, q, r, s) - slope(to, p, q, r, s)) * (to - from)) / 4;
        curve(pull(x0, ax, bx, x), pull(y0, ay, by, y), at(to, x0, ax, bx, x), at(to, y0, ay, by, y));
      }
    },
    close,
    contours(turned: boolean): LetterOutline {
      close();
      return contours.map((contour) => {
        const points = Array.from({ length: contour.length / 2 }, (_, index) => [contour[2 * index]!, contour[2 * index + 1]!] as const);
        return (turned ? points.reverse() : points).flatMap(([x, y]) => [inEms(x / em), inEms(-y / em)]);
      });
    }
  };
}

/** `value` without digits nobody could see, which the drawing would have to store. */
export function inEms(value: number): number {
  return Math.round(value * 1e5) / 1e5 + 0;
}

/** How many faces `bytes` holds; throws for what is no font file. */
function faceCount(bytes: Uint8Array): number {
  const file = view(bytes)!;
  const signature = file.byteLength >= 12 ? file.getUint32(0) : 0;
  if (signature === tag('ttcf')) {
    return file.getUint32(8);
  }

  if (signature === tag('wOFF') || signature === tag('wOF2')) {
    throw new Error('It is a web font. Use its .ttf or .otf file.');
  }

  if (![0x00010000, tag('true'), tag('OTTO')].includes(signature)) {
    throw new Error('It is not a font file.');
  }

  return 1;
}

function view(bytes: Uint8Array | undefined) {
  return bytes && new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function tag(name: string): number {
  return new DataView(new TextEncoder().encode(name).buffer).getUint32(0);
}

/** Any of these holds the outlines. */
const outlineTables = ['glyf', 'CFF ', 'CFF2'];
/** Names in the `name` table. */
const family = 1;
const postScriptName = 6;
const typographicFamily = 16;
/** In ems: a tenth of a pixel in letters a thousand pixels high. */
const closeness = 1e-4;
