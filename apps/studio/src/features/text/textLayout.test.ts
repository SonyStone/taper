import { outline, shapeBounds, vectorShapeSchema, type TextSpan, type VectorShape } from '@taperpaint/core/vectorShapes';
import { textCourse } from '@taperpaint/core/vectorTextLine';
import { createRoot } from 'solid-js';
import { describe, expect, it } from 'vitest';
import { serveFonts } from '../../shared/testing/testFonts';
import { createFonts } from '../fonts';
import { caretPlace, cursorAt, lineBoundary, selectionBoxes, verticalCursor } from './textCursor';
import { layoutText, type TextSource } from './textLayout';
import { resizeLines, rewrite, type TextShape } from './writtenText';

// The fonts that come with the editor need no storage, which Node does not have.
const fonts = createRoot(() => createFonts({ fetch: serveFonts(), onError: () => undefined }));
await fonts.load({ font: 'sans' });
const plain: TextSource = { text: '', font: 'sans', size: 20, lineHeight: 1.5, align: 'left', width: 0 };
const lay = (text: string, patch: Partial<TextSource> = {}) => layoutText({ ...plain, text, ...patch }, fonts.typeface);
/** How wide `text` is by itself. */
const measureText = (text: string) => lay(text).geometry.width;
const boxed = (text: string, width: number, patch: Partial<TextSource> = {}) => lay(text, { wraps: true, width, ...patch });
const rows = (layout: ReturnType<typeof lay>) => layout.lines.map(({ text }) => text);

