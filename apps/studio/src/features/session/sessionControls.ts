import { getOwner, onCleanup } from 'solid-js';
import type { createBrushSettingsEditor, createBrushTools } from '../brush';
import type { BrushLibrary } from '../brush-library';
import type { createPaintCamera } from '../camera';
import type { PaintEngine } from '../engine';
import type { OperatorDispatcher, PaintOperatorSession } from '../operators';
import type { createDocumentFeatures } from './createDocumentFeatures';
import type { SessionOverlays } from './createSessionOverlays';
import type { SessionTools } from './createSessionTools';

type Dispatcher = OperatorDispatcher<PaintOperatorSession>;
type BrushSettingsEditor = ReturnType<typeof createBrushSettingsEditor>;

/** Exposes brush and tool observations, with commands routed through the session dispatcher. */
export function toolControls(
  library: BrushLibrary, tools: ReturnType<typeof createBrushTools>, brushSettings: BrushSettingsEditor,
  toolset: SessionTools, operators: Dispatcher
) {
  const {
    uploads, mixer, brushAdjust, colorPicker, layerPicker, fill, gradient, shapes, trace, twoLines, bend, parallel, pen, pencil, lineWidth, reshape, shapeGradient, areas, text, quickShape, recentPresets,
    canChangeBrush, selectionTool, paintsWithBrush, supportsSymmetry, masksWithBrush
  } = toolset;

  return {
    library: sessionView(library, 'presets', 'find', 'load', 'loadAll', 'resources', 'assets'),
    brushTools: sessionView(tools,
      'brush', 'tool', 'slot', 'preset', 'selection', 'changes', 'rememberedChanges', 'asDrawn', 'modified',
      'editedResources', 'sharedSize', 'paintsClear', 'canClear'
    ),
    /** Observations of the current brush document, including pending studio edits. */
    settings: sessionView(brushSettings, 'view', 'latest', 'editError', 'resources'),
    current: tools.brush,
    tool: tools.tool,
    /** Settles when local brush preferences and the library are loaded. */
    loaded: tools.loaded,
    uploads: sessionView(uploads, 'busy'),
    recentPresets,
    brushAdjust: sessionView(brushAdjust, 'anchor', 'strength'),
    mixer: sessionView(mixer, 'picking', 'available'),
    colorPicker: {
      ...sessionView(colorPicker, 'armed', 'preview', 'canvasAction', 'sampleAt'),
      settings: sessionView(colorPicker.settings, 'source', 'size')
    },
    layerPicker: sessionView(layerPicker, 'armed', 'find'),
    fill: sessionView(fill, 'settings'),
    gradient: sessionView(gradient, 'settings', 'preview'),
    /** The shape tool; a shape's changes are kept by the session's commands. */
    shapes: sessionView(shapes,
      'settings', 'look', 'selected', 'chosen', 'framed', 'box', 'guides', 'several', 'drawing', 'canOrder', 'hasTurnedBox', 'canTurnBox', 'dragHandle', 'style', 'revert', 'canOutline', 'onStrokes'
    ),
    /** The brushes that strokes of a layer can have. */
    strokeBrushes: { choices: toolset.strokeBrushes.choices },
    lineArt: toolset.lineArt,
    toolRefusal: toolset.toolRefusal,
    /** Shapes made of a picture; its commands go through the session's. */
    trace: sessionView(trace, 'view', 'update', 'canStart'),
    /** Outlines beside the selected shapes; its commands go through the session's. */
    twoLines: sessionView(twoLines, 'view'),
    bend: sessionView(bend, 'view'),
    parallel: sessionView(parallel, 'view', 'update'),
    /** The pen of the shape tool; its commands go through the session's. */
    pen: sessionView(pen, 'view', 'works', 'drawing', 'picked', 'slides', 'cleaning', 'setCleaning', 'corner', 'revert'),
    /** The pencil of the shape tool. */
    pencil: sessionView(pencil, 'view', 'cuts'),
    /** The line widths of the shape tool. */
    shapeGradient: sessionView(shapeGradient, 'view', 'works', 'part', 'both', 'kind', 'picked', 'canRemove', 'setStop', 'revert'),
    lineWidth: sessionView(lineWidth, 'view', 'works', 'picked', 'oneSided', 'varies', 'setWidth', 'revert'),
    /** The reshaping of the shape tool. */
    reshape: sessionView(reshape, 'view', 'kind'),
    /** The areas of the shape tool. */
    areas: sessionView(areas, 'view'),
    /** The fonts of this device, of the computer and of the free catalogue. */
    fonts: toolset.fonts,
    /** The text tool; see `createText`. */
    text: sessionView(text, 'settings', 'ready', 'awaited', 'view', 'frame', 'look', 'editor', 'style', 'paint', 'target', 'line', 'setLine', 'lineOffer'),
    quickShape: sessionView(quickShape, 'settings', 'hint'),
    /** Captures a reversible tool preview for the command palette. */
    rememberTools: toolset.rememberTools,
    canChangeBrush,
    paintsWithBrush,
    supportsSymmetry,
    masksWithBrush,
    selectionTool,
    chooseTool: (tool: Parameters<typeof toolset.chooseTool>[0]) =>
      operators.dispatch('tool.choose', { tool }, { source: 'session' }),
    choosePreset: async (id: string, slot?: 'brush' | 'eraser') => {
      await operators.dispatch('brush.selectPreset', { id, slot }, { source: 'session' });
    },
    usePreset: (id: string) => { void operators.dispatch('brush.usePreset', { id }, { source: 'session' }); },
    toggleTool: (tool: Parameters<typeof toolset.toggleTool>[0]) =>
      operators.dispatch('tool.toggle', { tool }, { source: 'session' }),
    setColor: (color: string) => operators.dispatch('color.set', { color }, { source: 'session' }),
    loadColor: (color: string) => operators.dispatch('color.load', { color }, { source: 'session' })
  };
}

