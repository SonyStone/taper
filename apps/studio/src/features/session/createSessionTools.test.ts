// @vitest-environment jsdom
import { createDocument } from '@taperpaint/core/document';
import { ok } from 'neverthrow';
import { createMemo, createRoot, createSignal, flush, untrack } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { paintTools, toggleTools } from '../../shared/paintTools';
import { createBrushTools } from '../brush';
import { createBrushLibrary } from '../brush-library';
import { createSessionTools } from './createSessionTools';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  localStorage.clear();
});

function setup() {
  const [selected, setSelected] = createSignal(false);
  const [framed, setFramed] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [transformActive, setTransformActive] = createSignal(false);
  const [selectionTool, setSelectionTool] = createSignal<'lasso' | 'polygon' | 'rectangle' | 'ellipse' | 'wand'>(
    'lasso'
  );
  const cancelSelection = vi.fn();
  const startTransform = vi.fn(async () => {
    setTransformActive(true);
    return undefined;
  });
  const endTransform = vi.fn(async () => {
    setTransformActive(false);
    return undefined;
  });
  const openWindow = vi.fn();
  const edit = vi.fn();
  const onError = vi.fn();
  const documentState = createDocument().state();

  const { library, tools, sessionTools } = createRoot((stop) => {
    dispose = stop;
    const library = createBrushLibrary({ onError });
    const tools = createBrushTools({ library });
    const sessionTools = createSessionTools({
      engine: {
        ready: () => true,
        refining: createMemo(() => undefined),
        send: async () => ok(undefined),
        canEdit: () => true,
        isDrawing: () => false,
        isCommandBusy: () => false,
        putResources: async () => ok(undefined),
        runBrushCommand: async () => ok(undefined),
        pickColor: async () => ok({ color: '#112233' }),
        layersAt: async () => ok([]),
        runEdit: async () => ok(undefined),
        state: () => documentState
      },
      camera: {
        camera: () => ({ x: 0, y: 0, zoom: 2, angle: 0, mirrored: false }),
        current: () => ({ x: 0, y: 0, zoom: 2, angle: 0, mirrored: false })
      },
      size: () => ({ width: 800, height: 600 }),
      cursor: () => undefined,
      areaAt: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      framed,
      selection: {
        busy,
        isBusy: () => untrack(busy),
        selected,
        tool: selectionTool,
        setTool: (next) => {
          setSelectionTool(next);
        },
        cancel: cancelSelection
      },
      transform: {
        active: transformActive,
        carried: () => false,
        carry: () => undefined,
        box: () => ({ offset: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, angle: 0 }),
        start: startTransform,
        end: endTransform
      },
      localUndo: {
        settings: () => ({ mode: 'brush' as const, area: 'new' as const, size: 80, hardness: 0.5 })
      },
      windows: { open: openWindow },
      library,
      tools,
      strength: { read: () => tools.brush().opacity, write: (opacity) => tools.updateBrush({ opacity }) },
      canStartEdit: () => true,
      edit,
      runEdit: async () => ({ status: 'committed' }),
      changeShapes: async () => ({ status: 'committed' }),
      selectLayer: vi.fn(),
      onError
    });
    return { library, tools, sessionTools };
  });

  flush();
  return {
    library,
    tools,
    sessionTools,
    setSelected,
    setFramed,
    edit,
    setBusy,
    setTransformActive,
    cancelSelection,
    startTransform,
    endTransform,
    openWindow
  };
}

