// @vitest-environment jsdom
import type { Point } from '@taperpaint/core/camera';
import 'fake-indexeddb/auto';
import { applyMatrix, shapeBounds, vectorShapeSchema, type TextGeometry, type VectorShape } from '@taperpaint/core/vectorShapes';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFonts, type Fonts } from '../fonts';
import { circleFont, serveFonts, stretchFont } from '../../shared/testing/testFonts';
import { createShapes, type VectorCommand, type VectorLayerView } from '../shapes';
import { createText, type PhotoshopText, type Text } from './createText';

let dispose: (() => void) | undefined;
beforeEach(() => localStorage.clear());
afterEach(() => dispose?.());

const pen = { shiftKey: false, altKey: false, pressure: 1 };

it('writes where a tap was, in one step of the drawing, and removes text that ends up empty', async () => {
  const { text, tap, type, commands, written } = await mount();
  tap(100, 100);
  type('Привет');
  expect(text.view()?.shape).toMatchObject({ fill: '#112233', geometry: { text: 'Привет', font: 'sans' } });
  // A tap is where the middle of the first line starts.
  const { matrix, geometry } = text.view()!.shape;
  expect(applyMatrix(matrix, { x: 0, y: geometry.height / 2 })).toEqual({ x: 100, y: 100 });
  expect(commands).toEqual([]);

  tap(500, 500);
  await settled();
  expect(text.view()).toBeUndefined();
  expect(commands.map(({ action }) => action)).toEqual(['add']);
  expect(written()).toEqual(['Привет']);

  // A tap on it puts the caret there; what is typed goes on from the text.
  tap(100, 100);
  expect(text.view()?.selection.focus).toBe(0);
  type('О, ');
  await text.finish();
  flush();
  expect(written()).toEqual(['О, Привет']);
  tap(100, 100);
  key('a', { code: 'KeyA', metaKey: true });
  key('Backspace');
  await text.finish();
  flush();
  expect(written()).toEqual([]);

  tap(100, 100);
  await text.finish();
  expect(commands.map(({ action }) => action)).toEqual(['add', 'put', 'remove']);
});

it('breaks lines to fit a dragged box, and moves the text it wrote', async () => {
  const { text, shapes, drag, type, layers } = await mount();
  drag([300, 200], [100, 120]);
  type('Слова не помещаются в одну строку');
  await text.finish();
  flush();
  const [placed] = layers()[0]!.shapes;
  expect(placed).toMatchObject({ geometry: { wraps: true, width: 200 }, matrix: [1, 0, 0, 1, 100, 120] });
  drag([150, 150], [160, 155]);
  await settled();
  expect(layers()[0]!.shapes[0]!.matrix).toEqual([1, 0, 0, 1, 110, 125]);
  expect(shapes.selected()?.id).toBe(placed!.id);
  expect(text.view()).toBeUndefined();
});

