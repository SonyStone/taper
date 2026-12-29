// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { applyMatrix, type VectorShape } from '@taperpaint/core/vectorShapes';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createFonts, type Fonts } from '../fonts';
import { circleFont, serveFonts, stretchFont } from '../../shared/testing/testFonts';
import { createShapes, type VectorCommand, type VectorLayerView } from '../shapes';
import { createText, type Text } from './createText';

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
  type('A');
  text.style({ font: 'Stretch' });
  await settledOn(() => text.look().font, 'Stretch');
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

/** Both tools over a drawing that keeps every change at once, and the textarea they write with. */
async function mount(answer?: Parameters<typeof serveFonts>[0]) {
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
    const common = { scale: () => 1, canEdit: () => true };
    const shapes = createShapes({
      ...common,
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
      fonts, onError: ({ message }) => errors.push(message)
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