/** Exposes the document and engine observations and dispatches connection changes. */
export function documentControls(engine: PaintEngine, features: ReturnType<typeof createDocumentFeatures>, operators: Dispatcher) {
  const { symmetry, canUpdateSymmetry, perspective, viewOptions, drawingFolder, frames, layerFilter, live } = features;
  return {
    engine: sessionView(engine,
      'session', 'mode', 'switching', 'state', 'saveState', 'metrics', 'paging', 'subscribeTelemetry',
      'maskView', 'shadesAround', 'switchingContents', 'opening', 'debugTiles', 'storageLock', 'missingTiles', 'refining', 'restored', 'commandBusy',
      'blendPictures'
    ),
    /** Mounts one canvas for the engine instance selected by the stage. */
    connectCanvas: engine.connect,
    /** Requests access after another tab's storage lock blocked opening this drawing. */
    takeOverDrawing: () => operators.dispatch('document.takeOverDrawing', undefined, { source: 'session' }),
    /** Retries opening the drawing with a fresh engine. */
    retryDrawing: () => operators.dispatch('document.retryDrawing', undefined, { source: 'session' }),
    /** Switches execution mode through the drawing's connection operator. */
    setWorkerEnabled: (enabled: boolean) => operators.dispatch('document.setWorkerEnabled', { enabled }, { source: 'session' }),
    ready: engine.ready,
    symmetry: sessionView(symmetry, 'symmetry'),
    canUpdateSymmetry,
    perspective: sessionView(perspective, 'perspective'),
    viewOptions: sessionView(viewOptions, 'settings'),
    drawingFolder: sessionView(drawingFolder, 'status', 'supported'),
    frames: sessionView(frames, 'frames', 'activeFrame', 'chosen', 'linkTo'),
    layerFilter,
    live
  };
}

/**
 * Keeps checkpoint contents in the session. Operators and studio controls share their opaque IDs. A checkpoint lives
 * until the owner that captured it is disposed (the brush studio's), until a capture under another brush selection
 * clears the rest, or, captured without an owner (as `brush.captureSettingsCheckpoint` from MCP), until
 * `ownerlessLimit` newer ownerless captures replace it.
 */