describe('on a line', () => {
  const line: VectorShape = {
    id: 'line', matrix: [1, 0, 0, 1, 100, 200], stroke: { color: '#ff0000', width: 6 },
    geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 0, y: 400 }] }] }
  };
  const circle: VectorShape = { id: 'circle', matrix: [1, 0, 0, 1, 300, 300], geometry: { kind: 'ellipse', width: 200, height: 200 }, fill: '#00ff00' };

  it('starts where a tap on the line of a shape was, reads and is pressed along it, and leaves the shape alone', async () => {
    const { text, shapes, tap, type, layers, commands } = await mount();
    await shapes.add(line);
    // The line that was just drawn is still selected.
    expect(shapes.selected()?.id).toBe('line');
    tap(102, 300);
    expect(text.view()?.shape.geometry.line).toMatchObject({ closed: false, at: 0.25, lift: 3 });
    type('Вниз');
    const { shape } = text.view()!;
    // Down the line its letters stand to the right, on the edge of its paint.
    const { left, right, top } = shapeBounds(shape);
    expect(left).toBeGreaterThan(100);
    expect(right).toBeGreaterThan(130);
    expect(top).toBeGreaterThan(299);

    const width = shape.geometry.width;
    tap(120, 300 + width - 2);
    expect(text.view()?.selection.focus).toBe(4);
    tap(120, 301);
    expect(text.view()?.selection.focus).toBe(0);
    await text.finish();
    flush();
    expect(layers()[0]!.shapes).toMatchObject([line, { geometry: { text: 'Вниз' } }]);
    expect(commands.map(({ action }) => action)).toEqual(['add', 'add']);
    expect(vectorShapeSchema.safeParse(layers()[0]!.shapes[1]).success).toBe(true);

    // On the text a tap writes on, and elsewhere on the line starts another one.
    tap(120, 310);
    expect(text.view()?.shape.id).toBe(shape.id);
    await text.finish();
    tap(98, 560);
    expect(text.view()?.shape.geometry).toMatchObject({ text: '', line: { at: expect.closeTo(0.9, 6) as number } });
  });

  it('stands outside of a closed shape and reads from left to right along an open one, however they were drawn', async () => {
    const { text, shapes, tap, commands } = await mount();
    await shapes.add(circle);
    await shapes.add({ ...line, id: 'back', geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 400, y: 0 }, { x: 0, y: 0 }] }] } });
    shapes.deselect();
    flush();
    tap(400, 300);
    expect(text.view()?.shape.geometry.line).toMatchObject({ closed: true, at: expect.closeTo(0.75, 3) as number });
    expect(text.line()).toEqual({ flipped: false, lift: 0 });
    await text.finish();
    tap(200, 200);
    expect(text.line()).toEqual({ flipped: true, lift: 3 });
    expect(text.view()?.shape.geometry.line?.at).toBeCloseTo(0.75);
    await text.finish();
    // Nothing was typed, so nothing came of it. Inside of the circle it is selected, as before.
    tap(400, 400);
    await settled();
    expect(text.view()).toBeUndefined();
    expect(shapes.selected()?.id).toBe('circle');
    expect(commands.map(({ action }) => action)).toEqual(['add', 'add']);
  });

  it('starts from the bar on the line of the selected shape, held where the shape has that side', async () => {
    const { text, shapes, type } = await mount();
    expect(text.lineOffer()).toBeUndefined();
    await shapes.add(circle);
    flush();
    expect(text.lineOffer()).toBe('write');
    text.style({ align: 'center' });
    await text.takeLine();
    type('Над кругом');
    const { left, right, bottom } = shapeBounds(text.view()!.shape);
    expect((left + right) / 2).toBeCloseTo(400, -1);
    expect(bottom).toBeLessThan(400);
  });

  it('goes to the other side, off the line and along it, is taken off it and put on another, each in one step', async () => {
    const { text, shapes, tap, type, layers, commands } = await mount();
    await shapes.add(line);
    tap(100, 400);
    type('Текст');
    await text.finish();
    flush();
    const latest = () => layers()[0]!.shapes.find((shape): shape is VectorShape & { geometry: TextGeometry } => shape.geometry.kind === 'text')!;
    const before = shapeBounds(latest());
    text.setLine({ flipped: true });
    flush();
    const over = shapeBounds(latest());
    expect(over.right).toBeLessThan(100);
    expect((over.top + over.bottom) / 2).toBeCloseTo((before.top + before.bottom) / 2, -1);
    text.setLine({ lift: 23 }, false);
    text.setLine(undefined);
    text.setLine({ lift: 13 });
    flush();
    expect(shapeBounds(latest()).right).toBeCloseTo(over.right - 10);

    // The handle takes it along, and stops at the middle.
    const { at } = latest().geometry.line!;
    const drag = shapes.dragHandle('slide', { x: 90, y: 500 })!;
    drag.move({ x: 60, y: 540 }, false);
    drag.done(false);
    flush();
    expect(latest().geometry.line!.at).toBeCloseTo(at + 0.1);
    const back = shapes.dragHandle('slide', { x: 0, y: 200 + latest().geometry.line!.at * 400 })!;
    back.move({ x: 0, y: 403 }, false);
    back.done(false);
    flush();
    expect(latest().geometry.line!.at).toBe(0.5);

    text.leaveLine();
    flush();
    expect(text.line()).toBeUndefined();
    expect(latest().geometry.letters.every((letter) => letter.length === 3)).toBe(true);
    const { matrix, geometry } = latest();
    const start = applyMatrix(matrix, { x: 0, y: geometry.typeset!.baseline * geometry.size });
    expect([start.x, start.y].map(Math.round)).toEqual([87, 400]);

    await shapes.choose('vector', ['line', latest().id]);
    flush();
    expect(text.lineOffer()).toBe('put');
    await text.takeLine();
    flush();
    expect(latest().geometry).toMatchObject({ text: 'Текст', line: { at: 0, lift: 3 } });
    expect(shapes.selected()?.id).toBe(latest().id);
    expect(commands.map(({ action }) => action)).toEqual(['add', 'add', 'put', 'put', 'put', 'put', 'put', 'put']);
  });
});

