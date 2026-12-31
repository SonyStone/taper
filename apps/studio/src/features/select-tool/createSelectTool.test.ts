// @vitest-environment jsdom
import type { Point } from '@taperpaint/core/camera';
import { ok } from 'neverthrow';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createChosenLayers } from '../layers';
import { createSelectTool } from './createSelectTool';

let dispose: (() => void) | undefined;
afterEach(() => dispose?.());

const still = { pressure: 1, altKey: false, shiftKey: false, samples: [] };
const corners = [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }, { x: 0, y: 9 }];
const pixels = (id: string, more: object = {}) => ({ id, kind: 'raster' as const, visible: true, tileCount: 3, ...more });
const vector = (id: string, count = 1) => pixels(id, { shapes: Array.from({ length: count }, () => ({})) });

type Found = {
  painted?: string[] | ((point: Point) => string[]); under?: string; holds?: boolean; own?: { layerId: string; ids: string[] };
  /** What a box picks: the shapes of `picked`, the layers of pixels `inBox`, and the shapes `within` it by layer. */
  picked?: string; inBox?: string[]; within?: { layerId: string; ids: string[]; all: boolean }[];
};

/**
 * The tool over `nodes`, bottom to top, with `painted` at a place, topmost first, and shapes that `under` names the layer
 * of; `own` are the selected ones.
 */
function mount(nodes: ReturnType<typeof pixels>[], { painted = [], under, holds = false, own, picked, inBox = [], within = [] }: Found = {}) {
  const [active, setActive] = createSignal(nodes[0]!.id);
  const [revision, setRevision] = createSignal(0);
  let answer!: () => void;
  const asked = new Promise<void>((resolve) => { answer = resolve; });
  const carried = { move: vi.fn<(by: Point) => void>(), end: vi.fn(async (cancelled: boolean) => !cancelled) };
  const shapes = {
    canvasAction: {
      enabled: () => true, run: vi.fn(), move: vi.fn(),
      end: vi.fn((_: boolean) => (inBox.length || within.length || picked ? { box: corners, layerId: picked } : undefined))
    },
    under: () => (under ? { layerId: under, shape: { id: 'shape' } as never } : undefined),
    holds: () => holds,
    chosen: () => (own?.ids ?? []).map((id) => ({ id, geometry: { kind: 'rect', width: 10, height: 10 }, matrix: [1, 0, 0, 1, 100, 5] }) as never),
    layerOfChosen: () => own?.layerId,
    several: () => false,
    select: vi.fn(async (_: unknown) => undefined),
    within: () => within,
    deselect: vi.fn(() => undefined)
  };
  const carry = vi.fn(() => carried);
  const layersAt = vi.fn(async (point: Point) => (await asked, ok(typeof painted === 'function' ? painted(point) : painted)));
  const selectLayer = vi.fn(async (id: string) => { setActive(id); flush(); });
  const boundsOf = vi.fn(async (_: readonly string[]) => ({ left: 0, top: 0, right: 40, bottom: 20 }));
  const { tool, layers } = createRoot((stop) => {
    dispose = stop;
    const layers = createChosenLayers({ nodes: () => nodes });
    return { layers, tool: createSelectTool({
      chosen: () => true, shapes, layers, layersIn: async () => inBox, nodes: () => nodes, activeLayer: active, revision, layersAt, selectLayer,
      selected: () => false,
      boundsOf,
      transform: { carry, active: () => false, carried: () => false },
      toScreen: (point) => point, scale: () => 2, canEdit: () => true, onError: () => {}
    }) };
  });
  flush();
  const settled = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  };
  /** Presses at a point, drags to `to` if there is one, and lets go. */
  const press = async (from: Point, to?: Point, shiftKey = false) => {
    const contact = { ...still, shiftKey };
    tool.canvasAction.run(from, contact);
    if (to) {
      tool.canvasAction.move(to, contact);
    }

    answer();
    await settled();
    tool.canvasAction.end();
    await settled();
    await settled();
  };
  return { tool, layers, boundsOf, press, shapes, carry, carried, layersAt, selectLayer, active, changed: () => { setRevision((count) => count + 1); flush(); }, answered: () => (answer(), settled()), settled };
}