describe('createSessionTools', () => {
  it.each(paintTools)('selects %s with an active selection and keeps the correct brush slot', (tool) => {
    const { tools, sessionTools, setSelected } = setup();
    setSelected(true);
    sessionTools.chooseTool('eraser');
    flush();
    sessionTools.chooseTool(tool);
    flush();

    expect(tools.tool()).toBe(tool);
    expect(tools.slot()).toBe(tool === 'brush' ? 'brush' : 'eraser');
  });

  it.each(toggleTools)('returns from %s to the previous brush on the second toggle', (tool) => {
    const { tools, sessionTools, setSelected } = setup();
    setSelected(true);
    flush();
    sessionTools.toggleTool(tool);
    flush();
    expect(tools.tool()).toBe(tool);
    sessionTools.toggleTool(tool);
    flush();
    expect(tools.tool()).toBe('brush');
  });

  it('switches to the tool chosen last during a selection edit once the edit settles', () => {
    const { tools, sessionTools, setBusy } = setup();
    sessionTools.chooseTool('lasso');
    flush();
    setBusy(true);
    flush();
    sessionTools.chooseTool('eraser');
    sessionTools.chooseTool('brush');
    flush();
    expect(tools.tool()).toBe('lasso');

    setBusy(false);
    flush();
    expect(tools.tool()).toBe('brush');
  });

  it('paints again with the brush chosen after passing the Eraser preset, but keeps presets for a chosen eraser', async () => {
    const { tools, sessionTools } = setup();
    await sessionTools.usePreset('builtin:eraser');
    flush();
    expect(tools.tool()).toBe('eraser');
    await sessionTools.usePreset('builtin:hard-ink');
    flush();
    expect(tools.tool()).toBe('brush');
    expect(tools.preset()).toBe('builtin:hard-ink');

    sessionTools.chooseTool('eraser');
    flush();
    await sessionTools.usePreset('builtin:soft-round');
    flush();
    expect(tools.tool()).toBe('eraser');
    expect(tools.preset()).toBe('builtin:soft-round');
  });

  it('turns to the brush to paint with the clear color, and back to its color', () => {
    const { tools, sessionTools } = setup();
    sessionTools.chooseTool('eraser');
    flush();
    sessionTools.setClear();
    flush();
    expect([tools.tool(), tools.paintsClear()]).toEqual(['brush', true]);
    sessionTools.setClear();
    flush();
    expect([tools.tool(), tools.paintsClear()]).toEqual(['brush', false]);
  });

  it('fills with or without a selection, and draws a gradient only in a selection or a frame', () => {
    const { tools, sessionTools, setSelected, setFramed, edit } = setup();

    sessionTools.toggleTool('fill');
    flush();
    expect(tools.tool()).toBe('fill');
    expect(sessionTools.selectionTool()).toBe('fill');

    sessionTools.toggleTool('gradient');
    flush();
    expect(tools.tool()).toBe('gradient');
    expect(sessionTools.selectionTool()).toBe('gradient');

    const drag = () => {
      const { run, end } = sessionTools.gradient.canvasAction;
      run({ x: 0, y: 0 });
      sessionTools.gradient.canvasAction.move({ x: 50, y: 0 });
      flush();
      const shown = sessionTools.gradient.preview() !== undefined;
      end(false);
      flush();
      return shown;
    };
    expect([drag(), edit.mock.calls.length]).toEqual([false, 0]);
    setSelected(true);
    flush();
    expect([drag(), edit.mock.calls.length]).toEqual([true, 1]);
    setSelected(false);
    setFramed(true);
    flush();
    // The tool outlives the selection.
    expect(tools.tool()).toBe('gradient');
    expect([drag(), edit.mock.calls.length]).toEqual([true, 2]);

    sessionTools.toggleTool('gradient');
    flush();
    expect(tools.tool()).toBe('brush');
  });

  it('ends an active transform when switching tools and cancels armed pickers', () => {
    const { tools, sessionTools, setTransformActive, endTransform, cancelSelection } = setup();

    setTransformActive(true);
    sessionTools.colorPicker.arm();
    flush();

    sessionTools.chooseTool('eraser');
    flush();

    expect(endTransform).toHaveBeenCalledTimes(1);
    expect(cancelSelection).toHaveBeenCalledTimes(1);
    expect(sessionTools.colorPicker.armed()).toBe(false);
    expect(tools.tool()).toBe('eraser');
  });

  it('switches from eraser to brush on setColor, keeps fill/gradient on loadColor, and opens local-undo window', () => {
    const { tools, sessionTools, setSelected, openWindow } = setup();

    sessionTools.chooseTool('eraser');
    flush();
    sessionTools.setColor('#ff0000');
    flush();
    expect(tools.tool()).toBe('brush');
    expect(tools.brush().color).toBe('#ff0000');

    setSelected(true);
    flush();
    sessionTools.chooseTool('gradient');
    flush();
    sessionTools.loadColor('#00ff00');
    flush();
    expect(tools.tool()).toBe('gradient');
    expect(tools.brush().color).toBe('#00ff00');

    sessionTools.chooseLocalUndo();
    flush();
    expect(tools.tool()).toBe('local-undo');
    expect(openWindow).toHaveBeenCalledWith('local-undo');
    expect(sessionTools.masksWithBrush()).toBe(true);
  });
});