it('goes back word by word through the typing, and then hands undo to the drawing', async () => {
  const { text, tap, type } = await mount();
  tap(0, 0);
  for (const letter of 'раз два') {
    type(letter);
  }
  const shown = () => text.view()?.shape.geometry.text;
  expect(text.step('undo')).toBe(true);
  flush();
  expect(shown()).toBe('раз ');
  key('z', { code: 'KeyZ', ctrlKey: true });
  expect(shown()).toBe('');
  expect(text.step('undo')).toBe(false);
  expect(text.step('redo')).toBe(true);
  expect(text.step('redo')).toBe(true);
  flush();
  expect(shown()).toBe('раз два');
});

it('selects words and paragraphs, moves with the arrows and extends with Shift', async () => {
  const { text, tap, type } = await mount();
  tap(0, 0);
  type('раз два\nтри');
  const range = () => {
    const { anchor, focus } = text.view()!.selection;
    return [anchor, focus];
  };
  key('ArrowLeft', { altKey: true });
  expect(range()).toEqual([8, 8]);
  key('ArrowUp', { shiftKey: true });
  expect(range()).toEqual([8, 0]);
  key('ArrowRight');
  expect(range()).toEqual([8, 8]);
  key('Home');
  key('End', { shiftKey: true });
  expect(range()).toEqual([8, 11]);
  type('!');
  expect(text.view()!.shape.geometry.text).toBe('раз два\n!');

  tap(20, 0);
  tap(20, 0);
  expect(range()).toEqual([0, 3]);
  tap(20, 0);
  expect(range()).toEqual([0, 7]);
});

it('shows what an input method composes, and makes one step of it', async () => {
  const { text, tap, type } = await mount();
  tap(0, 0);
  type('а');
  sink().dispatchEvent(new CompositionEvent('compositionstart'));
  type('にほ');
  type('ん', 1);
  expect(text.view()).toMatchObject({ shape: { geometry: { text: 'аにん' } }, selection: { composing: { start: 1, end: 3 } } });
  sink().dispatchEvent(new CompositionEvent('compositionend'));
  flush();
  expect(text.view()?.selection.composing).toBeUndefined();
  text.step('undo');
  flush();
  expect(text.view()?.shape.geometry.text).toBe('а');
});

it('changes the look of the text being written, the selected one, and the next one', async () => {
  const { text, tap, type, layers, commands } = await mount();
  tap(0, 0);
  type('Раз');
  text.editor.selectAll();
  text.style({ size: 90 }, false);
  text.paint({ fill: '#445566' });
  flush();
  // What only shows goes away again, also when the paint changed meanwhile.
  expect(text.view()?.shape).toMatchObject({ geometry: { size: 48 }, fill: '#445566' });
  text.style({ size: 90 }, false);
  text.style(undefined, false);
  text.style({ bold: true, align: 'center' });
  await text.finish();
  flush();
  expect(layers()[0]!.shapes[0]).toMatchObject({ geometry: { size: 48, bold: true, align: 'center' }, fill: '#445566' });

  text.style({ font: 'mono' });
  await settled();
  expect(commands.at(-1)).toMatchObject({ action: 'put', shapes: [{ geometry: { font: 'mono', text: 'Раз' } }] });
  expect(text.look()).toMatchObject({ font: 'mono', bold: true });
  tap(500, 500);
  type('Два');
  expect(text.view()?.shape.geometry).toMatchObject({ font: 'mono', bold: true, align: 'center' });
});

