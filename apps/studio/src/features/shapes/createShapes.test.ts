// @vitest-environment jsdom
import { defaultBrush } from '@taperpaint/core/brush';
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import { applyMatrix, type ShapeBounds, type VectorShape } from '@taperpaint/core/vectorShapes';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { orderSteps } from './arrangeShapes';
import { createShapes, vectorLayersOf, type StrokeBrush, type VectorLayerView } from './createShapes';
import type { VectorCommand } from './vectorEdit';

let dispose: (() => void) | undefined;
beforeEach(() => localStorage.clear());
afterEach(() => dispose?.());

const pen = { shiftKey: false, altKey: false, pressure: 1 };

/** The tool over a drawing that keeps every change at once, or once `settle` is called with `held`. */
function mount(layers: VectorLayerView[] = [], held = false, frames: ShapeBounds[] = [], strokeBrush?: StrokeBrush) {
  const [drawing, setDrawing] = createSignal<{ layers: readonly VectorLayerView[]; activeId: string }>({
    layers, activeId: layers.at(-1)?.id ?? 'pixels'
  });
  /** The tool in use takes hold of shapes instead of drawing them. */
  const [selects, setSelects] = createSignal(false);
  const waiting: (() => void)[] = [];
  const settled = () => new Promise<void>((resolve) => (held ? void waiting.push(resolve) : resolve()));
  const commands: VectorCommand[] = [];
  const previews: VectorCommand[] = [];
  const shapes = createRoot((stop) => {
    dispose = stop;
    return createShapes({
      active: () => true,
      selects,
      colors: () => ({ foreground: '#112233', background: '#ffffff' }),
      layers: () => drawing().layers,
      activeLayer: () => drawing().activeId,
      strokeBrush: () => strokeBrush,
      selectLayer: (activeId) => { setDrawing((state) => ({ ...state, activeId })); },
      scale: () => 2,
      toScreen: ({ x, y }) => ({ x: x * 2, y: y * 2 }),
      toDocument: ({ x, y }) => ({ x: x / 2, y: y / 2 }),
      view: () => ({ left: -500, top: -500, right: 500, bottom: 500 }),
      frames: () => frames,
      canEdit: () => true,
      async commit(command): Promise<OperationSettlement> {
        commands.push(command);
        await settled();
        setDrawing(applied(command));
        flush();
        return { status: 'committed' };
      },
      async preview(command) {
        previews.push(command);
        await settled();
      }
    });
  });
  flush();

  const drag = async (from: [number, number], ...to: [number, number][]) => {
    shapes.canvasAction.run({ x: from[0], y: from[1] });
    for (const [x, y] of to) {
      shapes.canvasAction.move({ x, y }, pen);
      flush();
    }
    shapes.canvasAction.end(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  };
  return {
    shapes, commands, previews, drag, setSelects, layers: () => drawing().layers,
    async settle() {
      waiting.shift()?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
      flush();
    }
  };

  function applied(command: VectorCommand) {
    return ({ layers, activeId }: { layers: readonly VectorLayerView[]; activeId: string }) => {
      const change = (id: string, next: (shapes: readonly VectorShape[]) => readonly VectorShape[]) => ({
        activeId, layers: layers.map((layer) => (layer.id === id ? { ...layer, shapes: next(layer.shapes) } : layer))
      });
      switch (command.action) {
        case 'add':
          return layers.some(({ id }) => id === activeId)
            ? change(activeId, (shapes) => [...shapes, command.shape])
            : { activeId: 'new', layers: [...layers, { id: 'new', shapes: [command.shape] }] };
        case 'put':
          return change(command.layerId, (shapes) => shapes.map((shape) => command.shapes.find(({ id }) => id === shape.id) ?? shape));
        case 'replace':
          return change(command.layerId, (shapes) => [...shapes.filter(({ id }) => !command.ids.includes(id)), ...command.shapes]);
        case 'order':
          return change(command.layerId, (shapes) => command.ids.map((id) => shapes.find((shape) => shape.id === id)!));
        case 'remove':
          return change(command.layerId, (shapes) => shapes.filter(({ id }) => !command.ids.includes(id)));
        default:
          return { layers, activeId };
      }
    };
  }
}

const square = (id: string, x: number, y: number): VectorShape => ({
  id, geometry: { kind: 'rect', width: 20, height: 20 }, matrix: [1, 0, 0, 1, x, y], fill: '#ff0000'
});
const corner = (shape: VectorShape | undefined) => shape && applyMatrix(shape.matrix, { x: 0, y: 0 });

it('draws a shape with a drag and selects it, showing it while the drag goes on', async () => {
  const { shapes, commands, drag } = mount();
  shapes.canvasAction.run({ x: 10, y: 10 });
  shapes.canvasAction.move({ x: 40, y: 30 }, pen);
  flush();
  expect(shapes.drawing()).toMatchObject({ geometry: { kind: 'rect', width: 30, height: 20 }, fill: '#112233' });
  shapes.canvasAction.end(true);
  flush();
  expect(shapes.drawing()).toBeUndefined();
  expect(commands).toEqual([]);

  await drag([10, 10], [40, 30]);
  expect(commands).toHaveLength(1);
  expect(shapes.drawing()).toBeUndefined();
  expect(shapes.selected()).toMatchObject({ geometry: { width: 30, height: 20 } });
});

it('selects with a tap, also on another layer, moves the selected shape and lets go beside it', async () => {
  const { shapes, commands, drag, layers } = mount([
    { id: 'a', shapes: [square('one', 0, 0)] }, { id: 'b', shapes: [square('two', 100, 0)] }
  ]);
  await drag([10, 10]);
  expect(shapes.selected()?.id).toBe('one');
  await drag([10, 10], [15, 50]);
  expect(commands).toHaveLength(1);
  expect(corner(layers()[0]!.shapes[0])).toEqual({ x: 5, y: 40 });
  expect(shapes.selected()?.id).toBe('one');
  await drag([60, 90]);
  expect(shapes.selected()).toBeUndefined();
  expect(commands).toHaveLength(1);
});

it('takes hold of a shape with one drag only while selecting, and draws over it with a shape chosen', async () => {
  const { shapes, commands, drag, setSelects } = mount([{ id: 'a', shapes: [square('one', 0, 0)] }]);
  await drag([10, 10], [30, 30]);
  expect(commands.map(({ action }) => action)).toEqual(['add']);
  // Choosing a shape lets go of the one just drawn, so that the next drag draws too.
  shapes.update({ kind: 'ellipse' });
  flush();
  await drag([12, 12], [30, 30]);
  setSelects(true);
  flush();
  await drag([2, 2], [6, 2]);
  expect(commands.map(({ action }) => action)).toEqual(['add', 'add', 'put']);
});

it('shows a drag as fast as the engine draws, skipping what was passed by, and keeps the last one', async () => {
  const { shapes, commands, previews, settle, setSelects } = mount([{ id: 'a', shapes: [square('one', 0, 0)] }], true);
  setSelects(true);
  flush();
  shapes.canvasAction.run({ x: 10, y: 10 });
  for (const x of [20, 30, 40, 50]) {
    shapes.canvasAction.move({ x, y: 10 }, pen);
  }
  flush();
  expect(corner(shapes.selected())).toEqual({ x: 40, y: 0 });
  expect(previews).toHaveLength(1);
  await settle();
  expect(previews.map((command) => command.action === 'preview' && corner(command.shapes[0])!.x)).toEqual([10, 40]);

  shapes.canvasAction.end(false);
  flush();
  expect(commands).toHaveLength(1);
  // Taken again before the drawing has the change, the shape goes on from where it was left.
  shapes.canvasAction.run({ x: 50, y: 10 });
  shapes.canvasAction.move({ x: 50, y: 40 }, pen);
  flush();
  expect(corner(shapes.selected())).toEqual({ x: 40, y: 30 });
});

it('drops a cancelled move', async () => {
  const { shapes, commands, previews, setSelects } = mount([{ id: 'a', shapes: [square('one', 0, 0)] }]);
  setSelects(true);
  flush();
  shapes.canvasAction.run({ x: 10, y: 10 });
  shapes.canvasAction.move({ x: 40, y: 10 }, pen);
  shapes.canvasAction.end(true);
  flush();
  expect(corner(shapes.selected())).toEqual({ x: 0, y: 0 });
  await vi.waitFor(() => expect(previews.at(-1)).toEqual({ action: 'cancel' }));
  expect(commands).toEqual([]);
});

it('changes the look of the selected shape and remembers it for the next one', async () => {
  const { shapes, layers, drag } = mount([{ id: 'a', shapes: [square('one', 0, 0)] }]);
  await drag([10, 10]);
  expect(shapes.look()).toMatchObject({ kind: 'rect', fill: '#ff0000', stroke: undefined });
  await shapes.style({ stroke: '#112233', width: 5 });
  await shapes.style({ fill: null });
  expect(layers()[0]!.shapes[0]).toMatchObject({ stroke: { color: '#112233', width: 5 } });
  expect(layers()[0]!.shapes[0]!.fill).toBeUndefined();

  shapes.deselect();
  flush();
  await drag([200, 200], [240, 240]);
  const drawn = layers()[0]!.shapes.at(-1)!;
  expect(drawn.fill).toBeUndefined();
  expect(drawn.stroke).toEqual({ color: '#112233', width: 5 });
});

it('remembers what the pen paints with apart from the shapes, and keeps the selected one for the pen', async () => {
  const { shapes, drag } = mount([{ id: 'a', shapes: [square('one', 0, 0)] }]);
  expect(shapes.nextPaint()).toEqual({ stroke: { color: '#112233', width: 8 } });
  await drag([10, 10]);
  shapes.update({ kind: 'pen' });
  flush();
  expect(shapes.selected()?.id).toBe('one');
  shapes.deselect();
  flush();
  shapes.style({ fill: '#112233' });
  shapes.style({ stroke: null });
  flush();
  expect(shapes.nextPaint()).toEqual({ fill: '#112233' });
  expect(shapes.settings()).toMatchObject({ filled: true, stroked: false, penFilled: true, penStroked: false });
  // A press takes the edge of a shape for its points, and not its fill, where a new path may start.
  expect([shapes.outlined({ x: 0, y: 10 })?.shape, shapes.outlined({ x: 10, y: 10 })]).toEqual([square('one', 0, 0), undefined]);
});

it('puts a copy on top and removes the selected shape', async () => {
  const { shapes, layers, drag } = mount([{ id: 'a', shapes: [square('one', 0, 0)] }]);
  await drag([10, 10]);
  await shapes.duplicate();
  flush();
  expect(layers()[0]!.shapes).toHaveLength(2);
  expect(shapes.selected()?.id).not.toBe('one');
  expect(corner(shapes.selected())).toEqual({ x: 8, y: 8 });
  await shapes.remove();
  flush();
  expect(layers()[0]!.shapes.map(({ id }) => id)).toEqual(['one']);
  expect(shapes.selected()).toBeUndefined();
});

it('selects several with a box, Shift or the switch, and moves, colors, copies and deletes them together', async () => {
  const { shapes, commands, drag, layers, setSelects } = mount([{ id: 'a', shapes: [square('one', 0, 0), square('two', 40, 0), square('far', 200, 0)] }]);
  setSelects(true);
  flush();
  const ids = () => shapes.chosen().map(({ id }) => id);
  // The box reaches into both.
  shapes.canvasAction.run({ x: 45, y: 30 });
  shapes.canvasAction.move({ x: 15, y: 10 }, pen);
  flush();
  expect(shapes.box()).toHaveLength(4);
  shapes.canvasAction.end(false);
  flush();
  expect([ids(), shapes.selected(), shapes.box()]).toEqual([['one', 'two'], undefined, undefined]);
  expect(shapes.framed()?.geometry).toEqual({ kind: 'rect', width: 60, height: 20 });

  await drag([10, 10], [15, 10]);
  expect(layers()[0]!.shapes.map((shape) => corner(shape)!.x)).toEqual([5, 45, 200]);
  await shapes.style({ fill: '#00ff00' });
  expect(layers()[0]!.shapes.map(({ fill }) => fill)).toEqual(['#00ff00', '#00ff00', '#ff0000']);
  expect(commands.map(({ action }) => action)).toEqual(['put', 'put']);

  shapes.setSeveral(true);
  flush();
  await drag([10, 10]);
  expect(ids()).toEqual(['two']);
  await drag([210, 10]);
  expect(ids()).toEqual(['two', 'far']);
  await shapes.duplicate();
  flush();
  expect(layers()[0]!.shapes).toHaveLength(5);
  expect(ids()).toHaveLength(2);
  await shapes.remove();
  flush();
  expect(layers()[0]!.shapes.map(({ id }) => id)).toEqual(['one', 'two', 'far']);
});

it('resizes several by the box around them, their lines staying as wide', async () => {
  const lined = { ...square('two', 40, 0), stroke: { color: '#000000', width: 3 } };
  const { shapes, drag, layers, setSelects } = mount([{ id: 'a', shapes: [square('one', 0, 0), lined] }]);
  setSelects(true);
  flush();
  await drag([-5, 30], [70, -5]);
  expect(shapes.chosen()).toHaveLength(2);
  const handle = shapes.dragHandle({ x: 1, y: 1 }, { x: 60, y: 20 })!;
  handle.move({ x: 120, y: 40 }, false);
  flush();
  expect(shapes.framed()?.geometry).toEqual({ kind: 'rect', width: 120, height: 40 });
  handle.done(false);
  await vi.waitFor(() => expect(layers()[0]!.shapes[1]).toMatchObject({
    geometry: { width: 40, height: 40 }, matrix: [1, 0, 0, 1, 80, 0], stroke: { width: 3 }
  }));
});

it('turns the box around paths to where it fits, in one step, and back upright, and offers that for no other shapes', async () => {
  const slanted: VectorShape = {
    id: 'path', matrix: [1, 0, 0, 1, 100, 100], stroke: { color: '#000000', width: 2 },
    geometry: { kind: 'path', subpaths: [{ closed: true, nodes: [{ x: 0, y: 0 }, { x: 80, y: 60 }, { x: 74, y: 68 }, { x: -6, y: 8 }] }] }
  };
  const { shapes, commands, layers, setSelects } = mount([{ id: 'a', shapes: [square('one', 0, 0), slanted] }]);
  setSelects(true);
  await shapes.choose('a', ['one']);
  flush();
  expect([shapes.canTurnBox(), shapes.hasTurnedBox()]).toEqual([false, false]);
  expect(shapes.turnBox()).toBeUndefined();
  await shapes.choose('a', ['path']);
  flush();
  expect([shapes.canTurnBox(), shapes.hasTurnedBox()]).toEqual([true, false]);
  await shapes.turnBox();
  flush();
  expect([shapes.canTurnBox(), shapes.hasTurnedBox()]).toEqual([true, true]);
  expect(shapes.selected()!.matrix.slice(0, 4).map((value) => Number(value.toFixed(6)))).toEqual([0.8, 0.6, -0.6, 0.8]);

  // Its side goes along the box now, and stretches it without a skew.
  const handle = shapes.dragHandle({ x: 1, y: 0 }, { x: 177, y: 164 })!;
  handle.move({ x: 257, y: 224 }, false);
  handle.done(false);
  await vi.waitFor(() => expect(layers()[0]!.shapes[1]!.geometry).toMatchObject({ subpaths: [{ nodes: [{}, { x: expect.closeTo(200) as number, y: expect.closeTo(0) as number }, {}, {}] }] }));
  await shapes.turnBox();
  flush();
  expect(shapes.hasTurnedBox()).toBe(false);
  expect(commands.map(({ action }) => action)).toEqual(['put', 'put', 'put']);
});

it('makes one shape of several, and says so where nothing would be left', async () => {
  const { shapes, commands, drag, layers, setSelects } = mount([{ id: 'a', shapes: [square('one', 0, 0), square('two', 10, 0), square('far', 200, 0)] }]);
  setSelects(true);
  flush();
  await drag([-5, -5], [35, 25]);
  await shapes.combine('unite');
  flush();
  expect(commands.at(-1)).toMatchObject({ action: 'replace', ids: ['one', 'two'] });
  expect(shapes.selected()).toMatchObject({ geometry: { kind: 'path', subpaths: [{ closed: true, nodes: { length: 4 } }] } });

  await drag([-5, -5], [205, 25]);
  await expect(shapes.combine('intersect')).rejects.toThrow('Nothing would be left');
  expect(layers()[0]!.shapes).toHaveLength(2);
});

it('snaps what is moved, resized and drawn to other shapes and frames, unless told not to', async () => {
  const { shapes, drag, layers, setSelects } = mount([{ id: 'a', shapes: [square('one', 0, 0), square('two', 100, 50)] }], false, [{ left: 0, top: 0, right: 300, bottom: 200 }]);
  setSelects(true);
  flush();
  const [one, two] = [0, 1].map((index) => () => corner(layers()[0]!.shapes[index])) as [() => object, () => object];
  // Its top comes within 3 px, 6 on the screen, of the top of the other one, and its left is far from anything.
  shapes.canvasAction.run({ x: 10, y: 10 });
  shapes.canvasAction.move({ x: 40, y: 58 }, pen);
  flush();
  expect(shapes.guides()).toEqual([
    { from: { x: 30, y: 50 }, to: { x: 120, y: 50 } }, { from: { x: 30, y: 60 }, to: { x: 120, y: 60 } }, { from: { x: 30, y: 70 }, to: { x: 120, y: 70 } }
  ]);
  shapes.canvasAction.end(false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  flush();
  expect([one(), shapes.guides()]).toEqual([{ x: 30, y: 50 }, []]);

  // The right side of the other to that of the frame, by its handle, which only goes sideways.
  await drag([110, 60]);
  const handle = shapes.dragHandle({ x: 1, y: 0 }, { x: 121, y: 60 })!;
  handle.move({ x: 299, y: 90 }, false);
  handle.done(false);
  await vi.waitFor(() => expect(layers()[0]!.shapes[1]).toMatchObject({ geometry: { width: 200, height: 20 } }));

  setSelects(false);
  shapes.update({ kind: 'rect' });
  flush();
  await drag([2, 101], [51, 198]);
  expect(layers()[0]!.shapes[2]).toMatchObject({ geometry: { width: 50, height: 100 }, matrix: [1, 0, 0, 1, 0, 100] });

  setSelects(true);
  shapes.update({ snaps: false });
  flush();
  await drag([110, 60], [111, 64]);
  expect(two()).toEqual({ x: 101, y: 54 });
});

it('puts the selected shape over and under others, and offers only what changes something', async () => {
  const { shapes, commands, drag, layers } = mount([{ id: 'a', shapes: [square('one', 0, 0), square('far', 200, 0), square('two', 10, 0)] }]);
  await drag([5, 10]);
  const offered = () => orderSteps.filter((step) => shapes.canOrder(step));
  expect([shapes.selected()?.id, offered()]).toEqual(['one', ['front', 'forward']]);
  await shapes.order('forward');
  flush();
  expect(layers()[0]!.shapes.map(({ id }) => id)).toEqual(['far', 'two', 'one']);
  expect([shapes.selected()?.id, offered()]).toEqual(['one', ['backward', 'back']]);
  expect(shapes.order('front')).toBeUndefined();
  expect(commands.map(({ action }) => action)).toEqual(['order']);
});

it('selects shapes picked from a list, on another layer too, and several of one', async () => {
  const { shapes } = mount([{ id: 'a', shapes: [square('one', 0, 0), square('two', 40, 0)] }, { id: 'b', shapes: [square('three', 0, 0)] }]);
  const picked = (id: string, adds?: boolean) => {
    shapes.pick(id === 'three' ? 'b' : 'a', id, adds);
    flush();
    return shapes.chosen().map(({ id }) => id);
  };
  expect([picked('one'), picked('two', true), picked('one', true), picked('three', true)]).toEqual([['one'], ['one', 'two'], ['two'], ['three']]);
  shapes.setSeveral(true);
  flush();
  expect([picked('one'), picked('two')]).toEqual([['one'], ['one', 'two']]);
});

it('lines up the selected shapes and keeps them selected', async () => {
  const { shapes, commands, drag, layers, setSelects } = mount([{ id: 'a', shapes: [square('one', 0, 0), square('two', 40, 30)] }]);
  setSelects(true);
  flush();
  await drag([-5, -5], [65, 55]);
  await shapes.align('bottom');
  flush();
  expect(layers()[0]!.shapes.map(corner)).toEqual([{ x: 0, y: 30 }, { x: 40, y: 30 }]);
  expect(shapes.chosen()).toHaveLength(2);
  // In line already, which makes no step to undo.
  expect(shapes.align('bottom')).toBeUndefined();
  expect(commands).toHaveLength(1);
});

it('draws strokes of the brush in use on a layer of them, whatever shapes are painted with', async () => {
  const { color: _color, size, ...settings } = defaultBrush();
  const brush = { name: 'Chalk', settings, images: ['tip'], size };
  const { shapes, layers, drag } = mount([{ id: 'a', shapes: [], strokes: true }], false, [], brush);
  shapes.update({ kind: 'rect', filled: true, width: 3 });
  flush();
  expect(shapes.look()).toMatchObject({ strokes: true, fill: undefined, stroke: '#112233' });
  await drag([100, 100], [150, 140]);
  const drawn = () => layers()[0]!.shapes[0]!;
  expect(drawn()).toMatchObject({ geometry: { kind: 'rect' }, stroke: { color: '#112233', width: 32, brush: { name: 'Chalk', images: ['tip'] } } });
  expect(drawn()).not.toHaveProperty('fill');
  expect(drawn().stroke!.brush).not.toHaveProperty('size');

  // Another brush keeps the chance the stroke was painted with, and leaves how other shapes are painted alone.
  const { seed } = drawn().stroke!.brush!;
  await shapes.style({ brush: { ...brush, name: 'Ink' }, width: 9 });
  flush();
  expect(drawn().stroke).toMatchObject({ width: 9, brush: { name: 'Ink', seed } });
  expect(shapes.settings()).toMatchObject({ filled: true, width: 3 });
});

it('moves a stroke as a picture, without its brush going along it at each step', async () => {
  const stroke: VectorShape = {
    id: 'a', matrix: [1, 0, 0, 1, 0, 0], geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 50, y: 0 }] }] }, stroke: { color: '#112233', width: 8 }
  };
  const { shapes, previews, commands, drag } = mount([{ id: 'strokes', shapes: [stroke], strokes: true }], true);
  shapes.choose('strokes', ['a']);
  flush();
  await drag([25, 0], [30, 40]);
  expect(previews[0]).toMatchObject({ action: 'show-placed', layerId: 'strokes', ids: ['a'], matrix: [1, 0, 0, 1, 5, 40] });
  expect(previews.every(({ action }) => action === 'show-placed')).toBe(true);
  expect(commands[0]).toMatchObject({ action: 'place', ids: ['a'], matrix: [1, 0, 0, 1, 5, 40] });
});