it('selects the layer that is on top with a press, and leaves the drawing as it is', async () => {
  const { tool, carry, selectLayer, answered } = mount([pixels('low'), pixels('high')], { painted: ['high', 'low'] });
  tool.canvasAction.run({ x: 10, y: 10 }, still);
  tool.canvasAction.move({ x: 11, y: 10 }, still);
  tool.canvasAction.end();
  await answered();
  expect(selectLayer).toHaveBeenCalledWith('high');
  expect(carry).not.toHaveBeenCalled();
  expect(tool.outline()).toEqual({ left: 0, top: 0, right: 40, bottom: 20 });
});

it('moves it with a drag by whole pixels, from where the hand was before the layer was found', async () => {
  const { tool, carried, answered, changed, settled } = mount([pixels('one')], { painted: ['one'] });
  tool.canvasAction.run({ x: 10, y: 10 }, still);
  tool.canvasAction.move({ x: 20.4, y: 10 }, still);
  expect(carried.move).not.toHaveBeenCalled();
  await answered();
  expect(carried.move).toHaveBeenLastCalledWith({ x: 10, y: 0 });
  tool.canvasAction.move({ x: 30.6, y: 5 }, still);
  flush();
  expect(carried.move).toHaveBeenLastCalledWith({ x: 21, y: -5 });
  expect(tool.outline()).toEqual({ left: 21, top: -5, right: 61, bottom: 15 });
  tool.canvasAction.end();
  expect(carried.end).toHaveBeenCalledWith(false);
  changed();
  await settled();
  expect(tool.outline()).toEqual({ left: 0, top: 0, right: 40, bottom: 20 });
});

it('ends a drag that was over before the layer was found, and forgets one that was cancelled', async () => {
  const quick = mount([pixels('one')], { painted: ['one'] });
  quick.tool.canvasAction.run({ x: 0, y: 0 }, still);
  quick.tool.canvasAction.move({ x: 50, y: 0 }, still);
  quick.tool.canvasAction.end();
  await quick.answered();
  expect(quick.carried.move).toHaveBeenLastCalledWith({ x: 50, y: 0 });
  expect(quick.carried.end).toHaveBeenCalledWith(false);
  dispose!();

  const cancelled = mount([pixels('one')], { painted: ['one'] });
  cancelled.tool.canvasAction.run({ x: 0, y: 0 }, still);
  cancelled.tool.canvasAction.move({ x: 50, y: 0 }, still);
  cancelled.tool.canvasAction.end(true);
  await cancelled.answered();
  expect(cancelled.carry).not.toHaveBeenCalled();
});

it('takes a layer whose empty pixels are locked, as a transform does', async () => {
  const { tool, active, answered } = mount([pixels('low'), pixels('locked', { alphaLock: true })], { painted: ['locked', 'low'] });
  tool.canvasAction.run({ x: 10, y: 10 }, still);
  tool.canvasAction.end();
  await answered();
  expect(active()).toBe('locked');
});

it.each([
  ['on shapes under nothing else', [pixels('below'), vector('shapes')], { under: 'shapes' }],
  ['on a selected shape under a picture', [vector('shapes'), pixels('above')], { under: 'shapes', holds: true }],
  ['beside shapes in a drawing without pixels', [vector('shapes'), pixels('empty', { tileCount: 0 }), pixels('hidden', { visible: false })], {}]
])('takes hold of shapes at once %s', (_, nodes, over) => {
  const { tool, shapes, layersAt } = mount(nodes, over);
  tool.canvasAction.run({ x: 10, y: 10 }, still);
  expect(shapes.canvasAction.run).toHaveBeenCalledWith({ x: 10, y: 10 }, still);
  tool.canvasAction.move({ x: 30, y: 10 }, still);
  expect(shapes.canvasAction.move).toHaveBeenCalledWith({ x: 30, y: 10 }, still);
  tool.canvasAction.end();
  expect(shapes.canvasAction.end).toHaveBeenCalledWith(false);
  expect(layersAt).not.toHaveBeenCalled();
});