it('keeps the text when another tool is chosen or the drawing is about to change', async () => {
  const { text, tap, type, written, setTool } = await mount();
  tap(0, 0);
  type('Раз');
  setTool('brush');
  await settled();
  expect(written()).toEqual(['Раз']);
  setTool('text');
  flush();
  expect(text.settle()).toBeUndefined();
  tap(300, 300);
  type('Два');
  await text.settle();
  flush();
  expect(written()).toEqual(['Раз', 'Два']);
  expect(text.settle()).toBeUndefined();
});

it('leaves text open that the drawing did not take', async () => {
  const { text, tap, type, written, refuse } = await mount();
  tap(0, 0);
  type('Раз');
  refuse(true);
  await text.finish();
  flush();
  expect(text.view()?.shape.geometry.text).toBe('Раз');
  refuse(false);
  type(' два');
  await text.finish();
  flush();
  expect(written()).toEqual(['Раз два']);
});

it('opens the selected text with a tap of the shape tool, which only selects it first', async () => {
  const { text, shapes, tap, type, setTool } = await mount();
  tap(0, 0);
  type('Раз');
  setTool('shape');
  await settled();
  shapes.deselect();
  flush();
  tap(5, 0);
  expect(text.view()).toBeUndefined();
  expect(shapes.selected()?.geometry.kind).toBe('text');
  tap(5, 0);
  expect(text.view()?.shape.geometry.text).toBe('Раз');
});

it('writes in a font of the user, at any of its weights, and Bold takes the place of those', async () => {
  const { text, fonts, tap, type, layers, errors } = await mount();
  await fonts.add([fileOf('stretch.ttf', stretchFont), fileOf('circle.otf', circleFont)]);
  tap(0, 0);
  type('AA');
  text.editor.selectAll();
  text.style({ font: 'Stretch', weight: 500 });
  // The font is read first, and the text stays as it was until then.
  expect(text.view()!.shape.geometry.font).toBe('sans');
  await settledOn(() => text.look().font, 'Stretch');
  expect(text.view()!.shape.geometry).toMatchObject({ font: 'Stretch', weight: 500, width: 0.8 * 2 * 48 });
  text.style({ bold: true });
  await settledOn(() => text.look().bold, true);
  expect(text.view()!.shape.geometry).toMatchObject({ font: 'Stretch', bold: true });
  expect(text.view()!.shape.geometry).not.toHaveProperty('weight');
  // Of two fonts chosen one after the other the last one counts.
  text.style({ font: 'Circle' });
  text.style({ font: 'serif' });
  await settledOn(() => text.look().font, 'serif');
  // Text that was done with before its font came gets it all the same.
  text.style({ font: 'Circle' });
  await text.finish();
  await vi.waitFor(() => {
    flush();
    expect(layers()[0]!.shapes[0]!.geometry).toMatchObject({ font: 'Circle', text: 'AA', width: 2 * 48 });
  });
  expect(errors).toEqual([]);
});

it('leaves text in a font that is not here as it is, says so, and writes on once the font came', async () => {
  const { text, shapes, fonts, tap, type, layers, errors } = await mount();
  await fonts.add([fileOf('stretch.ttf', stretchFont)]);
  tap(0, 0);
  text.style({ font: 'Stretch' });
  await settledOn(() => text.look().font, 'Stretch');
  type('A');
  await text.finish();
  flush();
  await fonts.remove('Stretch');
  const before = layers()[0]!.shapes[0];
  shapes.deselect();
  flush();
  tap(5, 0);
  await vi.waitFor(() => expect(errors).toHaveLength(1));
  expect(errors[0]).toMatch(/Stretch/);
  flush();
  expect(text.view()).toBeUndefined();
  expect(text.ready()).toBe(false);
  expect(layers()[0]!.shapes[0]).toBe(before);
  // Its paint needs no font.
  text.paint({ fill: '#abcdef' });
  await settledOn(() => layers()[0]!.shapes[0]!.fill, '#abcdef');

  await fonts.add([fileOf('stretch.ttf', stretchFont)]);
  tap(5, 0);
  await settledOn(() => text.view()?.shape.geometry.font, 'Stretch');
  type('A');
  expect(text.view()!.shape.geometry.text).toBe('AA');
});

