import { blockEraserSize, isBlockEraser } from '@taperpaint/abr-brush/blockEraser';
import { record } from '@taperpaint/abr-brush/form';
import { screenToWorld, worldToScreen, type Camera, type Point, type ViewSize } from '@taperpaint/core/camera';
import type { DocumentRect } from '@taperpaint/core/layersInView';
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import { supportsPaintSymmetry } from '@taperpaint/core/symmetry';
import { ok } from 'neverthrow';
import { createEffect, flush, latest, untrack, type Accessor } from 'solid-js';
import { isBrushSlot, paintsSelection, placesShapes, type ToggleTool } from '../../shared/paintTools';
import type { PaintError } from '../../shared/errors';
import { createBrushAdjust, createMixerBrush, type createBrushTools, type PaintTool } from '../brush';
import {
  createPresetUploads,
  createRecentPresets,
  presetErases,
  recentBrushes,
  type createBrushLibrary
} from '../brush-library';
import { createCanvasColorPicker } from '../color';
import type { PaintEngine } from '../engine';
import { createFill } from '../fill';
import { framesOf } from '../frames';
import { createGradient } from '../gradient';
import { createHiddenLayerGuard, paintTarget } from '../hidden-layer';
import { createChosenLayers, createLayerPicker } from '../layers';
import type { LocalUndo } from '../local-undo';
import type { BrushFootprint, CursorName } from '../pointers';
import { createQuickShape } from '../quickshape';
import type { Selection } from '../selection';
import { createTrace, openTracer, traceEdit } from '../trace';
import { createLineArt } from '../line-art';
import { createRefineNear, createStrokeBrushes, createStrokesAtHand, toolRefusal } from '../stroke-layers';
import { createSelectTool, layerBoundsEdit, layersInBoxEdit, type LayerBounds } from '../select-tool';
import { shapeModes } from '../shape-modes';
import { createShapes, vectorEdit, vectorLayersOf, type ShapeModeHost, type VectorCommand } from '../shapes';
import { createFonts } from '../fonts';
import { createText, photoshopTexts } from '../text';
import type { Transform } from '../transform';
import type { EditGate } from './createEditGate';
import type { createSessionWindows } from './createSessionWindows';

/**
 * Drawing-tool controllers, brush/preset/color wiring, tool-switching commands, and cursor/tool predicates for one
 * session.
 *
 * Groups the controllers that coordinate around the active tool and brush (`uploads`, `mixer`,
 * `brushAdjust`, `colorPicker`, `layerPicker`, `recentPresets`, `fill`, `gradient`, `shapes`, `text`, `hiddenLayer`, `quickShape`) together with the
 * cross-controller tool commands (`chooseTool`, `toggleTool`, `usePreset`, `loadColor`, `setColor`, `rememberTools`,
 * `chooseLocalUndo`, `toggleTransform`). Must be created within a Solid owner.
 */