export function createBrushCheckpoints(editor: BrushSettingsEditor, selection: ReturnType<typeof createBrushTools>['currentSelection']) {
  type Checkpoint = ReturnType<BrushSettingsEditor['checkpoint']>;
  const checkpoints = new Map<string, Checkpoint>();
  const ownerless: string[] = [];
  let generation: number | undefined;

  return {
    capture() {
      const checkpoint = editor.checkpoint();
      if (checkpoint.selection.generation !== generation) {
        checkpoints.clear();
        ownerless.length = 0;
        generation = checkpoint.selection.generation;
      }

      const id = crypto.randomUUID();
      checkpoints.set(id, checkpoint);
      if (getOwner()) {
        onCleanup(() => checkpoints.delete(id));
      } else if (ownerless.push(id) > ownerlessLimit) {
        checkpoints.delete(ownerless.shift()!);
      }

      return id;
    },
    has: (id: string) => get(id) !== undefined,
    changedSince(id: string) {
      const checkpoint = checkpoints.get(id);
      return checkpoint !== undefined && editor.changedSince(checkpoint);
    },
    revert(id: string) {
      const checkpoint = get(id);
      return checkpoint !== undefined && editor.revert(checkpoint);
    },
    saveAs(id: string, name: string) {
      const checkpoint = get(id);
      return checkpoint === undefined ? Promise.resolve(false) : editor.saveAs(name, checkpoint);
    }
  };

  function get(id: string) {
    const checkpoint = checkpoints.get(id);
    const current = selection();
    return checkpoint?.selection.generation === current.generation && checkpoint.preset === current.preset
      ? checkpoint
      : undefined;
  }
}

/** How many checkpoints captured without an owner stay revertible at once; see `createBrushCheckpoints`. */
const ownerlessLimit = 16;

/** Adapts dispatcher outcomes to the studio's edit, Cancel and Save As controls. */
export function brushStudioControls(editor: BrushSettingsEditor, checkpoints: ReturnType<typeof createBrushCheckpoints>, operators: Dispatcher) {
  return {
    ...sessionView(editor, 'view', 'latest', 'editError', 'resources'),
    checkpoint: checkpoints.capture,
    changedSince: checkpoints.changedSince,
    async update(text: string) {
      const result = await operators.dispatch('brush.editSettingsDocument', { text }, { source: 'session' });
      return result.status === 'committed' || result.value === 'superseded';
    },
    revert: (checkpoint: string) => operators.dispatch('brush.revertSettings', { checkpoint }, { source: 'session' }),
    async saveAs(name: string, checkpoint: string) {
      const result = await operators.dispatch('brush.saveSettingsAs', { name, checkpoint }, { source: 'session' });
      return result.status === 'committed';
    }
  };
}

/** Keeps preview mutation inside the dispatcher and routes host navigation through the same gate. */
export function canvasControls(
  camera: ReturnType<typeof createPaintCamera>, { selection, selectionGuard, transform, localUndo }: SessionOverlays, operators: Dispatcher
) {
  return {
    camera: {
      ...sessionView(camera, 'camera', 'current'),
      /** Applies navigation from a host gesture or control. */
      navigate: (next: Parameters<typeof camera.navigate>[0]) =>
        operators.dispatch('camera.navigate', next, { source: 'session' })
    },
    selection: sessionView(selection, 'summary', 'selected', 'busy', 'isBusy', 'drawing', 'hasClipboard', 'source', 'tool', 'mode', 'wand'),
    selectionGuard: sessionView(selectionGuard, 'notice', 'dismiss'),
    transform: sessionView(transform, 'active', 'bounds', 'box', 'shapes', 'smartObject', 'settings'),
    /** The local undo tool's settings and session; see `createLocalUndo`. */
    localUndo: sessionView(localUndo, 'settings', 'gesture', 'shown', 'open', 'depth'),
    chooseLocalUndo: () => operators.dispatch('localUndo.choose', undefined, { source: 'session' }),
    toggleTransform: () => operators.dispatch('transform.toggle', undefined, { source: 'session' })
  };
}

/** Copies an explicit host API so omitted controller methods are absent at runtime too. */
function sessionView<Owner, Key extends Extract<keyof Owner, string>>(
  owner: Owner, ...keys: readonly Key[]
): Readonly<Pick<Owner, Key>> {
  return Object.fromEntries(keys.map((key) => [key, owner[key]])) as Pick<Owner, Key>;
}