it('fills in letters that no font here has, in the text being written, and asks for each once', async () => {
  const asked: string[] = [];
  const { text, tap, type, errors } = await mount((url) => {
    asked.push(url);
    return kanaFont(url);
  });
  tap(0, 0);
  type('あ');
  const square = text.view()!.shape.geometry.width;
  await settledOn(() => text.view()!.shape.geometry.width !== square, true);
  expect(text.view()!.shape.geometry.width).toBeCloseTo(0.6 * 48);
  expect(text.view()!.selection.focus).toBe(1);
  const before = asked.length;
  type('あ');
  expect(text.view()!.shape.geometry.width).toBeCloseTo(1.2 * 48);
  expect(asked).toHaveLength(before);

  // Offline the square stays, with one word about it.
  type('ก');
  await vi.waitFor(() => expect(errors).toHaveLength(1));
  type('กก');
  await text.finish();
  expect(errors).toHaveLength(1);
});

it('gives selected words a look of their own, one step at a time, and keeps it apart from what is typed around them', async () => {
  const { text, tap, type, layers } = await mount();
  tap(0, 0);
  type('раз два');
  select(4, 7);
  text.style({ bold: true });
  text.paint({ fill: '#ff0000' });
  const shown = () => {
    flush();
    return text.view()!;
  };
  const spans = () => shown().shape.geometry.spans;
  expect(spans()).toEqual([{ start: 4, end: 7, weight: 700, fill: '#ff0000' }]);
  expect(shown().shape).toMatchObject({ fill: '#112233', geometry: { bold: false } });
  expect(shown().look).toMatchObject({ bold: true, fill: '#ff0000' });
  // The next text has none of it.
  expect(text.settings().bold).toBe(false);

  // What only shows goes away again.
  text.style({ size: 90 }, false);
  expect(spans()).toMatchObject([{ size: 90 }]);
  text.style(undefined, false);
  expect(spans()).toEqual([{ start: 4, end: 7, weight: 700, fill: '#ff0000' }]);

  select(0, 0);
  type('и ');
  expect(spans()).toMatchObject([{ start: 6, end: 9 }]);
  // Of a selection of both only what all of it has shows as on.
  select(4, 9);
  expect(shown().look.bold).toBe(false);
  key('i', { code: 'KeyI', ctrlKey: true });
  expect(spans()).toEqual([{ start: 4, end: 6, italic: true }, { start: 6, end: 9, weight: 700, fill: '#ff0000', italic: true }]);

  for (const left of [[6, 9], [4, 7], [4, 7]]) {
    text.step('undo');
    flush();
    expect([spans()![0]!.start, spans()![0]!.end]).toEqual(left);
  }

  expect(spans()).toEqual([{ start: 4, end: 7, weight: 700 }]);
  text.step('undo');
  flush();
  expect(spans()).toBeUndefined();
  expect(text.view()!.shape.geometry.text).toBe('раз два');
  for (let step = 0; step < 4; step++) {
    text.step('redo');
  }

  await text.finish();
  flush();
  expect(layers()[0]!.shapes[0]!.geometry).toMatchObject({ text: 'и раз два', spans: [{ italic: true }, { weight: 700, italic: true }] });
});

it('types on in the look chosen at the caret, and forgets it when the caret moves', async () => {
  const { text, tap, type } = await mount();
  const shown = () => {
    flush();
    return text.view()!;
  };
  tap(0, 0);
  type('аб');
  key('b', { code: 'KeyB', metaKey: true });
  expect(shown().look.bold).toBe(true);
  expect(shown().shape.geometry.spans).toBeUndefined();
  type('в');
  type('г');
  key('b', { code: 'KeyB', metaKey: true });
  type('д');
  expect(shown().shape.geometry.spans).toEqual([{ start: 2, end: 4, weight: 700 }]);
  text.paint({ fill: '#ff0000' });
  expect(shown().look.fill).toBe('#ff0000');
  key('ArrowLeft');
  expect(shown().look.fill).toBe('#112233');
  // Lines and alignment are for the whole text wherever the caret is.
  text.style({ align: 'center' });
  expect(shown().shape.geometry.align).toBe('center');
});