it('has brushes go along several strokes that change once the pen rests, until it goes on', async () => {
  vi.useFakeTimers();
  const stroke = (id: string): VectorShape => ({
    id, matrix: [1, 0, 0, 1, 0, 0], geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 50, y: 0 }] }] }, stroke: { color: '#112233', width: 8 }
  });
  const all = ['a', 'b', 'c'].map(stroke);
  const { shapes, previews, commands, settle } = mount([{ id: 'strokes', shapes: all, strokes: true }], true);
  shapes.choose('strokes', ['a', 'b', 'c']);
  flush();
  const wider = (width: number) => all.slice(0, 2).map((shape) => ({ ...shape, stroke: { ...shape.stroke!, width } }));
  const said = () => previews.splice(0).map((command) => (command.action === 'paint-line' ? command.id : command.action));
  const next = async (ms = 0) => { void settle(); await vi.advanceTimersByTimeAsync(ms); };
  shapes.showChanged(wider(9));
  await next(100);
  shapes.showChanged(wider(10));
  await next(100);
  expect(said()).toEqual(['preview', 'preview']);
  await next(100);
  expect(said()).toEqual(['a']);
  shapes.showChanged(wider(11));
  await next();
  expect(said()).toEqual(['preview']);
  await next(200);
  await next();
  await next();
  await next(500);
  expect(said()).toEqual(['a', 'b']);

  // What is kept leaves nothing to paint, and names only what changed.
  shapes.showChanged(wider(12));
  void shapes.putChanged(wider(12));
  await next();
  await next(500);
  expect(said()).toEqual(['preview']);
  expect(commands).toMatchObject([{ action: 'put', shapes: [{ id: 'a' }, { id: 'b' }] }]);
  vi.useRealTimers();
});

