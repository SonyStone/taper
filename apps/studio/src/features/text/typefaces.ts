import type { TextGeometry } from '@taperpaint/core/vectorShapes';
import monoBold from './fonts/BoardMono-Bold.ttf?url';
import mono from './fonts/BoardMono-Regular.ttf?url';
import serifBold from './fonts/BoardSerif-Bold.ttf?url';
import serif from './fonts/BoardSerif-Regular.ttf?url';
import sansBold from './fonts/Inter-Bold.ttf?url';
import sans from './fonts/Inter-Regular.ttf?url';
import { inEms, parseTrueType, type Face, type Glyph } from './trueType';

/** The fonts of the text tool; each has the letters of Latin-1 and Cyrillic, and some signs. */
export type TextFont = TextGeometry['font'];

/** The faces of every font, regular and bold; italics are slanted ones. */
export type Typefaces = Record<TextFont, { regular: Face; bold: Face }>;

/** Loads the fonts, 320 kB that only text needs. Rejects when they cannot be read. */
export async function loadTypefaces(): Promise<Typefaces> {
  const face = async (url: string) => {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    return parseTrueType(new Uint8Array(await response.arrayBuffer()));
  };
  const faces = await Promise.all([sans, sansBold, serif, serifBold, mono, monoBold].map(face));
  return {
    sans: { regular: faces[0]!, bold: faces[1]! },
    serif: { regular: faces[2]!, bold: faces[3]! },
    mono: { regular: faces[4]!, bold: faces[5]! }
  };
}

/** A face as text is set in it. */
export type Font = {
  face: Face;
  size: number;
  italic: boolean;
  /** Where the letters come from that `face` lacks. */
  spare: Face;
};

export function fontOf(style: Pick<TextGeometry, 'font' | 'size' | 'bold' | 'italic'>, typefaces: Typefaces): Font {
  const weight = style.bold ? 'bold' : 'regular';
  return { face: typefaces[style.font][weight], size: style.size, italic: !!style.italic, spare: typefaces.sans[weight] };
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** `text` in what a reader takes for single characters, each of which the caret passes in one step. */
export function characters(text: string): Iterable<string> {
  return /[\p{Mark}‍\u{10000}-\u{10ffff}]/u.test(text)
    ? Array.from(segmenter.segment(text), ({ segment }) => segment)
    : text;
}

/** The glyph of a character, an empty square for one that no font here has; a space and a tab have no outline. */
export function glyphOf(character: string, { face, spare }: Font): Glyph {
  if (character === '\t') {
    return { advance: 4 * glyphOf(' ', { face, spare, size: 1, italic: false }).advance, outline: [] };
  }

  const composed = character.normalize('NFC');
  const code = composed.codePointAt(0)!;
  const single = composed.length === (code > 65535 ? 2 : 1);
  return (single ? (face.glyph(code) ?? spare.glyph(code)) : undefined) ?? spare.glyph(missing)!;
}

/** □, which the sans face has. */
const missing = 0x25a1;

/** The outline of `glyph`, slanted over the baseline for italics. */
export function outlineOf(glyph: Glyph, italic: boolean): number[][] {
  if (!italic) {
    return glyph.outline;
  }

  let outline = slanted.get(glyph);
  if (!outline) {
    outline = glyph.outline.map((contour) => contour.map((value, index) => (index % 2 ? value : inEms(value - slant * contour[index + 1]!))));
    slanted.set(glyph, outline);
  }

  return outline;
}

/** How far italics lean over an em, in ems. */
const slant = 0.2;
const slanted = new WeakMap<Glyph, number[][]>();

/** How wide `text`, a part of a line, is set. */
export function measureText(text: string, font: Font): number {
  let advance = 0;
  for (const character of characters(text)) {
    advance += glyphOf(character, font).advance;
  }

  return advance * font.size;
}