it('gives a font to the words it was chosen for when it comes, wherever they are by then', async () => {
  const { text, fonts, tap, type, layers } = await mount();
  await fonts.add([fileOf('stretch.ttf', stretchFont), fileOf('circle.otf', circleFont)]);
  tap(0, 0);
  type('A AA');
  select(2, 4);
  text.style({ font: 'Stretch' });
  select(0, 0);
  type('A ');
  await vi.waitFor(() => {
    flush();
    expect(text.view()!.shape.geometry.spans).toEqual([{ start: 4, end: 6, font: 'Stretch' }]);
  });
  select(0, 1);
  text.style({ font: 'Circle' });
  await text.finish();
  await vi.waitFor(() => {
    flush();
    expect(layers()[0]!.shapes[0]!.geometry).toMatchObject({ font: 'sans', spans: [{ start: 0, end: 1, font: 'Circle' }, { font: 'Stretch' }] });
  });
});

it('changes all words of selected text at once', async () => {
  const { text, tap, type, layers } = await mount();
  tap(0, 0);
  type('раз два');
  select(0, 3);
  text.style({ bold: true });
  text.style({ size: 90 });
  text.paint({ fill: '#ff0000' });
  await text.finish();
  flush();
  expect(text.look().bold).toBe(false);
  text.paint({ fill: '#00ff00' });
  await settledOn(() => layers()[0]!.shapes[0]!.fill, '#00ff00');
  expect(layers()[0]!.shapes[0]!.geometry).not.toHaveProperty('tints');
  text.style({ size: 20 });
  await settledOn(() => (layers()[0]!.shapes[0]!.geometry as { size?: number }).size, 20);
  expect(layers()[0]!.shapes[0]!.geometry).toMatchObject({ spans: [{ start: 0, end: 3, weight: 700 }] });
  text.style({ bold: true });
  await settledOn(() => text.look().bold, true);
  expect(layers()[0]!.shapes[0]!.geometry).not.toHaveProperty('spans');
});

it('writes in text of a Photoshop document, which becomes a shape with the first change', async () => {
  const run = { font: 'Inter-Bold', size: 48, leading: 60, tracking: 0.05, fauxBold: false, fauxItalic: false, underline: false, strikethrough: false };
  const text: PhotoshopText['text'] = {
    text: 'Мост', runs: [{ ...run, length: 1, color: [255, 0, 0] }, { ...run, length: 3, color: [0, 0, 255] }], align: 'left',
    transform: [1, 0, 0, 1, 200, 300], bounds: [0, -40, 130, 12], ink: [2, -36, 128, 0]
  };
  const { text: tool, tap, type, commands, errors } = await mount(undefined, [{ layerId: 'vector', text }]);
  tap(330, 290);
  await settledOn(() => tool.view()?.shape.geometry.text, 'Мост');
  const { shape, selection } = tool.view()!;
  expect(shape).toMatchObject({
    fill: '#0000ff', geometry: { font: 'sans', bold: true, size: 48, lineHeight: 1.25, tracking: 0.05, spans: [{ start: 0, end: 1, fill: '#ff0000' }] }
  });
  // Its first baseline is where Photoshop has it.
  const { baseline } = shape.geometry.typeset!;
  expect(applyMatrix(shape.matrix, { x: 0, y: baseline * 48 })).toEqual({ x: 200, y: expect.closeTo(300, 6) });
  expect(selection.focus).toBe(4);
  // Looking at it changes nothing.
  await tool.finish();
  expect(commands).toEqual([]);

  tap(330, 290);
  await settledOn(() => tool.isWriting(), true);
  type('ы');
  await tool.finish();
  expect(commands).toMatchObject([{ action: 'put', layerId: 'vector', shapes: [{ geometry: { text: 'Мосты' } }] }]);
  expect(errors).toEqual([]);
});

