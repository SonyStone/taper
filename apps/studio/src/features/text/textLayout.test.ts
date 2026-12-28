import { vectorShapeSchema, shapeBounds, type VectorShape } from '@taperpaint/core/vectorShapes';
import { describe, expect, it } from 'vitest';
import { readTypefaces } from './readTypefaces';
import { caretPlace, cursorAt, lineBoundary, selectionBoxes, verticalCursor } from './textCursor';
import { layoutText, type TextSource } from './textLayout';
import { fontOf, glyphOf, measureText } from './typefaces';
import { resizeLines, rewrite, type TextShape } from './writtenText';

const typefaces = readTypefaces();
const plain: TextSource = { text: '', font: 'sans', size: 20, lineHeight: 1.5, align: 'left', width: 0 };
const lay = (text: string, patch: Partial<TextSource> = {}) => layoutText({ ...plain, text, ...patch }, typefaces);
const boxed = (text: string, width: number, patch: Partial<TextSource> = {}) => lay(text, { wraps: true, width, ...patch });
const rows = (layout: ReturnType<typeof lay>) => layout.lines.map(({ text }) => text);

describe('fonts', () => {
  it.each(['sans', 'serif', 'mono'] as const)('%s has the Russian and Latin letters, their contours closed', (font) => {
    for (const bold of [false, true]) {
      const face = fontOf({ font, size: 1, bold }, typefaces);
      for (const letter of 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдеёжзийклмнопрстуфхцчшщъыьэюяABCXYZabcxyzéüñß0123456789«»—…№') {
        const { advance, outline } = face.face.glyph(letter.codePointAt(0)!)!;
        expect(advance, letter).toBeGreaterThan(0);
        expect(outline.length, letter).toBeGreaterThan(0);
        for (const contour of outline) {
          expect(contour.slice(-2), letter).toEqual(contour.slice(0, 2));
        }
      }
    }
  });

  it('sets a character it lacks as an empty square, and one of many code points as a single one', () => {
    const font = fontOf(plain, typefaces);
    expect(glyphOf('👍🏻', font)).toBe(glyphOf('□', font));
    expect(measureText('👍🏻', font)).toBe(measureText('□', font));
    // The letter and its mark apart are the letter with the mark.
    expect(glyphOf('й'.normalize('NFD'), font)).toBe(glyphOf('й', font));
  });
});

describe('layout', () => {
  it('ends lines where the text does, as wide as the longest, and aligns them to each other', () => {
    const { geometry, lines, font } = lay('Да\n\nДлиннее', { align: 'right' });
    const wide = measureText('Длиннее', font);
    expect(geometry).toMatchObject({ width: wide, height: 90 });
    expect(lines.map(({ start, end, x, y }) => ({ start, end, x, y }))).toEqual([
      { start: 0, end: 2, x: wide - measureText('Да', font), y: 0 }, { start: 3, end: 3, x: wide, y: 30 }, { start: 4, end: 11, x: 0, y: 60 }
    ]);
  });

  it('breaks lines between words, keeps the spaces, and cuts a word only when no line holds it', () => {
    const width = measureText('один два', fontOf(plain, typefaces));
    expect(rows(boxed('один два три', width))).toEqual(['один два ', 'три']);
    expect(rows(boxed('один    \nдва', width))).toEqual(['один    ', 'два']);
    const long = rows(boxed('в превысокомногорассмотрительствующий', width));
    expect(long[0]).toBe('в ');
    expect(long.length).toBeGreaterThan(3);
    expect(long.join('')).toBe('в превысокомногорассмотрительствующий');
    // Every character is on one line, whatever the width.
    expect(rows(boxed('узко', 1))).toEqual(['у', 'з', 'к', 'о']);
    // Spaces that hang over the side do not push a centered line off its middle.
    const [first] = boxed('один два три', width, { align: 'center' }).lines;
    expect(first!.x).toBeCloseTo(0);
  });

  it('keeps each letter once, slants italics over the baseline and draws lines under and through', () => {
    const { geometry } = lay('АББА', { size: 100 });
    expect(geometry.outlines).toHaveLength(2);
    expect(geometry.letters.map(([index]) => index)).toEqual([0, 1, 1, 0]);
    expect(vectorShapeSchema.safeParse(shape(geometry)).success).toBe(true);
    const upright = shapeBounds(shape(geometry));
    const [pillar, leaning] = [false, true].map((italic) => shapeBounds(shape(lay('П', { size: 100, italic }).geometry)));
    expect(leaning!.right - pillar!.right).toBeCloseTo(0.2 * (pillar!.bottom - pillar!.top));
    expect(leaning).toMatchObject({ left: pillar!.left, top: pillar!.top, bottom: pillar!.bottom });
    const ruled = shapeBounds(shape(lay('АББА', { size: 100, underline: true, strike: true }).geometry));
    expect(ruled.bottom).toBeGreaterThan(upright.bottom + 5);
    expect(lay('АББА  ', { underline: true }).geometry.letters).toHaveLength(5);
  });
});

