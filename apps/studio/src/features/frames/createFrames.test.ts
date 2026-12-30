// @vitest-environment jsdom
import { defaultCamera, type Camera } from '@taperpaint/core/camera';
import { createDocument, type LayerAction } from '@taperpaint/core/document';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createFrames, inRows, workArea } from './createFrames';

let dispose: (() => void) | undefined;

beforeEach(() => {
  vi.spyOn(console, 'warn');
});

afterEach(() => {
  dispose?.();
  history.replaceState(null, '', '/');
  const warn = vi.mocked(console.warn);
  const strictReads = warn.mock.calls.filter(([message]) => String(message).includes('[STRICT_READ_UNTRACKED]'));
  warn.mockRestore();
  expect(strictReads).toEqual([]);
});

it('adds frames covering the view and works in the new one, names, resizes and removes them', async () => {
  const { frames, document } = setup();
  await frames.add();
  // The view is 800 × 600 CSS pixels at 200%, centered on (100, 50).
  const first = frames.activeFrame()!;
  expect(first).toMatchObject({ name: 'Frame 1', left: -100, top: -100, width: 400, height: 300, clips: true });
  expect(frames.activeLayers()).toEqual([document.activeId]);
  await frames.add();
  const second = frames.activeFrame()!;
  expect(second.name).toBe('Frame 2');

  await frames.resize(second.id, { left: 10.4, top: -3.6, width: 0.2, height: 50.2 });
  await frames.clip(second.id, false);
  expect(frames.frames()[1]).toMatchObject({ left: 10, top: -4, width: 1, height: 51, clips: false });
  await frames.rename(first.id, '  Cover  ');
  await frames.remove(second.id);
  expect(frames.frames().map((frame) => frame.name)).toEqual(['Cover']);
  expect(frames.activeFrame()).toBeUndefined();
  expect(await frames.rename(first.id, '   ')).toMatchObject({ status: 'noop' });
  expect(await frames.resize('gone', first)).toMatchObject({ status: 'refused' });
  // Each change can be undone by itself.
  document.undo();
  document.undo();
  expect(document.nodes.filter(({ name }) => name === 'Frame 1')).toHaveLength(1);
});

it('puts a new frame around the lasso selection when there is one', async () => {
  const { frames, setSelection } = setup();
  setSelection([
    { x: 10.5, y: 20 },
    { x: 60, y: 22.2 },
    { x: 30, y: 80.1 }
  ]);
  flush();
  await frames.add();
  expect(frames.activeFrame()).toMatchObject({ left: 10, top: 20, width: 50, height: 61 });
});

it('works in a frame through its layers, and outside of frames on a layer there', async () => {
  const { frames, document, camera, publish } = setup();
  const remove = (id: string) => {
    document.changeLayer({ type: 'delete', id });
    publish();
  };
  const loose = document.activeId;
  await frames.add();
  const frame = frames.activeFrame()!;
  const inner = document.activeId;
  await frames.activate(undefined);
  expect([document.activeId, frames.activeFrame(), frames.activeLayers()]).toEqual([loose, undefined, undefined]);
  await frames.activate(frame.id);
  expect(document.activeId).toBe(inner);
  frames.goTo(frame.id);
  flush();
  expect(camera()).toMatchObject({ x: 100, y: 50, zoom: 1.8, angle: 0 });

  // Without a layer outside, one is added there; a frame without layers is worked in itself.
  remove(loose);
  await frames.activate(undefined);
  expect(document.node(document.activeId)).toMatchObject({ name: 'Layer 2' });
  expect(frames.activeFrame()).toBeUndefined();
  remove(inner);
  await frames.activate(frame.id);
  expect([document.activeId, frames.activeFrame()?.id]).toEqual([frame.id, frame.id]);
});

it('moves a frame by what its corner moves', async () => {
  const { frames, sent } = setup();
  await frames.add();
  const { id } = frames.activeFrame()!;
  await frames.move(id, { left: -90.4, top: -103 });
  expect(sent.at(-1)).toEqual({ type: 'move-frame', id, dx: 10, dy: -3 });
});