it('says which fonts a text of a Photoshop document needs, and leaves it alone without them', async () => {
  const run = { length: 1, font: 'Nowhere-Bold', size: 48, leading: 60, tracking: 0, fauxBold: false, fauxItalic: false, underline: false, strikethrough: false };
  const { text, tap, errors, commands } = await mount((url) => (url.endsWith('/fonts') ? [] : undefined), [{ layerId: 'vector', text: {
    text: 'A', runs: [{ ...run, color: [0, 0, 0] }], align: 'left', transform: [1, 0, 0, 1, 200, 300], bounds: [0, -40, 30, 12], ink: [0, -40, 30, 12]
  } }]);
  tap(210, 290);
  await vi.waitFor(() => expect(errors).toHaveLength(1));
  expect(errors[0]).toContain('Nowhere-Bold');
  expect(text.isWriting()).toBe(false);
  expect(commands).toEqual([]);
});

it('sets text from elsewhere in the look of the next one, in as many shapes as it takes', async () => {
  const { text, fonts, commands } = await mount();
  await fonts.add([fileOf('stretch.ttf', stretchFont)]);
  text.style({ size: 10 });
  const line = `${'word '.repeat(99)}word\n`;
  const long = line.repeat(50);
  const { shapes, width, height } = (await text.column({
    text: long, spans: [{ start: 0, end: 4, scale: 2, font: 'Stretch' }, { start: 19_000, end: long.length, weight: 700 }]
  }, 200))!;
  expect(shapes.map(({ geometry }) => geometry.text).join('\n')).toBe(long);
  expect(shapes).toHaveLength(2);
  expect(shapes[0]).toMatchObject({
    fill: '#112233', matrix: [1, 0, 0, 1, 0, 0],
    geometry: { size: 10, wraps: true, width: 200, spans: [{ start: 0, end: 4, size: 20, font: 'Stretch' }, { start: 19_000, weight: 700 }] }
  });
  // The next one starts where the one before ends, and what goes over the cut goes on in it.
  expect(shapes[1]!.matrix[5]).toBe(shapes[0]!.geometry.height);
  expect(shapes[1]!.geometry.spans).toMatchObject([{ start: 0, end: shapes[1]!.geometry.text.length, weight: 700 }]);
  expect(height).toBeCloseTo(shapes[0]!.geometry.height + shapes[1]!.geometry.height);
  expect(width).toBe(200);
  // A wide view leaves lines that can be followed.
  expect((await text.column({ text: 'word' }, 5000))!.width).toBe(320);
  expect(commands).toEqual([]);
});