it('looks whether pixels cover a shape, and leaves it and the empty canvas to the shapes otherwise', async () => {
  const covered = mount([vector('shapes'), pixels('above')], { under: 'shapes', painted: ['above', 'shapes'] });
  covered.tool.canvasAction.run({ x: 10, y: 10 }, still);
  covered.tool.canvasAction.end();
  await covered.answered();
  expect(covered.active()).toBe('above');
  expect(covered.shapes.canvasAction.run).not.toHaveBeenCalled();
  dispose!();

  const beside = mount([vector('shapes'), pixels('above')], { painted: [] });
  beside.tool.canvasAction.run({ x: 10, y: 10 }, still);
  beside.tool.canvasAction.move({ x: 90, y: 10 }, still);
  await beside.answered();
  expect(beside.shapes.canvasAction.move).toHaveBeenCalledWith({ x: 90, y: 10 }, still);
  beside.tool.canvasAction.end();
  expect(beside.shapes.canvasAction.end).toHaveBeenCalledWith(false);
});

it('puts layers to the held ones with Shift, moves all by a drag on any, and is left with one by a press', async () => {
  const at = ({ x }: Point) => [['a'], ['b'], ['c'], []][Math.floor(x / 100)]!;
  const { tool, layers, press, carry, carried, active, boundsOf } = mount([pixels('a'), pixels('b'), pixels('c')], { painted: at });
  await press({ x: 10, y: 0 });
  await press({ x: 110, y: 0 }, undefined, true);
  expect(layers.ids()).toEqual(['a', 'b']);
  expect(tool.held()).toEqual(['a', 'b']);
  expect(boundsOf).toHaveBeenLastCalledWith(['a', 'b']);

  await press({ x: 10, y: 0 }, { x: 30, y: 7 });
  expect(carry).toHaveBeenLastCalledWith({ layers: ['a', 'b'] });
  expect(carried.move).toHaveBeenLastCalledWith({ x: 20, y: 7 });
  expect(layers.ids()).toEqual(['a', 'b']);

  // One that is not held goes alone, and one more goes along where Shift is down.
  await press({ x: 210, y: 0 }, { x: 230, y: 0 }, true);
  expect(carry).toHaveBeenLastCalledWith({ layers: ['a', 'b', 'c'] });
  await press({ x: 110, y: 0 }, undefined, true);
  expect(layers.ids()).toEqual(['a', 'c']);
  await press({ x: 110, y: 0 }, { x: 150, y: 0 });
  expect(carry).toHaveBeenLastCalledWith({ layers: ['b'] });
  expect([layers.ids(), active(), tool.held()]).toEqual([[], 'b', ['b']]);

  layers.choose(['a', 'c']);
  flush();
  await press({ x: 210, y: 0 });
  expect([layers.ids(), active(), tool.held()]).toEqual([[], 'c', ['c']]);
  await press({ x: 210, y: 0 }, undefined, true);
  expect(tool.held()).toEqual([]);
});

it('moves what is held by a drag on it, whatever lies over it, and puts what shows on top to it', async () => {
  const { layers, press, carry, active } = mount([pixels('low'), pixels('other'), pixels('over')], { painted: ['over', 'low'] });
  layers.choose(['low', 'other']);
  flush();
  await press({ x: 0, y: 0 }, { x: 30, y: 0 });
  expect(carry).toHaveBeenLastCalledWith({ layers: ['low', 'other'] });
  await press({ x: 0, y: 0 }, undefined, true);
  expect(layers.ids()).toEqual(['low', 'other', 'over']);
  await press({ x: 0, y: 0 }, undefined, true);
  await press({ x: 0, y: 0 });
  expect([layers.ids(), active()]).toEqual([[], 'over']);
});

