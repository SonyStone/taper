// @vitest-environment jsdom
import type { CanvasMark } from '@taperpaint/core/canvasMarks';
import { createRoot, createSignal, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { createCanvasMarks, type DrawMarks, type MarkPart } from './createCanvasMarks';

const dot = (x: number): CanvasMark => ({ kind: 'points', points: [x, 0], shape: 'circle', size: 5 });

it('sends the marks of a part once the engine is ready, when they change, and again to the next engine', () => {
  const { sent, setReady } = setup();
  const [marks, setMarks] = createSignal([dot(1)]);
  const stop = mount('shape', marks);
  expect(sent()).toEqual([]);

  setReady(true);
  flush();
  expect(sent()).toEqual([['shape', [dot(1)]]]);
  setMarks([dot(2)]);
  flush();
  expect(sent()).toEqual([['shape', [dot(2)]]]);

  setReady(false);
  flush();
  setMarks([dot(3)]);
  flush();
  expect(sent()).toEqual([]);
  setReady(true);
  flush();
  expect(sent()).toEqual([['shape', [dot(3)]]]);
  stop();
  expect(sent()).toEqual([['shape', []]]);

  function mount(part: MarkPart, marks: () => CanvasMark[]) {
    return createRoot((dispose) => {
      drawing(part, marks);
      flush();
      return dispose;
    });
  }
});

it('takes a part away that went while the engine was not ready, and leaves one that another took over', () => {
  const { sent, setReady } = setup();
  setReady(true);
  flush();
  const first = createRoot((dispose) => {
    drawing('text', () => [dot(1)]);
    return dispose;
  });
  flush();
  const second = createRoot((dispose) => {
    drawing('text', () => [dot(2)]);
    return dispose;
  });
  flush();
  expect(sent()).toEqual([['text', [dot(1)]], ['text', [dot(2)]]]);
  first();
  expect(sent()).toEqual([]);

  setReady(false);
  flush();
  second();
  expect(sent()).toEqual([]);
  setReady(true);
  flush();
  expect(sent()).toEqual([['text', []]]);
});

let drawing: DrawMarks;

function setup() {
  const [ready, setReady] = createSignal(false);
  const send = vi.fn<Parameters<typeof createCanvasMarks>[0]['send']>();
  drawing = createRoot(() => createCanvasMarks({ ready, send }));
  flush();
  return {
    setReady,
    /** Parts and marks since the last look. */
    sent() {
      const calls = send.mock.calls.map(([{ part, marks }]) => [part, marks]);
      send.mockClear();
      return calls;
    }
  };
}