export function createSessionTools(options: {
  engine: Pick<
    PaintEngine,
    'ready' | 'refining' | 'send' | 'canEdit' | 'isDrawing' | 'isCommandBusy' | 'putResources' | 'runBrushCommand' | 'pickColor' | 'layersAt' | 'runEdit'
  > & { state: () => ReturnType<PaintEngine['state']> };
  camera: { camera: () => Camera; current: () => Camera };
  size: Accessor<ViewSize>;
  cursor: Accessor<Point | undefined>;
  /** Where a tool may paint, starting at a point if it does: the active frame, or else the view; see `workArea`. */
  areaAt: (point?: Point) => DocumentRect;
  /** Whether a frame is worked in. */
  framed: () => boolean;
  selection: Pick<Selection, 'busy' | 'isBusy' | 'selected' | 'tool' | 'setTool' | 'cancel'>;
  transform: Pick<Transform, 'active' | 'carried' | 'carry' | 'box' | 'start' | 'end'>;
  localUndo: { settings: () => ReturnType<LocalUndo['settings']> };
  windows: Pick<ReturnType<typeof createSessionWindows>, 'open'>;
  library: ReturnType<typeof createBrushLibrary>;
  tools: ReturnType<typeof createBrushTools>;
  /** How much a stroke of the brush in use does; see `createBrushStrength`. */
  strength: Parameters<typeof createBrushAdjust>[0]['strength'];
  /** Shared preview admission, including in-flight Apply and Cancel. */
  canStartEdit: () => boolean;
  edit: EditGate['edit'];
  runEdit: EditGate['runEdit'];
  /** Changes shapes through the session's command, which reports a failure. */
  changeShapes: (command: VectorCommand) => Promise<OperationSettlement>;
  /** Makes a layer picked from the canvas active, and resolves once it is. */
  selectLayer: (id: string) => Promise<unknown>;
  onError: (error: PaintError) => void;
}) {
  const { tools, library, engine, camera, selection, transform, localUndo, windows } = options;
  const { brush, tool } = tools;

  const uploads = createPresetUploads({
    resources: async (preset) => {
      const edited = tools.editedResources(preset.id);
      return edited ? ok([...edited]) : library.resources(preset);
    },
    upload: engine.putResources,
    canChange: canChangeBrush,
    dispatch: () => tools.writes.dispatch('engine'),
    select: tools.selectPreset,
    inUse: tools.presets,
    onUnavailable(preset, error) {
      tools.abandonPreset(preset.id);
      options.onError(error);
    },
    loaded: tools.loaded
  });

  const mixer = createMixerBrush({
    brush,
    tool,
    run: engine.runBrushCommand,
    canRun: () => canChangeBrush() && !uploads.isBusy(),
    onError: options.onError
  });

  const brushAdjust = createBrushAdjust({
    brush,
    update: tools.updateBrush,
    strength: options.strength,
    available: () => paintsWithBrush() && !transform.active() && canChangeBrush()
  });

  const colorPicker = createCanvasColorPicker({
    paints: paintsColor,
    toScreen: (point) => worldToScreen(point, camera.current(), options.size()),
    pick: engine.pickColor,
    // A stroke in progress also moves the cursor; Alt pressed during it does not preview.
    hovered: () => (engine.isDrawing() ? undefined : options.cursor()),
    current: () => brush().color,
    apply: (color) => tools.updateBrush({ color }),
    onError: options.onError
  });

  const layerPicker = createLayerPicker({
    find: engine.layersAt,
    toScreen: (point) => worldToScreen(point, camera.current(), options.size()),
    activeId: () => latest(engine.state).activeId,
    select: options.selectLayer,
    onError: options.onError
  });

  const fill = createFill({
    active: () => tool() === 'fill',
    color: () => brush().color,
    area: options.areaAt,
    canFill: options.canStartEdit,
    send: options.edit
  });

  const gradient = createGradient({
    active: () => tool() === 'gradient',
    colors: () => ({ foreground: brush().color, background: brush().backgroundColor ?? '#ffffff' }),
    // The canvas has no edges, so a gradient needs a selection or a frame to cover.
    area: () => (selection.selected() || options.framed() ? options.areaAt() : undefined),
    selected: selection.selected,
    canDraw: options.canStartEdit,
    send: options.edit,
    runEdit: options.runEdit
  });

  const recentPresets = createRecentPresets({
    current: tools.preset,
    exists: (id) => library.find(id) !== undefined
  });

  const strokeBrushes = createStrokeBrushes({ tools, library, engine, recent: () => recentBrushes(recentPresets, library) });

  const shapes = createShapes({
    active: () => placesShapes(tool()),
    selects: () => tool() === 'select',
    colors: () => ({ foreground: brush().color, background: brush().backgroundColor ?? '#ffffff' }),
    layers: () => vectorLayersOf(latest(engine.state)),
    toScreen: (point) => worldToScreen(point, camera.current(), options.size()),
    toDocument: (point) => screenToWorld(point, camera.current(), options.size()),
    view() {
      const { width, height } = options.size();
      const corners = [[0, 0], [width, 0], [width, height], [0, height]].map(([x, y]) => screenToWorld({ x: x!, y: y! }, camera.current(), options.size()));
      const [xs, ys] = [corners.map(({ x }) => x), corners.map(({ y }) => y)];
      return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
    },
    frames: () => framesOf(latest(engine.state)).map(({ left, top, width, height }) => ({ left, top, right: left + width, bottom: top + height })),
    activeLayer: () => latest(engine.state).activeId,
    strokeBrush: strokeBrushes.inUse,
    lineArt: (name) => lineArt.find(name),
    selectLayer: options.selectLayer,
    scale: () => camera.current().zoom,
    canEdit: options.canStartEdit,
    commit: options.changeShapes,
    preview: (command) => options.runEdit(vectorEdit.command(command)),
    press: (held, point) => {
      if (text.press(held, point)) {
        return true;
      }

      if (tool() === 'select') {
        shapes.update({ kind: 'pen' });
        chooseTool('shape');
        return true;
      }

      return false;
    },
    reflow: (shape, handle, start, end) => text.reflow(shape, handle, start, end)
  });

  const lineArt = createLineArt({
    chosen: shapes.chosen,
    use: (art) => shapes.style({ art, dash: null })
  });

  /** Where the pointer is over the drawing while it does not draw. */
  const hovered = () => {
    const cursor = options.cursor();
    return cursor && !engine.isDrawing() ? screenToWorld(cursor, camera.camera(), options.size()) : undefined;
  };
  const host: ShapeModeHost = {
    shapes,
    chosen: (kind) => (tool() === 'shape' || tool() === 'select') && shapes.settings().kind === kind,
    takesHold: () => host.chosen('select') && !transform.active(),
    layers: () => vectorLayersOf(latest(engine.state)),
    activeLayer: () => latest(engine.state).activeId,
    colors: () => ({ foreground: brush().color, background: brush().backgroundColor ?? '#ffffff' }),
    hovered,
    toScreen: (point) => worldToScreen(point, camera.current(), options.size()),
    toDocument: (point) => screenToWorld(point, camera.current(), options.size()),
    scale: () => camera.camera().zoom,
    latestScale: () => camera.current().zoom,
    canEdit: options.canStartEdit,
    commit: options.changeShapes,
    onError: options.onError
  };
  const openModes = shapeModes.map((mode) => mode.open(host));

  const chosenLayers = createChosenLayers({ nodes: () => latest(engine.state).nodes });
  const select = createSelectTool({
    chosen: () => tool() === 'select',
    shapes,
    layers: chosenLayers,
    nodes: () => latest(engine.state).nodes,
    activeLayer: () => latest(engine.state).activeId,
    revision: () => engine.state().layerRevision,
    layersAt: engine.layersAt,
    async layersIn(box) {
      const read = await engine.runEdit(layersInBoxEdit.command({ box: [...box] }));
      if (read.isErr()) {
        options.onError(read.error);
        return [];
      }

      return read.value as string[];
    },
    async boundsOf(ids) {
      const read = await engine.runEdit(layerBoundsEdit.command({ ids: [...ids] }));
      return read.isOk() ? (read.value as LayerBounds | undefined) : undefined;
    },
    selectLayer: options.selectLayer,
    selected: selection.selected,
    transform,
    toScreen: (point) => worldToScreen(point, camera.current(), options.size()),
    scale: () => camera.current().zoom,
    canEdit: options.canStartEdit,
    onError: options.onError
  });

  createRefineNear({
    refining: () => engine.refining() !== undefined,
    pointer() {
      const cursor = options.cursor();
      return cursor && screenToWorld(cursor, camera.camera(), options.size());
    },
    send: (command) => void engine.send(command)
  });

  createStrokesAtHand({
    layer: () => (shapes.active() ? vectorLayersOf(latest(engine.state)).find(({ id }) => id === latest(engine.state).activeId) : undefined),
    chosen: () => openModes.map((mode) => mode.atHand()).find((shapes) => shapes) ?? shapes.chosen(),
    ready: engine.ready,
    send: (command) => void engine.send(command)
  });

  const trace = createTrace({
    read: () => engine.runEdit(traceEdit.command({ action: 'read' })),
    send: (command, requestId) => options.runEdit(traceEdit.command(command), requestId),
    open: openTracer,
    drawing: () => engine.state().layerRevision,
    onError: options.onError
  });

  const fonts = createFonts({ onError: options.onError });
  const text = createText({
    fonts,
    active: () => tool() === 'text',
    tool,
    originals: () => photoshopTexts(latest(engine.state).nodes),
    shapes,
    color: () => brush().color,
    hovered,
    scale: () => camera.current().zoom,
    canEdit: options.canStartEdit,
    onError: options.onError
  });

  const hiddenLayer = createHiddenLayerGuard({
    paints: () =>
      paintsWithBrush() || paintsSelection(tool()) || tool() === 'text' || tool() === 'shape',
    layer: () => paintTarget(engine.state(), { shapes: placesShapes(tool()), strokes: paintsWithBrush() })
  });

  const quickShape = createQuickShape({ send: options.edit, camera: camera.current });

  /** A preset that erases switched the brush to the eraser, and no tool was chosen by itself since. */
  let passedEraser = false;
  /** The tool chosen while a selection edit ran, which no tool switch may interrupt. */
  let requestedTool: PaintTool | undefined;

  createEffect(selection.busy, (busy) => {
    if (busy || requestedTool === undefined) {
      return;
    }

    const next = requestedTool;
    requestedTool = undefined;
    untrack(() => chooseTool(next));
  });

  return {
    uploads,
    mixer,
    brushAdjust,
    colorPicker,
    layerPicker,
    fill,
    gradient,
    shapes,
    chosenLayers,
    select,
    trace: {
      ...trace,
      /** Whether the active layer, or `id`, is one of pixels that shows. */
      canStart(id = latest(engine.state).activeId) {
        const node = latest(engine.state).nodes.find((node) => node.id === id);
        return options.canStartEdit() && node?.kind === 'raster' && !node.shapes && !node.isAdjustment && node.visible && node.tileCount > 0;
      },
      /** Makes shapes of the active layer, or of `id`, which then is it. */
      async start(id?: string) {
        if (id !== undefined && id !== latest(engine.state).activeId) {
          await options.selectLayer(id);
        }

        await trace.start();
      }
    },
    /** What the shape tool does besides, the first to take a contact, a key or an undo before the others. */
    shapeModes: openModes,
    fonts,
    text,
    hiddenLayer,
    quickShape,
    recentPresets,
    strokeBrushes: { choices: strokeBrushes.choices, use: useStrokeBrush },
    lineArt,
    toolRefusal: (tool: PaintTool) => toolRefusal(tool, engine.state()),
    chooseTool,
    chooseLocalUndo,
    toggleTransform,
    choosePreset,
    usePreset,
    rememberTools,
    loadColor,
    setColor,
    setClear,
    toggleTool,
    canChangeBrush,
    selectionTool,
    paintsWithBrush,
    supportsSymmetry,
    masksWithBrush,
    blockCursor,
    pointer,
    pointerAt
  };

  /** Paints the selected strokes with the brush `preset`, at the size it has. */
  async function useStrokeBrush(preset: string) {
    const chosen = await strokeBrushes.choose(preset);
    if (chosen.isErr()) {
      options.onError(chosen.error);
    } else if (chosen.value && shapes.look().strokes) {
      await shapes.style({ brush: chosen.value, width: chosen.value.size });
    }
  }

  /** Brush settings may change: no stroke, selection edit, or brush command is running. */
  function canChangeBrush() {
    return engine.canEdit() && !selection.isBusy() && !engine.isDrawing() && !engine.isCommandBusy();
  }

  /** The active tool when it works with the selection: the lasso, or the fill or gradient inside the selection. */
  function selectionTool() {
    const current = tool();
    return current === 'lasso' || paintsSelection(current) ? current : undefined;
  }

  /**
   * Switches tools, applying a transform in progress. The selection stays, so brushes, the fill and the gradient work
   * inside it; a lasso gesture in progress is cancelled. A tool chosen while a selection edit runs takes over once the edit settles.
   */
  function chooseTool(next: PaintTool) {
    passedEraser = false;
    if (transform.active()) {
      void transform.end();
    }

    if (selection.isBusy()) {
      requestedTool = next;
      return;
    }

    if (next === tool()) {
      return;
    }

    mixer.cancelPick();
    colorPicker.cancel();
    layerPicker.cancel();
    selection.cancel();
    tools.chooseTool(next);
  }

  /**
   * Chooses the local undo and opens its window, which holds the tool's settings, Apply and Cancel: the one control
   * a variant without a place for them needs; see `SessionWindows`.
   */
  function chooseLocalUndo() {
    chooseTool('local-undo');
    windows.open('local-undo');
  }

  /** Starts transforming the selection or the active layer, or applies the transform in progress. */
  function toggleTransform(requestId?: string) {
    if (transform.active()) {
      return transform.end(requestId);
    }

    mixer.cancelPick();
    colorPicker.cancel();
    layerPicker.cancel();
    const settling = text.settle();
    return settling ? settling.then(() => transform.start(requestId)) : transform.start(requestId);
  }

  /** Uploads a preset's images if needed and makes the brush tool `slot`, the active one by default, use it. */
  async function choosePreset(id: string, slot = tools.slot()) {
    const preset = library.find(id);
    if (!preset) {
      return;
    }

    mixer.cancelPick();
    colorPicker.cancel();
    layerPicker.cancel();
    const chosen = await uploads.choose(preset, slot);
    if (chosen.isErr() && chosen.error.kind !== 'aborted') {
      options.onError(chosen.error);
    }

    return chosen;
  }

  /**
   * Paints with the clear color, or with the brush's color again; by default the other of the two. It is a color of the
   * brush, so turning it on also leaves any other tool for the brush. Ignored while the brush cannot erase.
   */
  function setClear(on = !tools.paintsClear()) {
    if (on && !tools.canClear()) {
      return;
    }

    if (on && tool() !== 'brush') {
      chooseTool('brush');
    }

    tools.setClear(on);
  }

  /** Changes the painting color, leaving only the eraser for the brush. Does not load the Mixer Brush reservoir. */
  function setColor(color: string) {
    if (tool() === 'eraser') {
      chooseTool('brush');
    }

    tools.updateBrush({ color });
  }

  /**
   * Toggles a tool back to the previous brush slot. Local undo also opens its settings window.
   */
  function toggleTool(next: ToggleTool) {
    if (tool() === next) {
      chooseTool(next === 'eraser' ? 'brush' : tools.slot());
      return;
    }

    if (next === 'local-undo') {
      chooseLocalUndo();
    } else {
      chooseTool(next);
    }
  }

  /**
   * Loads the brush with `color`, as from a mixing palette: the fill, the gradient, shapes and text keep their tool and use it,
   * other tools switch to the brush; a Mixer Brush preset also fills its reservoir with it.
   */
  function loadColor(color: string) {
    if (tool() !== 'brush' && !paintsSelection(tool()) && !placesShapes(tool())) {
      chooseTool('brush');
    }

    tools.updateBrush({ color });
    // The Mixer Brush command reads the brush's color, written just now.
    flush();
    if (mixer.available()) {
      void mixer.command('load');
    }
  }

  /**
   * Paints with preset `id`: the eraser keeps erasing with it, other tools switch to the brush. A preset that erases,
   * as the built-in Eraser, switches to the eraser instead, rather than turning the brush into an eraser. The next
   * preset that paints then goes back to the brush: going down a list of brushes, passing the Eraser must not make the
   * rest of them erase.
   */
  function usePreset(id: string) {
    const preset = library.find(id);
    const erases = !!preset && presetErases(preset);
    const slot = erases || (tool() === 'eraser' && !passedEraser) ? 'eraser' : 'brush';
    if (tool() !== slot) {
      chooseTool(slot);
      passedEraser = slot === 'eraser';
    }

    return choosePreset(id, slot);
  }

  /**
   * Remembers the tools as they are now: the tool and the selection tool, the brush's and the eraser's presets with
   * their settings, and the colors. The returned function puts them back, first uploading a preset's images again
   * where a brush tool has changed presets since; it cancels a color or paint pick in progress.
   */
  function rememberTools() {
    const saved = tools.snapshot();
    const savedSelectionTool = selection.tool();
    return async () => {
      for (const slot of ['brush', 'eraser'] as const) {
        const preset = library.find(saved.slots[slot].preset);
        if (preset && preset.id !== tools.snapshot().slots[slot].preset) {
          await uploads.choose(preset, slot);
        }
      }

      if (selection.tool() !== savedSelectionTool) {
        selection.setTool(savedSelectionTool);
      }

      mixer.cancelPick();
      colorPicker.cancel();
      layerPicker.cancel();
      tools.restoreSnapshot(saved);
    };
  }

  /**
   * The tool paints color, so Alt/Option-click picks a color: the fill, gradient, shapes, text, and round presets and ABR Brush
   * or Pencil presets. ABR erasers keep Alt for erasing to history, and the Mixer Brush for loading paint.
   */
  function paintsColor() {
    if (paintsSelection(tool()) || placesShapes(tool())) {
      return true;
    }

    if (tool() !== 'brush') {
      return false;
    }

    const abrTool = record(record(record(brush().engine?.settings).values).tool).type;
    return brush().engine?.id !== 'abr' || abrTool === 'PbTl' || abrTool === 'PcTl';
  }

  /** The active tool paints with a brush: the brush or the eraser. */
  function paintsWithBrush() {
    return isBrushSlot(tool());
  }

  /** The local undo marks its area with the mask brush, which shows its own cursor. */
  function masksWithBrush() {
    return tool() === 'local-undo' && localUndo.settings().mode === 'brush';
  }

  /** The current tool paints symmetric copies. */
  function supportsSymmetry() {
    return supportsPaintSymmetry(brush()) && paintsWithBrush();
  }

  /** What the tool shows for a pointer over the canvas: one of the pointers, or the footprint of its brush. */
  function pointer(): CursorName | BrushFootprint {
    if (paintsWithBrush()) {
      return blockCursor() ? { size: blockEraserSize, square: true } : footprint(brush().size);
    }

    if (masksWithBrush()) {
      return footprint(localUndo.settings().size);
    }

    if (tool() === 'shape') {
      const { kind } = shapes.settings();
      return shapeModes.find(({ choice }) => choice?.kind === kind)?.pointer ?? 'cross';
    }

    return tool() === 'select' ? 'arrow' : 'cross';
  }

  /** The brush is an ABR block eraser, which erases a fixed square in screen pixels. */
  function blockCursor() {
    return brush().engine?.id === 'abr' && isBlockEraser(record(record(brush().engine?.settings).values).tool);
  }

  function footprint(size: number): BrushFootprint {
    return { size: Math.max(2, size * camera.camera().zoom), square: false };
  }

  /** The pointer of what takes the contacts of the canvas in place of the tool, in the order of `createSessionCanvasRouter`. */
  function pointerAt(): CursorName | undefined {
    if (colorPicker.armed() || colorPicker.preview() || layerPicker.armed() || mixer.picking()) {
      return 'cross';
    }

    if (transform.active()) {
      // Beside a warp a drag moves it whole, and beside any other box a tap applies the transform.
      return transform.box().warp ? 'move' : 'arrow';
    }

    // The brush's size shows beside the pointer while a drag changes it.
    return trace.view() ? 'arrow' : brushAdjust.anchor() ? 'cross' : undefined;
  }
}

/** Drawing tools, presets, color picker, and tool-switching commands; see {@link createSessionTools}. */
export type SessionTools = ReturnType<typeof createSessionTools>;