it('takes a layer for the chosen folder that it is in, and leaves frames where they are', async () => {
  const nodes = [
    pixels('in', { parentId: 'folder' }), { ...pixels('folder'), kind: 'group' }, pixels('framed', { parentId: 'board' }), { ...pixels('board'), kind: 'group', frame: {} }
  ] as ReturnType<typeof pixels>[];
  const { layers, press, carry, tool } = mount(nodes, { painted: ['in'] });
  layers.choose(['folder', 'board']);
  flush();
  expect(tool.held()).toEqual(['folder']);
  await press({ x: 0, y: 0 }, { x: 30, y: 0 });
  expect(carry).toHaveBeenLastCalledWith({ layers: ['folder'] });
  await press({ x: 0, y: 0 }, undefined, true);
  expect(layers.ids()).toEqual(['board']);
});

it('picks with a box the layers it touches, one alone as a press does, and with the shapes of a layer both', async () => {
  const all = [pixels('a'), vector('shapes'), pixels('b'), vector('others')];
  const one = mount(all, { inBox: ['b'] });
  await one.press({ x: 0, y: 0 }, { x: 90, y: 90 });
  expect([one.layers.ids(), one.active(), one.tool.held()]).toEqual([[], 'b', ['b']]);
  dispose!();

  const several = mount(all, { inBox: ['b', 'a'], within: [{ layerId: 'others', ids: ['x'], all: true }, { layerId: 'shapes', ids: ['y'], all: false }] });
  await several.press({ x: 0, y: 0 }, { x: 90, y: 90 });
  expect([several.layers.ids(), several.active()]).toEqual([['a', 'b', 'others'], 'a']);
  dispose!();

  const mixed = mount([pixels('a'), vector('shapes', 3)], { inBox: ['a'], picked: 'shapes', own: { layerId: 'shapes', ids: ['x', 'y'] }, painted: ({ x }) => (x ? ['a'] : []) });
  await mixed.press({ x: 0, y: 0 }, { x: 90, y: 90 });
  expect(mixed.layers.ids()).toEqual(['a']);
  expect(mixed.tool.together()).toBe(true);
  // Around the layer and the shapes, which reach from 100 to 110.
  expect(mixed.tool.outline()).toEqual({ left: 0, top: 0, right: 110, bottom: 20 });
  await mixed.press({ x: 10, y: 0 }, { x: 30, y: 0 });
  expect(mixed.carry).toHaveBeenLastCalledWith({ layers: ['a'], shapes: { layerId: 'shapes', ids: ['x', 'y'] } });
  dispose!();

  const whole = mount([pixels('a'), vector('shapes', 2)], { own: { layerId: 'shapes', ids: ['x', 'y'] }, under: 'shapes', holds: true });
  whole.layers.choose(['a']);
  flush();
  // A drag on one of the shapes moves the layer too, and all shapes go as their layer.
  await whole.press({ x: 0, y: 0 }, { x: 20, y: 0 });
  expect(whole.carry).toHaveBeenLastCalledWith({ layers: ['a', 'shapes'] });
  await whole.press({ x: 0, y: 0 });
  expect(whole.layers.ids()).toEqual([]);
  expect(whole.shapes.select).toHaveBeenCalledWith({ layerId: 'shapes', shape: { id: 'shape' } });
});

it('keeps the layer that a press selected with the shapes that Shift puts to it', async () => {
  const nodes = [pixels('a'), vector('shapes', 2)];
  const box = mount(nodes, { painted: ({ x }) => (x ? ['a'] : []), picked: 'shapes', own: { layerId: 'shapes', ids: ['x'] } });
  await box.press({ x: 10, y: 0 });
  box.shapes.canvasAction.end.mockClear();
  await box.press({ x: 0, y: 0 }, { x: 90, y: 90 }, true);
  expect(box.layers.ids()).toEqual(['a']);
  await box.press({ x: 10, y: 0 }, { x: 30, y: 0 });
  expect(box.carry).toHaveBeenLastCalledWith({ layers: ['a'], shapes: { layerId: 'shapes', ids: ['x'] } });
});

it('lets go of all with a press beside everything', async () => {
  const { layers, press, tool } = mount([pixels('a'), pixels('b')], { painted: [] });
  layers.choose(['a', 'b']);
  flush();
  await press({ x: 0, y: 0 });
  expect([layers.ids(), tool.held()]).toEqual([[], []]);
});
