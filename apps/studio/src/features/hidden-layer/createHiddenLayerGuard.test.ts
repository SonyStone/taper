// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js';
import { expect, it } from 'vitest';
import { createHiddenLayerGuard, paintTarget } from './createHiddenLayerGuard';

it('refuses pen strokes on a hidden layer with a notice that ends when the layer shows or it is dismissed', () => {
  const [layer, setLayer] = createSignal({ id: 'a', name: 'Sketch', visible: true });
  const [tool, setTool] = createSignal('brush');
  const { guard, dispose } = createRoot((dispose) => ({
    guard: createHiddenLayerGuard({ paints: () => tool() === 'brush', layer }),
    dispose
  }));
  const pen = { altKey: false, pointerType: 'pen' };
  expect(guard.canvasAction.enabled(pen)).toBe(false);

  setLayer({ id: 'a', name: 'Sketch', visible: false });
  flush();
  // Touch navigates, Alt picks colors and other tools are not brushes.
  expect(guard.canvasAction.enabled({ altKey: false, pointerType: 'touch' })).toBe(false);
  expect(guard.canvasAction.enabled({ altKey: true, pointerType: 'mouse' })).toBe(false);
  expect(guard.canvasAction.enabled(pen)).toBe(true);
  expect(guard.notice()).toBeUndefined();
  guard.canvasAction.run();
  flush();
  expect(guard.notice()).toEqual({ id: 'a', name: 'Sketch', contact: 1 });
  // Each contact is told anew.
  guard.canvasAction.run();
  flush();
  expect(guard.notice()).toMatchObject({ contact: 2 });

  // Showing the layer ends the notice at once.
  setLayer({ id: 'a', name: 'Sketch', visible: true });
  flush();
  expect(guard.notice()).toBeUndefined();

  // Hidden again, it is not told of until it is painted on.
  setLayer({ id: 'a', name: 'Sketch', visible: false });
  flush();
  expect(guard.notice()).toBeUndefined();
  guard.canvasAction.run();
  flush();
  expect(guard.notice()).toBeDefined();
  guard.dismiss();
  flush();
  expect(guard.notice()).toBeUndefined();

  setTool('lasso');
  flush();
  expect(guard.canvasAction.enabled(pen)).toBe(false);
  dispose();
});

it('refuses strokes on a folder and on a layer in a hidden folder, naming the folder that hides it', () => {
  const folder = { id: 'f', name: 'Sketches', visible: true, kind: 'group' as const };
  const layer = { id: 'a', name: 'Lines', visible: true, kind: 'raster' as const, parentId: 'f' };
  const [state, setState] = createSignal({ nodes: [layer, folder], activeId: 'a' });
  const { guard, dispose } = createRoot((dispose) => ({
    guard: createHiddenLayerGuard({ paints: () => true, layer: () => paintTarget(state()) }),
    dispose
  }));
  const pen = { altKey: false, pointerType: 'pen' };
  expect(guard.canvasAction.enabled(pen)).toBe(false);

  setState({ nodes: [layer, { ...folder, visible: false }], activeId: 'a' });
  flush();
  expect(guard.canvasAction.enabled(pen)).toBe(true);
  guard.canvasAction.run();
  flush();
  expect(guard.notice()).toEqual({ contact: 1, id: 'a', name: 'Lines', hiddenFolder: { id: 'f', name: 'Sketches' } });

  setState({ nodes: [layer, folder], activeId: 'f' });
  flush();
  expect(guard.notice()).toBeUndefined();
  guard.canvasAction.run();
  flush();
  expect(guard.notice()).toEqual({ contact: expect.any(Number), id: 'f', name: 'Sketches', folder: true });
  dispose();
});

it('refuses strokes on a layer of shapes but on its mask, and lets the shape tool work there and beside', () => {
  const shapes = { id: 's', name: 'Shapes', visible: true, kind: 'raster' as const, shapes: [] };
  const hidden = { id: 'h', name: 'Sketch', visible: false, kind: 'raster' as const };
  const folder = { id: 'f', name: 'Folder', visible: true, kind: 'group' as const };
  const nodes = [shapes, hidden, folder];
  const tool = { shapes: true };
  expect(paintTarget({ nodes, activeId: 's' })).toMatchObject({ shapes: true });
  expect(paintTarget({ nodes, activeId: 's', activeTarget: { type: 'mask' } })).not.toHaveProperty('shapes');
  // Hidden comes first: turning a layer nobody sees into pixels would not help.
  expect(paintTarget({ nodes: [{ ...shapes, visible: false }], activeId: 's' })).toEqual({ id: 's', name: 'Shapes', visible: false });

  // A layer of strokes takes what paints strokes, and shapes; fills need pixels.
  const kept = { nodes: [{ ...shapes, strokes: true as const }], activeId: 's' };
  expect(paintTarget(kept, { shapes: false, strokes: true })).toEqual({ id: 's', name: 'Shapes', visible: true });
  expect(paintTarget(kept)).toEqual({ id: 's', name: 'Shapes', visible: true, strokes: true });
  expect(paintTarget(kept, tool)).not.toHaveProperty('strokes');

  // Beside any other node the shapes get a layer of their own, which shows.
  for (const activeId of ['s', 'h', 'f']) {
    expect(paintTarget({ nodes, activeId }, tool)).toMatchObject({ id: activeId, visible: true });
    expect(paintTarget({ nodes, activeId }, tool)).not.toMatchObject({ shapes: true });
  }
  expect(paintTarget({ nodes: [{ ...shapes, visible: false }], activeId: 's' }, tool)).toMatchObject({ visible: false });
});