it('chooses several frames and changes them together, as long as they are there', async () => {
  const { frames, sent, camera, document, publish } = setup();
  await frames.add({ name: 'A', left: 0, top: 0, width: 100, height: 100, clips: true });
  await frames.add({ name: 'B', left: 300, top: 100, width: 100, height: 100, clips: false });
  const [a, b] = frames.frames().map(({ id }) => id);
  frames.choose([b!, a!, 'gone']);
  flush();
  expect(frames.chosen().map(({ name }) => name)).toEqual(['A', 'B']);
  await frames.moveAll([a!, b!], { x: 10.4, y: -3.6 });
  expect(sent.at(-1)).toEqual({ type: 'move-frame', ids: [a, b], dx: 10, dy: -4 });
  await frames.clipAll([a!, b!], true);
  expect(frames.frames().map(({ clips }) => clips)).toEqual([true, true]);
  frames.goTo(a!, b!);
  flush();
  // Both, 400 by 200 pixels, in a view of 800 by 600.
  expect(camera()).toMatchObject({ x: 200, y: 100, zoom: 1.8 });
  document.changeLayer({ type: 'delete', id: a! });
  publish();
  expect(frames.chosen().map(({ name }) => name)).toEqual(['B']);
  await frames.removeAll([b!]);
  expect([frames.frames(), frames.chosen()]).toEqual([[], []]);
});

it('puts frames in rows, in their order, and shows them all', async () => {
  const { frames, sent, camera } = setup();
  const sizes = [[400, 300], [200, 200], [400, 100], [300, 300]];
  for (const [index, [width, height]] of sizes.entries()) {
    await frames.add({ name: `${index}`, left: 50 - index * 700, top: index * 400, width: width!, height: height!, clips: true });
  }

  const all = frames.frames();
  const places = inRows(all, 20);
  // From the upper left corner of all of them; a row is as high as its highest frame.
  expect(places).toEqual([{ left: -2050, top: 0 }, { left: -1630, top: 0 }, { left: -2050, top: 320 }, { left: -1630, top: 320 }]);
  await frames.arrange(all.map(({ id }) => id), 20);
  flush();
  expect(sent.at(-1)).toEqual({ type: 'move-frame', moves: all.map(({ id, left, top }, index) => ({ id, dx: places[index]!.left - left, dy: places[index]!.top - top })) });
  expect(camera()).toMatchObject({ x: -1690, y: 310 });
  expect(inRows([], 5)).toEqual([]);
});

it('opens a linked frame once the document has it', async () => {
  history.replaceState(null, '', '/#frame=b%2F1');
  const { frames, document, camera, publish } = setup();
  const frame = { left: 1000, top: 0, width: 200, height: 100, clips: true };
  document.replace(
    [
      ...document.nodes,
      { kind: 'group', id: 'b/1', name: 'Linked', visible: true, opacity: 1, blend: 'normal', frame }
    ],
    document.activeId
  );
  publish();
  await Promise.resolve();
  flush();
  expect(frames.activeFrame()?.name).toBe('Linked');
  expect(camera()).toMatchObject({ x: 1100, y: 50 });
  expect(frames.linkTo('b/1')).toBe(`${location.origin}/#frame=b%2F1`);
});

it('bounds a tool by the frame, or by the view where the frame lets the drawing out', () => {
  const view = { left: 0, top: 0, width: 800, height: 600 };
  const rect = { left: 10, top: 10, width: 100, height: 100 };
  const frame = { id: 'a', name: 'A', ...rect, clips: true };
  expect(workArea(undefined, view, { x: 1, y: 1 })).toBe(view);
  expect(workArea(frame, view)).toEqual(rect);
  expect(workArea(frame, view, { x: 1, y: 1 })).toEqual(rect);
  expect(workArea({ ...frame, clips: false }, view, { x: 1, y: 1 })).toBe(view);
  expect(workArea({ ...frame, clips: false }, view, { x: 109, y: 10 })).toEqual(rect);
});

/** Frames over a document of its own, whose state is published after each change. */
function setup() {
  return createRoot((stop) => {
    dispose = stop;
    const document = createDocument();
    const sent: LayerAction[] = [];
    const [camera, setCamera] = createSignal<Camera>({ ...defaultCamera(), x: 100, y: 50, zoom: 2, angle: 0.3 });
    const [state, setState] = createSignal(document.state());
    const [selection, setSelection] = createSignal<readonly { x: number; y: number }[]>([]);
    const [size] = createSignal({ width: 800, height: 600 });
    const [canUpdate] = createSignal(true);
    const publish = () => {
      setState(document.state());
      flush();
    };
    const frames = createFrames({
      state,
      canUpdate,
      change: async (action) => {
        sent.push(action);
        if (action.type !== 'move-frame') {
          document.changeLayer(action);
        }

        publish();
        return { status: 'committed' };
      },
      navigate: setCamera,
      camera,
      size,
      selection
    });
    flush();
    return { frames, sent, document, camera, publish, setSelection };
  });
}