describe('layout', () => {
  it('ends lines where the text does, as wide as the longest, and aligns them to each other', () => {
    const { geometry, lines } = lay('Да\n\nДлиннее', { align: 'right' });
    const wide = measureText('Длиннее');
    expect(geometry).toMatchObject({ width: wide, height: 90 });
    expect(lines.map(({ start, end, x, y }) => ({ start, end, x, y }))).toEqual([
      { start: 0, end: 2, x: wide - measureText('Да'), y: 0 }, { start: 3, end: 3, x: wide, y: 30 }, { start: 4, end: 11, x: 0, y: 60 }
    ]);
  });

  it('breaks lines between words, keeps the spaces, and cuts a word only when no line holds it', () => {
    const width = measureText('один два');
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

it('lays text for a line out as without one, never wraps it, and bends the lines under and through it', () => {
  const line = { closed: false, nodes: [{ x: 0, y: 0, out: { x: 0, y: -80 } }, { x: 200, y: 0, in: { x: 200, y: -80 } }], at: 0.5 };
  const patch = { align: 'center' as const, underline: true };
  const [flat, bent] = [lay('Да нет\nнаверное', patch), lay('Да нет\nнаверное', { ...patch, line, wraps: true, width: 30 })];
  expect(bent.lines).toEqual(flat.lines);
  expect(bent.geometry).toMatchObject({ width: flat.geometry.width, height: flat.geometry.height, line });
  expect(bent.geometry).not.toHaveProperty('wraps');
  expect(bent.geometry.letters.map(([, x, y]) => [x, y])).toEqual(flat.geometry.letters.map(([, x, y]) => [x, y]));
  expect(vectorShapeSchema.safeParse(shape(bent.geometry)).success).toBe(true);

  // What has no turning place is the line under each row: every point of it is as far from the curve as that is thick.
  const rules = bent.geometry.letters.filter((letter) => letter.length === 3);
  expect(rules).toHaveLength(2);
  const { straighten } = textCourse(bent.geometry);
  const [under] = outline({ ...bent.geometry, letters: [rules[0]!] });
  const depths = [under!.start, ...under!.curves.map(([, , end]) => end)].map((point) => straighten(point).y);
  const baseline = bent.geometry.typeset!.baseline * bent.geometry.size;
  expect(new Set(depths.map((depth) => (depth - baseline).toFixed(1))).size).toBe(2);
  expect(Math.min(...depths)).toBeGreaterThan(baseline);
  expect(depths.length).toBeGreaterThan(12);
});

describe('stretches', () => {
  const mixed = (text: string, spans: TextSpan[], patch: Partial<TextSource> = {}) => lay(text, { spans, ...patch });

  it('sets each in its own font, size and weight, on one baseline, as far under the line above as its largest letters need', () => {
    const { geometry, lines, missing } = mixed('аБв\nг', [{ start: 1, end: 2, size: 60, weight: 700 }, { start: 2, end: 3, font: 'mono' }]);
    const [small, large, mono] = [lay('а'), lay('Б', { size: 60, bold: true }), lay('в', { font: 'mono' })];
    expect(lines[0]!.width).toBeCloseTo(small.geometry.width + large.geometry.width + mono.geometry.width);
    // The large letters are on the first line, and the second one follows as closely as its own ask for.
    const baselines = [...new Set(geometry.letters.map(([, , y]) => y * 20))];
    expect(baselines[1]! - baselines[0]!).toBeCloseTo(30, 3);
    expect(lines[1]!.y).toBeCloseTo(lines[0]!.height);
    expect(new Set(geometry.letters.slice(0, 3).map(([, , y]) => y)).size).toBe(1);
    const bounds = shapeBounds(shape(geometry));
    expect(bounds.top).toBeCloseTo(shapeBounds(shape(large.geometry)).top, 3);
    expect(missing).toEqual([]);
    expect(vectorShapeSchema.safeParse(shape(geometry)).success).toBe(true);
  });

  it('wraps and places the caret over them as over one text', () => {
    const { lines } = mixed('один два три', [{ start: 5, end: 8, size: 40 }], { wraps: true, width: measureText('один два') });
    expect(lines.map(({ text }) => text)).toEqual(['один ', 'два ', 'три']);
    expect(lines[1]!.stops.map(({ offset }) => offset)).toEqual([5, 6, 7, 8, 9]);
    // A line without letters is as high as what would be typed there: 30 more than one of the usual size.
    expect(mixed('а\n\nб', [{ start: 2, end: 3, size: 40 }]).geometry.height).toBeCloseTo(lay('а\n\nб').geometry.height + 30);
  });

  it('draws lines under single words, and tells which letters have a color of their own', () => {
    const { geometry } = mixed('раз два', [{ start: 0, end: 3, underline: true, fill: '#ff0000' }, { start: 4, end: 7, fill: null }]);
    // Three letters and the line under them, then three more.
    expect(geometry.letters).toHaveLength(7);
    expect(geometry.tints).toEqual([{ from: 0, to: 4, fill: '#ff0000' }, { from: 4, to: 7, fill: null }]);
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
    const layout = boxed('один два три', measureText('один два'));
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
    expect(boxes[0]!.width).toBeCloseTo(measureText('б '));
    expect(selectionBoxes(layout, 2, 2)).toEqual([]);
  });
});

describe('changing text', () => {
  it('keeps the side or the middle its lines are aligned to where it is, however the text is turned', () => {
    const text = shape(lay('раз', { align: 'center' }).geometry, [0, 1, -1, 0, 100, 50]);
    const { shape: longer } = rewrite(text, { text: 'раз два три' }, fonts.typeface);
    const middle = (of: TextShape) => 50 + of.geometry.width / 2 - 50 + of.matrix[5];
    expect(middle(longer)).toBeCloseTo(middle(text));
    expect(longer.matrix[4]).toBe(100);
    expect(rewrite(text, { bold: false }, fonts.typeface).shape.matrix).toBe(text.matrix);
  });

  it('breaks lines to fit a dragged side, the other one staying', () => {
    const text = shape(lay('один два три').geometry, [1, 0, 0, 1, 10, 0]);
    const narrow = resizeLines(text, -1, { x: 10, y: 0 }, { x: 10 + text.geometry.width / 2, y: 40 }, fonts.typeface);
    expect(narrow.geometry).toMatchObject({ wraps: true, width: text.geometry.width / 2, text: 'один два три' });
    expect(narrow.geometry.height).toBeGreaterThan(30);
    expect(narrow.matrix[4] + narrow.geometry.width).toBeCloseTo(10 + text.geometry.width);
  });
});

function shape(geometry: TextShape['geometry'], matrix: VectorShape['matrix'] = [1, 0, 0, 1, 0, 0]): TextShape {
  return { id: 'text', geometry, matrix, fill: '#000000' };
}