describe('caret', () => {
  it.each(['left', 'center', 'right'] as const)('comes back to every place it stands at, aligned %s', (align) => {
    const layout = boxed('Шаг 1\nЁж и ещё немного слов', 90, { align });
    expect(layout.lines.length).toBeGreaterThan(3);
    for (const line of layout.lines) {
      for (let offset = line.start; offset < line.end; offset++) {
        const { x, y, height } = caretPlace(layout, { focus: offset });
        expect(cursorAt(layout, { x, y: y + height / 2 }).focus).toBe(offset);
      }
    }
  });

  it('stands on either line where a word wraps, and keeps its column through a short line', () => {
    const layout = boxed('один два три', measureText('один два', fontOf(plain, typefaces)));
    const wrap = layout.lines[0]!.end;
    expect(caretPlace(layout, { focus: wrap }).y).toBe(30);
    expect(caretPlace(layout, { focus: wrap, upstream: true }).y).toBe(0);
    expect(lineBoundary(layout, { focus: 2 }, true)).toEqual({ focus: wrap, upstream: true });

    const uneven = lay('длинная\nя\nдлинная');
    const down = verticalCursor(uneven, { focus: 6 }, 1);
    expect(down.focus).toBe(9);
    expect(verticalCursor(uneven, down, 1).focus).toBe(16);
    expect(verticalCursor(uneven, { focus: 2 }, -1).focus).toBe(0);
  });

  it('marks selected text line by line, a line break as a space', () => {
    const layout = lay('аб\nвг');
    const boxes = selectionBoxes(layout, 4, 1);
    expect(boxes.map(({ y }) => y)).toEqual([0, 30]);
    expect(boxes[0]!.width).toBeCloseTo(measureText('б ', layout.font));
    expect(selectionBoxes(layout, 2, 2)).toEqual([]);
  });
});

describe('changing text', () => {
  it('keeps the side or the middle its lines are aligned to where it is, however the text is turned', () => {
    const text = shape(lay('раз', { align: 'center' }).geometry, [0, 1, -1, 0, 100, 50]);
    const { shape: longer } = rewrite(text, { text: 'раз два три' }, typefaces);
    const middle = (of: TextShape) => 50 + of.geometry.width / 2 - 50 + of.matrix[5];
    expect(middle(longer)).toBeCloseTo(middle(text));
    expect(longer.matrix[4]).toBe(100);
    expect(rewrite(text, { bold: false }, typefaces).shape.matrix).toBe(text.matrix);
  });

  it('breaks lines to fit a dragged side, the other one staying', () => {
    const text = shape(lay('один два три').geometry, [1, 0, 0, 1, 10, 0]);
    const narrow = resizeLines(text, -1, { x: 10, y: 0 }, { x: 10 + text.geometry.width / 2, y: 40 }, typefaces);
    expect(narrow.geometry).toMatchObject({ wraps: true, width: text.geometry.width / 2, text: 'один два три' });
    expect(narrow.geometry.height).toBeGreaterThan(30);
    expect(narrow.matrix[4] + narrow.geometry.width).toBeCloseTo(10 + text.geometry.width);
  });
});

function shape(geometry: TextShape['geometry'], matrix: VectorShape['matrix'] = [1, 0, 0, 1, 0, 0]): TextShape {
  return { id: 'text', geometry, matrix, fill: '#000000' };
}