it('finds shapes only on layers that show', () => {
  const nodes = [
    { id: 'a', visible: true, shapes: [] }, { id: 'b', visible: false, shapes: [] }, { id: 'c', visible: true },
    { id: 'd', visible: true, parentId: 'f', shapes: [] }, { id: 'f', visible: false }
  ];
  expect(vectorLayersOf({ nodes }).map(({ id }) => id)).toEqual(['a']);
});

it('makes the edges of a shape soft, and sharp again, but not those of the next one', async () => {
  const { shapes, layers, drag } = mount([{ id: 'vector', shapes: [square('one', 0, 0)] }]);
  await shapes.pick('vector', 'one');
  flush();
  await shapes.style({ soft: 6 });
  await shapes.style({ fill: '#00ff00' });
  expect(layers()[0]!.shapes[0]).toMatchObject({ soft: 6, fill: '#00ff00' });
  expect(shapes.look().soft).toBe(6);
  await shapes.style({ soft: 0 });
  expect(layers()[0]!.shapes[0]).not.toHaveProperty('soft');
  await shapes.style({ soft: 6 });
  shapes.update({ kind: 'rect' });
  flush();
  await drag([100, 100], [140, 140]);
  expect(layers()[0]!.shapes[1]).not.toHaveProperty('soft');
});

