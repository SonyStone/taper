import { expect, it } from 'vitest';
import { loadShaper, type LetterOutline } from './shaper';
import { circleFont, fontFile, stretchFont } from '../../shared/testing/testFonts';
import { setText, type Typeface } from './typeface';

const shaper = await loadShaper();
const inter = shaper.open(fontFile('Inter-Regular.ttf'));
const plain: Typeface = { faces: [inter], spares: [], leans: false, postScript: 'Inter-Regular', awaits: () => false };

it.each(['Inter', 'BoardSerif', 'BoardMono'])('%s has the Russian and Latin letters, their contours closed', (name) => {
  for (const weight of ['Regular', 'Bold']) {
    const face = shaper.open(fontFile(`${name}-${weight}.ttf`));
    for (const letter of 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдеёжзийклмнопрстуфхцчшщъыьэюяABCXYZabcxyzéüñß0123456789«»—…№') {
      expect(face.has(letter.codePointAt(0)!), letter).toBe(true);
      const [{ advance, letters }] = face.shape(letter, undefined) as [ReturnType<typeof face.shape>[number]];
      expect(advance, letter).toBeGreaterThan(0);
      expect(letters.length, letter).toBeGreaterThan(0);
      for (const contour of letters.flatMap(({ outline }) => outline)) {
        expect(contour.length % 4, letter).toBe(2);
        expect(contour.slice(-2), letter).toEqual(contour.slice(0, 2));
      }
    }
  }
});

it('names the faces of a file, and says what is wrong with one that has none', () => {
  expect(shaper.read(fontFile('Inter-Bold.ttf'))).toEqual([
    { index: 0, family: 'Inter', weight: [700, 700], italic: false, postScript: 'Inter-Bold' }
  ]);
  const bytes = (text: string) => new Uint8Array([...new TextEncoder().encode(text), ...new Array<number>(20).fill(0)]);
  expect(() => shaper.read(bytes('wOF2'))).toThrow(/web font/);
  expect(() => shaper.read(bytes('PNG!'))).toThrow(/not a font/);
  expect(() => shaper.read(new Uint8Array())).toThrow(/not a font/);
});

it('draws PostScript curves where they are, turned the way other letters are', () => {
  // The glyph A of the font is a circle of cubic curves, a tenth of an em off the origin.
  const face = shaper.open(circleFont);
  const [outline] = face.shape('A', undefined)[0]!.letters.map((letter) => letter.outline) as [LetterOutline];
  const [contour] = outline as [number[]];
  for (let at = 0; at + 4 < contour.length; at += 4) {
    const [x, y, cx, cy, ex, ey] = contour.slice(at, at + 6) as [number, number, number, number, number, number];
    for (const [px, py] of [[x, y], [(x + 2 * cx + ex) / 4, (y + 2 * cy + ey) / 4]] as const) {
      expect(Math.hypot(px - 0.5, py + 0.4)).toBeCloseTo(0.4, 3);
    }
  }

  const solid = inter.shape('l', undefined)[0]!.letters[0]!.outline[0]!;
  expect(Math.sign(area(contour))).toBe(Math.sign(area(solid)));
});

it('opens a variable font at the weight asked for', () => {
  expect(shaper.read(stretchFont)).toEqual([
    { index: 0, family: 'Stretch', weight: [100, 900], italic: false, postScript: 'Stretch-Regular' }
  ]);
  const width = (weight?: number) => {
    const { advance, letters } = shaper.open(stretchFont, { weight }).shape('A', undefined)[0]!;
    return [advance, Math.max(...letters[0]!.outline[0]!.filter((_, index) => index % 2 === 0))];
  };
  expect(width()).toEqual([0.6, 0.1]);
  expect(width(500)).toEqual([0.8, 0.3]);
  expect(width(900)).toEqual([1, 0.5]);
});

it('shows a character no font has as an empty square, and tells which', () => {
  const { clusters, missing } = setText('a👍🏻\tשb', plain);
  expect(clusters.map(({ start, end }) => [start, end])).toEqual([[0, 1], [1, 5], [5, 6], [6, 7], [7, 8]]);
  const [square] = setText('□', plain).clusters;
  expect(clusters[1]).toMatchObject({ advance: square!.advance, letters: square!.letters });
  expect(clusters[2]!.letters).toEqual([]);
  // Hebrew runs the other way, which no font can help yet.
  expect(clusters[3]).toMatchObject({ letters: square!.letters });
  expect(missing).toEqual(['👍🏻']);
});

it('takes a letter and its mark for one, and for the letter that has the mark', () => {
  const [one, ...rest] = setText('й'.normalize('NFD'), plain).clusters;
  expect(rest).toEqual([]);
  expect(one).toMatchObject({ start: 0, end: 2, advance: setText('й', plain).clusters[0]!.advance });
});

it('sets what a font lacks in another one, and asks for what the font still waits for', () => {
  const serif = shaper.open(fontFile('BoardSerif-Regular.ttf'));
  // Only the letters a and b of the serif font are here.
  const partial = { ...serif, has: (code: number) => code === 97 || code === 98 };
  const { clusters, missing } = setText('abcd', { faces: [partial], spares: [inter], leans: false, postScript: 'Partial', awaits: (code) => code === 99 });
  expect(clusters[0]!.advance).toBe(serif.shape('a', 'Latn')[0]!.advance);
  expect(clusters[2]!.advance).toBe(inter.shape('c', 'Latn')[0]!.advance);
  expect(missing).toEqual(['c']);
});

/** Twice the area inside a contour, whose sign tells which way it turns. */
function area(contour: readonly number[]): number {
  let sum = 0;
  for (let at = 0; at + 4 < contour.length; at += 4) {
    sum += contour[at]! * contour[at + 5]! - contour[at + 4]! * contour[at + 1]!;
  }

  return sum;
}
