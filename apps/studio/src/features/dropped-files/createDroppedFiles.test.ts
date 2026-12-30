// @vitest-environment jsdom
import { createRoot, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createDroppedFiles } from './createDroppedFiles';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

it('takes pasted files and leaves text, text fields and unusable files alone', async () => {
  let canTake = true;
  const { taken } = setup(() => canTake);
  const image = file('Reference photo.png', 'image/png');

  expect(paste(window, []).defaultPrevented).toBe(false);
  expect(paste(window, [file('Contract.docx')]).defaultPrevented).toBe(false);
  const input = document.body.appendChild(document.createElement('input'));
  paste(input, [image]);
  expect(taken).toEqual([]);

  expect(paste(window, [image]).defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(taken).toEqual([['pictures', 'Reference photo.png']]));

  canTake = false;
  expect(paste(window, [image]).defaultPrevented).toBe(false);
  expect(taken).toHaveLength(1);
});

it('brings every dropped file to what takes its kind, drawings after what goes into the open one', async () => {
  const { taken, target } = setup(() => true);
  drop(target, { files: [
    file('Poster.psd', 'image/vnd.adobe.photoshop'), file('Large.PSB'), file('Sketch.paint'), file('Old.json', 'application/json'),
    file('Contract.docx'), file('a.png', 'image/png'), file('b.svg'), file('c.jpg', 'image/jpeg'),
    file('Notes.txt', 'text/plain'), file('README.md'), file('Ink.abr'), file('Mine.paintbrush'), file('Own.ttf', 'font/ttf')
  ] });
  await vi.waitFor(() => expect(taken).toEqual([
    ['brushes', 'Ink.abr', 'Mine.paintbrush'],
    ['fonts', 'Own.ttf'],
    ['pictures', 'a.png', 'b.svg', 'c.jpg'],
    ['texts', 'Notes.txt', 'README.md'],
    ['drawings', 'Poster.psd', 'Large.PSB', 'Sketch.paint', 'Old.json'],
    ['unknown', 'Contract.docx']
  ]));
});

it('takes dragged text as a file, but not the address of a dragged link', async () => {
  const { taken, target } = setup(() => true);
  drop(target, { data: { 'text/uri-list': 'https://taper.art', 'text/plain': 'https://taper.art' } });
  drop(target, { data: { 'text/plain': 'Words' } });
  await vi.waitFor(() => expect(taken).toEqual([['texts', 'Text.txt']]));
});

function setup(canTake: () => boolean) {
  const taken: string[][] = [];
  const take = (kind: string) => (files: File[]) => void taken.push([kind, ...files.map(({ name }) => name)]);
  const target = document.body.appendChild(document.createElement('main'));
  createRoot((stop) => {
    dispose = stop;
    createDroppedFiles({
      canTake,
      take: { brushes: take('brushes'), fonts: take('fonts'), pictures: take('pictures'), texts: take('texts'), drawings: take('drawings') },
      onUnknown: take('unknown')
    }).ref(target);
  });
  flush();
  return { taken, target };
}

function file(name: string, type = '') {
  return new File(['content'], name, { type });
}

/** Dispatches a paste of `files` at `target`; jsdom has no DataTransfer, so the clipboard data is a stand-in. */
function paste(target: EventTarget, files: File[]) {
  return dispatch(target, 'paste', { clipboardData: { files } });
}

/** Drops `files`, or else `data` by its types, on `target`, with a stand-in for what is dragged as well. */
function drop(target: EventTarget, { files = [], data = {} }: { files?: File[]; data?: Record<string, string> }) {
  const dataTransfer = { files, types: files.length ? ['Files'] : Object.keys(data), getData: (type: string) => data[type] ?? '' };
  dispatch(target, 'dragenter', { dataTransfer });
  dispatch(target, 'drop', { dataTransfer });
}

function dispatch(target: EventTarget, type: string, data: object) {
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), data);
  target.dispatchEvent(event);
  return event;
}