it('gives a line dashes and ends, remembers them for the next one, and takes them away', async () => {
  const line: VectorShape = { id: 'line', matrix: [1, 0, 0, 1, 0, 0], geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 50, y: 0 }] }] }, stroke: { color: '#112233', width: 8 } };
  const { shapes, layers, drag } = mount([{ id: 'vector', shapes: [line] }]);
  shapes.update({ kind: 'line' });
  await shapes.pick('vector', 'line');
  flush();
  const dash = { pattern: [3, 3], fits: true as const };
  await shapes.style({ dash, cap: 'butt' });
  expect(layers()[0]!.shapes[0]!.stroke).toEqual({ color: '#112233', width: 8, cap: 'butt', dash });
  expect(shapes.look()).toMatchObject({ dash, cap: 'butt' });
  await shapes.style({ width: 4 });
  expect(layers()[0]!.shapes[0]!.stroke).toMatchObject({ width: 4, dash });

  shapes.deselect();
  flush();
  await drag([0, 100], [60, 100], [120, 100]);
  expect(layers()[0]!.shapes[1]!.stroke).toMatchObject({ dash, cap: 'butt' });
  await shapes.style({ dash: null, cap: null });
  expect(layers()[0]!.shapes[1]!.stroke).toEqual({ color: '#112233', width: 4 });
  expect(shapes.settings()).toMatchObject({ dash: null, cap: null });
});