/** Both tools over a drawing that keeps every change at once, and the textarea they write with. */
async function mount(answer?: Parameters<typeof serveFonts>[0], originals: PhotoshopText[] = []) {
  const [layers, setLayers] = createSignal<readonly VectorLayerView[]>([]);
  const [tool, setTool] = createSignal('text');
  const commands: VectorCommand[] = [];
  let refused = false;
  let text!: Text;
  let fonts!: Fonts;
  const errors: string[] = [];
  const shapes = createRoot((stop) => {
    dispose = () => {
      stop();
      document.body.replaceChildren();
    };
    const common = { scale: () => 1, toScreen: (point: Point) => point, toDocument: (point: Point) => point, canEdit: () => true };
    const shapes = createShapes({
      ...common,
      view: () => ({ left: -1000, top: -1000, right: 1000, bottom: 1000 }),
      frames: () => [],
      active: () => tool() === 'text' || tool() === 'shape',
      colors: () => ({ foreground: '#112233', background: '#ffffff' }),
      layers,
      activeLayer: () => 'vector',
      selectLayer: () => undefined,
      async commit(command) {
        if (refused) {
          return { status: 'rolled-back', reason: 'Too large.' };
        }

        commands.push(command);
        setLayers((now) => [{ id: 'vector', shapes: applied(now[0]?.shapes ?? [], command) }]);
        flush();
        return { status: 'committed' };
      },
      preview: async () => undefined,
      press: (held, point) => text.press(held, point),
      reflow: (...drag) => text.reflow(...drag)
    });
    fonts = createFonts({ storage: `fonts-${crypto.randomUUID()}`, fetch: serveFonts(answer), onError: ({ message }) => errors.push(message) });
    text = createText({
      ...common, active: () => tool() === 'text', tool, shapes, color: () => '#112233',
      originals: () => originals.filter(({ layerId }) => !layers().some(({ id }) => id === layerId)),
      hovered: () => undefined, fonts, onError: ({ message }) => errors.push(message)
    });
    return shapes;
  });
  const element = document.createElement('textarea');
  document.body.append(element);
  text.editor.bind(element);
  const { onKeyDown, onInput, onCompositionStart, onCompositionEnd } = text.editor.sink;
  element.addEventListener('keydown', onKeyDown);
  element.addEventListener('input', (event) => onInput(event as InputEvent));
  element.addEventListener('compositionstart', onCompositionStart);
  element.addEventListener('compositionend', onCompositionEnd);
  flush();
  await vi.waitFor(() => {
    flush();
    expect(text.ready()).toBe(true);
  });

  const drag = (from: [number, number], ...to: [number, number][]) => {
    const { canvasAction } = text.canvasAction.enabled({ altKey: false, pointerType: 'pen' }) ? text : shapes;
    canvasAction.run({ x: from[0], y: from[1] }, pen);
    for (const [x, y] of to) {
      canvasAction.move({ x, y }, pen);
    }
    canvasAction.end(false);
    flush();
  };
  return {
    text, shapes, fonts, errors, commands, layers, drag,
    /** Whether the drawing takes no changes. */
    refuse: (on: boolean) => {
      refused = on;
    },
    setTool: (next: string) => {
      setTool(next);
      flush();
    },
    tap: (x: number, y: number) => drag([x, y]),
    /** Types over the selection, or over the last `over` characters, as a browser does. */
    type(typed: string, over = 0) {
      const element = sink();
      element.setRangeText(typed, element.selectionStart - over, element.selectionEnd, 'end');
      element.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: typed }));
      flush();
    },
    written: () => layers()[0]!.shapes.map(({ geometry }) => geometry.kind === 'text' && geometry.text)
  };
}

/** Selects as the browser tells of it, such as from a drag in the text. */
function select(start: number, end: number) {
  sink().focus();
  sink().setSelectionRange(start, end);
  document.dispatchEvent(new Event('selectionchange'));
  flush();
}

async function settledOn<T>(read: () => T, value: T) {
  await vi.waitFor(() => {
    flush();
    expect(read()).toBe(value);
  });
}

function fileOf(name: string, bytes: Uint8Array<ArrayBuffer>): File {
  // jsdom's files cannot be read as bytes.
  return Object.assign(new File([], name), { arrayBuffer: async () => bytes.slice().buffer });
}

/** An internet with a Japanese font, and one with nothing of use. */
function kanaFont(url: string) {
  if (/\/(?:noto-sans-jp|inter)$/.test(url)) {
    return {
      family: 'Kana', weights: [400], styles: ['normal'], unicodeRange: { '[7]': url.endsWith('jp') ? 'U+3041-3096' : 'U+0100' },
      variants: { 400: { normal: { 7: { url: { ttf: 'https://files.test/7-400-normal.ttf' } } } } }
    };
  }

  return url === 'https://files.test/7-400-normal.ttf' ? stretchFont : undefined;
}

function applied(shapes: readonly VectorShape[], command: VectorCommand): readonly VectorShape[] {
  switch (command.action) {
    case 'add':
      return [...shapes, command.shape];
    case 'put':
      return shapes.map((shape) => command.shapes.find(({ id }) => id === shape.id) ?? shape);
    case 'remove':
      return shapes.filter(({ id }) => !command.ids.includes(id));
    default:
      return shapes;
  }
}

function sink() {
  return document.querySelector('textarea')!;
}

function key(key: string, init: KeyboardEventInit = {}) {
  sink().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  flush();
}

async function settled() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  flush();
}
