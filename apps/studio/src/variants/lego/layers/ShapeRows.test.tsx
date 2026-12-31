// @vitest-environment jsdom
import { createDocument, type DocumentNode, type LayerAction } from '@taperpaint/core/document';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MaskView } from '../../../features/engine';
import { createLayerProperties } from '../../../features/properties';
import { createDocumentLayers } from './documentLayers';
import { LayersStripPart } from './LayersStripPart';

let dispose: (() => void) | undefined;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('keeps the shapes of a layer closed until asked for, then lists them topmost first', () => {
  const { button, rows } = mount({ wide: true });
  expect(rows()).toEqual([]);
  expect(document.querySelector('[aria-label="Shapes of Paint"]')).toBeNull();
  button('Shapes of Drawn').click();
  flush();
  expect(rows()).toEqual(['Ellipse', 'Rectangle', 'Rectangle']);
  button('Shapes of Drawn').click();
  flush();
  expect(rows()).toEqual([]);
});

it('selects shapes with a tap and shows what is selected on the canvas', () => {
  const { button, row, select, setChosen } = mount({ wide: true });
  button('Shapes of Drawn').click();
  flush();
  row('b').click();
  row('c').dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
  expect(select.mock.calls).toEqual([[{ layerId: 'Drawn', id: 'b', adds: false }], [{ layerId: 'Drawn', id: 'c', adds: true }]]);
  setChosen(['b']);
  flush();
  expect(['a', 'b', 'c'].map((id) => row(id).ariaPressed)).toEqual(['false', 'true', 'false']);
});

it('shows the shapes in place of the layers in the narrow strip, until another layer becomes active', () => {
  const { button, rows, model } = mount({ wide: false });
  button('Open the shapes of Drawn').click();
  flush();
  expect([rows().length, document.querySelectorAll('[data-layer-tile]').length]).toEqual([3, 0]);
  button('Back from the shapes of Drawn').click();
  flush();
  expect(rows()).toEqual([]);
  button('Open the shapes of Drawn').click();
  flush();
  model().select('Paint');
  flush();
  expect([rows().length, document.querySelectorAll('[data-layer-tile]').length]).toEqual([0, 2]);
});

it('puts a dragged shape beside the row it is dropped on, with the others selected if it is one of them', () => {
  const { button, row, select, order, setChosen } = mount({ wide: true });
  button('Shapes of Drawn').click();
  flush();
  // From the top, c, to under the lowest, a.
  drag(row('c'), 10, 2 * 28 + 20);
  expect(order).toHaveBeenLastCalledWith({ layerId: 'Drawn', ids: ['c', 'a', 'b'] });
  expect(select).not.toHaveBeenCalled();
  setChosen(['a', 'b']);
  flush();
  drag(row('a'), 2 * 28 + 10, 5);
  expect(order).toHaveBeenLastCalledWith({ layerId: 'Drawn', ids: ['c', 'a', 'b'] });
  // Back where it was, and cancelled.
  order.mockClear();
  drag(row('c'), 10, 26);
  drag(row('c'), 10, 70, 'pen', 'pointercancel');
  expect(order).not.toHaveBeenCalled();
});

it('leaves a swipe of a finger to scrolling, and drags once it held a row', () => {
  vi.useFakeTimers();
  const { button, row, order } = mount({ wide: true });
  button('Shapes of Drawn').click();
  flush();
  drag(row('c'), 10, 76, 'touch');
  expect(order).not.toHaveBeenCalled();
  press(row('c'), 'pointerdown', 10, 'touch');
  vi.advanceTimersByTime(250);
  flush();
  const move = new Event('touchmove', { bubbles: true, cancelable: true });
  row('c').dispatchEvent(move);
  expect(move.defaultPrevented).toBe(true);
  press(window, 'pointermove', 76, 'touch');
  press(window, 'pointerup', 76, 'touch');
  expect(order).toHaveBeenCalledOnce();
});

function drag(from: Element, start: number, end: number, pointerType = 'pen', ending = 'pointerup') {
  press(from, 'pointerdown', start, pointerType);
  press(window, 'pointermove', (start + end) / 2, pointerType);
  press(window, 'pointermove', end, pointerType);
  press(window, ending, end, pointerType);
}

function press(target: EventTarget, type: string, clientY: number, pointerType: string) {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: 20, clientY, pointerId: 3, pointerType }));
  flush();
}

/** The strip over a drawing of a layer of pixels under one of three shapes, a to c from the bottom. */
function mount({ wide }: { wide: boolean }) {
  const shape = (id: string, kind: 'rect' | 'ellipse'): VectorShape => ({ id, matrix: [1, 0, 0, 1, 0, 0], geometry: { kind, width: 9, height: 9 }, fill: '#000000' });
  const raster = (id: string, patch: Partial<DocumentNode>) => ({ id, name: id, visible: true, opacity: 1, blend: 'normal', tiles: new Map(), ...patch }) as DocumentNode;
  const drawing = createDocument();
  drawing.replace([raster('Paint', {}), raster('Drawn', { shapes: [shape('a', 'rect'), shape('b', 'rect'), shape('c', 'ellipse')] })], 'Paint');
  const [state, setState] = createSignal(drawing.state());
  const [maskView] = createSignal<MaskView>({ overlay: false, paint: 'reveal' });
  const [chosen, setChosen] = createSignal<string[]>([]);
  const [select, order] = [vi.fn(), vi.fn()];
  let model!: ReturnType<typeof createDocumentLayers>;
  dispose = render(() => {
    const properties = createLayerProperties({ state });
    model = createDocumentLayers({
      layers: { state, ready: () => true, wantThumbnails: () => () => undefined, thumbnail: () => undefined, maskView },
      send(action: LayerAction) {
        drawing.changeLayer(action as Parameters<typeof drawing.changeLayer>[0]);
        setState(drawing.state());
      },
      view: vi.fn(),
      previewAdjustment: vi.fn(),
      previewEffects: vi.fn(),
      brushColor: () => [0, 0, 0],
      thumbnails: () => false,
      chosen: { ids: () => [], choose: vi.fn() },
      shapes: { chosen: () => chosen().map((id) => ({ id })), select, order },
      layerProperties: {
        bind: ((address: { layerId: string; field: keyof ReturnType<typeof properties.layer> }) =>
          properties.layer(address.layerId)[address.field]) as Parameters<typeof createDocumentLayers>[0]['layerProperties']['bind']
      }
    });
    return <LayersStripPart model={model} wide={wide} interactive />;
  }, document.body);
  flush();
  return {
    model: () => model, select, order, setChosen,
    button: (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!,
    row: (id: string) => document.querySelector<HTMLButtonElement>(`[data-shape-row="${id}"]`)!,
    rows: () => [...document.querySelectorAll('[data-shape-row]')].map((row) => row.textContent)
  };
}
