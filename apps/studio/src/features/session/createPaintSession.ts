import { paintDebugEnabled } from '@taperpaint/core/paintDebugEnabled';
import { screenToWorld, type Point } from '@taperpaint/core/camera';
import { errorMessage } from '@taperpaint/solid-gpu/errors';
import { createEffect, createSignal, latest, onCleanup } from 'solid-js';
import { brushError, engineError, type PaintError } from '../../shared/errors';
import { placesShapes } from '../../shared/paintTools';
import { clearAbrBrush } from '../abr';
import { clearRoundBrush, createBrushSettingsEditor, createBrushTools } from '../brush';
import { createBrushLibrary, createBrushStorage } from '../brush-library';
import { createPaintCamera, createViewSize } from '../camera';
import { createCanvasMarks } from '../canvas-marks';
import { createColorWheelSettings } from '../color-wheel';
import { createRecentColors } from '../color';
import { createCoolorusSettings } from '../coolorus-wheel';
import { capturePaintErrors, createPaintTrace, installPaintDebug, paintFrameBreadcrumbsEnabled } from '../debug';
import { createDeveloperSettings } from '../developer';
import { createDroppedFiles } from '../dropped-files';
import { createPaintEngine } from '../engine';
import { activeFrameOf, workArea } from '../frames';
import { arrivalStorageWaitMs, arrivedByMove } from '../fresh-tab';
import { arrivedByUpdate } from '../pwa';
import { createGallery, type OpenedGallery } from '../gallery';
import { createLayerThumbnails } from '../layer-thumbnails';
import { saveFile } from '../native-shell';
import { vectorEdit } from '../shapes';
import { createSvgFiles, placeLayersEdit, readPicturesEdit, type ReadPictures } from '../svg';
import { createForeignText, createTextFiles } from '../text';
import { createContentsPress } from '../smart-objects';
import { createNotifications, type Notifications } from '../notifications';
import { createPerformanceMonitor } from '../performance';
import { createPictures, isPhotoshopFile } from '../pictures';
import { createCanvasPointer, createPointerTrack } from '../pointers';
import { createPenPressureProbe, createPressureCalibration } from '../pressure-calibration';
import { paintBuild } from '../pwa';
import { createBrushStrength } from '../properties';
import { createSmoothnessLog, createSmoothnessSwitch, weighDrawing } from '../smoothness';
import { createStrokeRedraw } from '../stroke-redraw';
import { createAutoRestore } from './createAutoRestore';
import { commandSource, createSessionErrors, savingSource } from './createSessionErrors';
import { createCanvasInput, createTouchHistory } from './createCanvasInput';
import { createDeviceGuards } from './createDeviceGuards';
import { boundsCorners, createDocumentFeatures, roomInView, visibleAreaOf } from './createDocumentFeatures';
import { createEditGate, type EditGate } from './createEditGate';
import { createReloadGuard } from './createReloadGuard';
import { createSessionCommands } from './createSessionCommands';
import { createSessionOverlays } from './createSessionOverlays';
import { createSessionTools } from './createSessionTools';
import { brushStudioControls, canvasControls, createBrushCheckpoints, documentControls, toolControls } from './sessionControls';
import { createSessionWindows } from './createSessionWindows';
import { watchPresses } from './watchPresses';
import { tellSessionNotices } from './sessionNotices';

/** Host configuration shared by all variants of the Paint session. */
export type PaintSessionOptions = {
  /** The editor's open panel, recorded with input recordings. */
  panel?: () => string | undefined;
  /**
   * The saved drawing to open, `paint-studio` by default. A host that must not touch it passes a
   * name of its own, so trying it never touches the user's drawing.
   */
  storageName?: string;
  /** The drawings of this device, opened by the host; its current one opens. Without it there is one drawing. */
  gallery?: OpenedGallery;
  /** Where the session tells the user something; the host's own store, or one that lives as long as the session. */
  notifications?: Notifications;
  /** The primary standalone editor may expose its dev/test bridge. */
  debugBridge?: boolean;
};

/**
 * Opens one drawing under the calling Solid owner. The stage connects the engine after brush preparation is
 * registered. Disposing the owner stops the engine and releases the page listeners.
 *
 * The session blocks the context menu and browser page gestures, marks the editor with the current pointer type,
 * rejects palm touches near the pen, and restores a paused renderer. If Chrome loses pen hover, the session can
 * move the drawing to a fresh tab. The Android shell supplies pen hover and routes native Back through the
 * variant's shortcut handler to close its panel.
 */
export function createPaintSession(options: PaintSessionOptions = {}) {
  const { editor, setEditor, stage, setStage, canvas, setCanvas } = createHostRefs();
  const track = createPointerTrack();
  const { cursor } = track;
  const notifications = options.notifications ?? createNotifications();
  const errors = createSessionErrors();
  const { report, restoreRenderer } = createAutoRestore(errors, () => editGate.edit({ type: 'recover' }));
  const size = createViewSize(stage);
  const developer = createDeveloperSettings();
  const smoothnessSwitch = createSmoothnessSwitch();
  const { library, tools } = createSessionBrushes(report);
  const layerThumbnails = createLayerThumbnails();
  const trace = createSessionTrace(options.debugBridge);
  const flightEnabled = paintDebugEnabled && !!options.debugBridge;
  const engine = createPaintEngine({
    settings: developer,
    onError: (error) => (error ? report(error) : errors.engineStarts()),
    framesEnabled: () =>
      developer.performanceMonitor() ||
      smoothnessSwitch.on() ||
      flightEnabled ||
      (import.meta.env.DEV && !!trace && paintFrameBreadcrumbsEnabled()),
    observers: [layerThumbnails.observer],
    debug: trace?.observer,
    storageName: options.gallery?.current ?? options.storageName,
    storageWaitMs: arrivalStorageWaitMs(),
    save: (blob, name) => void saveFile(blob, name).catch((cause: unknown) =>
      report(engineError('failed', `${name} could not be saved: ${errorMessage(cause)}`, cause))
    )
  });
  createEffect(() => engine.saveState() === 'saved', (saved) => {
    if (saved) {
      errors.clear(savingSource);
    }
  });
  const brushSettings = createBrushSettingsEditor({ tools, brush: tools.brush, library, engine });
  const brushCheckpoints = createBrushCheckpoints(brushSettings, tools.currentSelection);
  const monitor = createPerformanceMonitor({ enabled: developer.performanceMonitor, label: engine.mode, size });
  engine.events.on('frame', monitor.record);

  const camera = createPaintCamera({
    restored: () => engine.restored()?.camera, size, ready: engine.canEdit, send: engine.send
  });
  const marks = createCanvasMarks({ ready: engine.canEdit, send: engine.send });
  const visibleArea = () => visibleAreaOf(camera.current(), size());
  const activeFrame = () => activeFrameOf(latest(engine.state));
  const areaAt = (point?: Point) => workArea(activeFrame(), visibleArea(), point);
  const overlays = createSessionOverlays({
    engine, camera, size, cursor, tool: tools.tool, areaAt,
    confirmTransform: () => void operators.dispatch('transform.confirm', undefined, { source: 'session' }),
    onError: report
  });
  const { selection, selectionGuard, transform, localUndo, canStartEdit, finishes, activeModals } = overlays;
  engine.events.on('selection', selection.receive);

  const colorWheel = createColorWheelSettings();
  const recentColors = createRecentColors();
  const coolorus = createCoolorusSettings();
  const windows = createSessionWindows();
  const pressureCalibration = createPressureCalibration();
  const penPressure = createPenPressureProbe();
  const guards = createDeviceGuards({
    editor, canvas, engine, tools, camera, transform, localUndo, selection, developer,
    pressureCalibration, error: errors.latest, onError: report, panel: () => options.panel?.(),
    flight: {
      enabled: flightEnabled,
      inspect: () => ({
        preset: tools.preset(),
        brush: tools.brush(),
        trace: trace?.read(),
        shell: guards.nativeShell.info()
      })
    }
  });
  if (guards.flightRecorder.enabled) {
    engine.events.on('frame', guards.flightRecorder.recordFrame);
    if (guards.nativeShell.client) {
      onCleanup(
        guards.nativeShell.client.handle('flightDump', ({ note }) => guards.flightRecorder.snapshot(note))
      );
    }
  }
  const editGate: EditGate = createEditGate({
    text: {
      settle: () => toolset.text.settle(), step: (direction) => [toolset.text, toolset.trace, ...toolset.shapeModes].some((work) => work.step(direction)),
      isWriting: () => toolset.text.isWriting()
    },
    engine, selection, transform: { cancel: transform.cancelAndWait, end: transform.end }, localUndo: { cancel: localUndo.cancelAndWait },
    active: activeModals, finishes,
    recorder: {
      command: (sent) => {
        guards.recorder.command(sent);
        guards.flightRecorder.command(sent);
      }
    }
  });

  const toolset = createSessionTools({
    engine, camera, size, cursor, areaAt, framed: () => activeFrame() !== undefined, selection, transform, localUndo, windows, library, tools,
    strength: createBrushStrength({ brush: tools.brush, update: tools.updateBrush, settings: brushSettings }),
    canStartEdit, edit: editGate.edit, runEdit: editGate.runEdit,
    selectLayer: async (id) => operators.dispatch('layer.select', { id }, { source: 'session' }),
    changeShapes: async (command) => {
      const outcome = await operators.dispatch('shape.edit', command, { source: 'session' });
      if (outcome.status === 'rolled-back') {
        report(engineError('failed', outcome.reason), commandSource('shape.edit'));
      }

      return outcome;
    },
    onError: report
  });
  engine.onPrepare(toolset.uploads.restore);
  const documentFeatures = createDocumentFeatures({
    engine, camera, size, cursor, selection, tools, operate: editGate.operate, runEdit: editGate.runEdit, onError: report
  });
  const pictures = createPictures({
    engine, frames: documentFeatures.frames, camera, size, visibleArea, runEdit: editGate.runEdit,
    addLayer: () => operators.dispatch('layer.add', undefined, { source: 'session' }),
    activeId: () => latest(engine.state).activeId,
    receive: (file) => void operators.dispatch('file.openPicture', { file }, { source: 'session' }),
    shell: guards.nativeShell
  });
  const svg = createSvgFiles({
    nodes: () => latest(engine.state).nodes,
    frame: activeFrame,
    inside: () => {
      const { contents } = latest(engine.state);
      return contents && `${contents.depth} ${contents.layerId}`;
    },
    center: () => {
      const { width, height } = size();
      return screenToWorld({ x: width / 2, y: height / 2 }, camera.current(), size());
    },
    readPictures: async (ids) => {
      const read = await engine.runEdit(readPicturesEdit.command(ids));
      if (read.isErr()) {
        throw read.error;
      }

      return read.value as ReadPictures;
    },
    text: createForeignText(toolset.fonts),
    runLayers: (layer, requestId) => editGate.runEdit(placeLayersEdit.command(layer), requestId),
    save: saveFile,
    onIncomplete: (message) => report(engineError('failed', message))
  });
  const textFiles = createTextFiles({
    text: toolset.text,
    view: () => roomInView(camera.current(), size()),
    run: (command, requestId) => editGate.runEdit(vectorEdit.command(command), requestId)
  });
  const { index } = options.gallery ?? {};
  const gallery = options.gallery && index && createGallery({
    opened: { ...options.gallery, index }, engine, settle: toolset.text.settle, onError: report
  });
  const smoothness = createSmoothnessLog({
    switched: smoothnessSwitch, build: paintBuild?.revision ?? undefined, view: camera.camera, ready: engine.ready,
    saving: () => engine.saveState() === 'saving', save: saveFile,
    hand: () => (engine.isDrawing() ? 'stroke' : transform.active() || engine.transaction()?.kind === 'edit' ? 'drag' : undefined),
    observe: () => weighDrawing({ state: engine.state(), camera: camera.current(), size: size(), tool: tools.tool(), shapes: toolset.shapes.settings().kind, brush: tools.brush(), mode: engine.mode() })
  });
  engine.events.on('frame', smoothness.frame);
  const commands = createSessionCommands({
    context: {
      ...editGate, ...toolset, ...documentFeatures, engine, ready: engine.ready, tool: tools.tool, tools, camera,
      brushSettings, brushCheckpoints, fullscreen: guards.fullscreen, selection, transform, localUndo, recentColors, windows, smoothness,
      pictures, svg, textFiles, gallery,
      drawingConnection: {
        canSwitchWorker: () => !toolset.uploads.isBusy() && !engine.isCommandBusy(),
        setWorkerEnabled,
        retry: () => engine.restart(),
        canTakeOver: () => ![undefined, 'updating'].includes(engine.storageLock()),
        takeOver: engine.takeOver
      },
      pressureCalibration, developer, library
    },
    stage,
    guards,
    errors: { ...errors, report }
  });
  const { operators, properties } = commands;
  operators.observe(({ id, ms }) => smoothness.command(id, ms));
  const reload = createReloadGuard({
    engine, transform, localUndo, selection, operators, gallery,
    text: toolset.text, uploads: toolset.uploads, live: documentFeatures.live
  });
  const { touchHistory, canTouchHistory } = createTouchHistory(engine, editGate, operators);
  const strokeRedraw = createStrokeRedraw({
    brush: tools.brush,
    preset: tools.preset,
    redraw: (brush) => Promise.resolve(operators.dispatch('stroke.redraw', { brush }, { source: 'session' }))
  });
  const canvasInput = createCanvasInput({
    camera, size, tools, engine, selection, selectionGuard, transform, localUndo, toolset, guards, developer,
    pressureCalibration, editGate, touchHistory, pointer: track, painted: recentColors.paint, begun: strokeRedraw.begun,
    perspective: documentFeatures.perspective.perspective
  });
  const pointer = createCanvasPointer({
    track,
    size,
    busy: () => !engine.ready() || engine.opening() || !!engine.switchingContents(),
    at: toolset.pointerAt,
    tool: toolset.pointer
  });

  if (trace) {
    operators.observe(trace.recordOperator);
  }
  if (paintDebugEnabled && trace) {
    installPaintDebug(trace, {
      engine, canvas, error: errors.latest, hasClipboard: selection.hasClipboard, size, tool: tools.tool, camera: camera.current,
      brush: () => {
        const id = tools.preset();
        const { size: brushSize, color } = tools.brush();
        return { id, name: library.find(id)?.name, size: brushSize, color };
      },
      operators, properties
    });
  }

  watchPresses(canvas, notifications.setDrawing);
  const openGallery = () => (operators.canRun('studio.openGallery')
    ? () => operators.dispatch('studio.openGallery', undefined, { source: 'session' }) : undefined);
  tellSessionNotices(notifications, {
    engine, errors, drawingFolder: documentFeatures.drawingFolder, hiddenLayer: toolset.hiddenLayer, selectionGuard,
    freshTab: guards.freshTab, live: documentFeatures.live, recorder: guards.recorder,
    dispatch: (id: string, params?: unknown) => operators.dispatch(id, params, { source: 'session' }),
    restore: restoreRenderer,
    restart: () => operators.dispatch('document.retryDrawing', undefined, { source: 'session' }),
    takeOver: () => operators.dispatch('document.takeOverDrawing', undefined, { source: 'session' }),
    get openGallery() { return openGallery(); }
  }, operators.observe);

  createContentsPress({
    canvas,
    refused() {
      const notice = toolset.hiddenLayer.notice();
      const node = latest(engine.state).nodes.find(({ id }) => id === notice?.id);
      return notice?.smartObject && node?.kind === 'raster' && node.smartObject ? { id: node.id, object: node.smartObject } : undefined;
    },
    toDocument: (point) => screenToWorld(point, camera.current(), size()),
    open(id) {
      toolset.hiddenLayer.dismiss();
      void operators.dispatch('smartObject.openContents', { id }, { source: 'session' });
    }
  });

  /** Hands each of `files` to command `id`, one after another, and says what became of one that it did not take. */
  const takeWith = (id: string) => async (files: File[]) => {
    for (const file of files) {
      const outcome = await operators.dispatch(id, { file }, { source: 'session' });
      if (outcome.status === 'refused' || outcome.status === 'rolled-back') {
        report(engineError('failed', outcome.reason), commandSource(id, { file }));
      }
    }
  };
  /** Puts `files` into the drawing. One of them is placed at once, as its size and place are only a guess. */
  const placeInDrawing = async (files: File[]) => {
    const before = latest(engine.state).activeId;
    await takeWith('file.placeImage')(files);
    const state = latest(engine.state);
    const added = state.nodes.find(({ id }) => id === state.activeId && id !== before);
    if (files.length === 1 && added?.kind === 'raster' && added.smartObject) {
      await operators.dispatch('transform.toggle', undefined, { source: 'session' });
    }
  };
  const dropped = createDroppedFiles({
    canTake: canStartEdit,
    take: {
      brushes: takeWith('brush.importFile'),
      // On an empty view a picture is brought to be drawn over; over a drawing it becomes a part of it.
      pictures: async (files) => {
        if (await pictures.viewIsEmpty()) {
          await takeWith('file.openPicture')(files);
        } else {
          await placeInDrawing(files);
        }
      },
      texts: takeWith('file.placeText'),
      // A Photoshop document dropped on a drawing becomes a part of it as well, as in Photoshop.
      drawings: async (files) => {
        const { tileCount, contents } = latest(engine.state);
        const placed = tileCount || contents ? files.filter(isPhotoshopFile) : [];
        await placeInDrawing(placed);
        await takeWith('file.import')(files.filter((file) => !placed.includes(file)));
      },
      // A font is brought to be written with.
      fonts: async (files) => {
        try {
          const [font] = await toolset.fonts.add(files);
          if (font) {
            if (!placesShapes(tools.tool())) {
              await operators.dispatch('tool.choose', { tool: 'text' }, { source: 'session' });
            }

            await operators.dispatch('text.configure', { font }, { source: 'session' });
          }
        } catch (cause) {
          report(engineError('failed', errorMessage(cause), cause));
        }
      }
    },
    onUnknown: (files) => report(engineError('failed',
      `Taper cannot use ${files.map(({ name }) => name).join(', ')}. It takes pictures, SVG, Paint and Photoshop files, brushes, fonts, plain text and Markdown.`))
  });
  return {
    /** DOM bindings, device settings, floating windows and renderer recovery. */
    host: {
      /** Binds the element that holds the whole variant: fullscreen and the pointer type attribute apply to it. */
      setEditor,
      /** Binds the drawing workspace, whose size is the view size; see `PaintStage`. */
      setStage,
      stage,
      /** Binds the drawing canvas; see `PaintStage`. */
      setCanvas,
      canvas,
      /** What went wrong and still matters. A GPU loss reported to it restarts the renderer. */
      errors: { ...errors, report },
      /** What the user is told, of the session and of its host; see `NotificationLayer`. */
      notifications,
      developer,
      size,
      monitor,
      /** Whether this device notes what was slow; see `createSmoothnessLog`. */
      keepsSmoothness: smoothness.enabled,
      fullscreen: {
        shown: guards.fullscreen.shown,
        isActive: guards.fullscreen.isActive,
        props: {
          get 'aria-label'() { return guards.fullscreen.props['aria-label']; },
          get 'aria-pressed'() { return guards.fullscreen.props['aria-pressed']; },
          get title() { return guards.fullscreen.props.title; },
          get disabled() { return guards.fullscreen.props.disabled; },
          async onClick() {
            await operators.dispatch('view.toggleFullscreen', undefined, { source: 'session' });
          }
        }
      },
      recorder: guards.recorder,
      /** Palm rejection settings, remembered on this device; see `PalmRejectionControls`. */
      palmSettings: guards.palmSettings,
      /** Whether the browser reports the pen hovering; drives palm rejection without hover and `freshTab`. */
      penHover: guards.penHover,
      /** Touches on the pen hand's side of the pen being ignored; see `PalmRejectionDebug`. */
      palm: guards.palm,
      /** Moving the drawing to a new tab once Chrome loses the pen hover; see `SessionNotices`. */
      freshTab: guards.freshTab,
      /** Paint inside the Android shell app: forwarded pen hover, back handling and native calls. */
      nativeShell: guards.nativeShell,
      /**
       * The floating windows the editor can open: the mixing palette, the pen settings and the pen pressure
       * calibration; see `SessionWindows`.
       */
      windows,
      /**
       * This device's pen pressure curve, remembered on this device: `canvasInput` maps every pen sample through it
       * before every stroke processor.
       */
      pressureCalibration,
      /** The pen's raw pressure on the canvases where the curve is edited, such as the brush studio's drawing pad. */
      penPressure,
      restoreRenderer,
      /** When the page may reload by itself, and how the drawing goes on after it; see `ReloadGuard`. */
      reload
    },
    /** The saved drawing, its engine connection, and the tools that inspect document state. */
    document: {
      ...documentControls(engine, documentFeatures, operators),
      /** Supplies layer pixel previews while a layer panel subscribes. */
      layerThumbnails,
      dropped,
      /** The framed picture in view that is being drawn over; see `createPictures`. */
      pictures: { opened: pictures.opened },
      hiddenLayer: toolset.hiddenLayer,
      /** The drawings of this device and the open one; absent for a host with one drawing. */
      gallery
    },
    /** The brush library, active tools, and shared color preferences. */
    tools: {
      ...toolControls(library, tools, brushSettings, toolset, operators),
      /** Remembers the Color panel's picker, harmony and gamut mask on this device. */
      colorWheel,
      /** Recent colors shared by the session's pickers and mixing palette. */
      recentColors,
      /** Persisted Coolorus preferences shared by every picker instance. */
      coolorus
    },
    /** Camera, modal previews, cursor and canvas gestures for the stage. */
    canvas: {
      ...canvasControls(camera, overlays, operators),
      /** Draws outlines, handles and guides over the drawing in the frames of the canvas; see `createCanvasMarks`. */
      marks,
      /** Position of the hovering or drawing pointer in canvas CSS pixels while it is over the canvas. */
      cursor,
      /** What the canvas shows for that pointer; see `canvasPointer`. */
      pointer,
      blockCursor: toolset.blockCursor,
      /** Builds calibrated canvas input with optional touch gesture overrides. */
      input: canvasInput,
      /** Whether a two- or three-finger tap can undo, redo or close a modal preview. */
      canTouchHistory,
      /** Dispatches touch Undo or Redo. The optional callback runs when a history change commits. */
      touchHistory,
      visibleArea,
      boundsCorners
    },
    /** Dispatcher, property registry and shortcuts shared by all command sources. */
    commands: {
      ...commands,
      brushStudio: {
        ...brushStudioControls(brushSettings, brushCheckpoints, operators),
        /** The latest stroke on the drawing, following the edits of its brush; see `createStrokeRedraw`. */
        stroke: strokeRedraw
      }
    }
  };

  /**
   * Switches the execution mode after pending selection edits, uploads and brush commands. An engine that cannot
   * checkpoint is restarted in the other mode from the saved drawing.
   */
  function setWorkerEnabled(enabled: boolean) {
    const next = enabled ? 'worker' : 'main';
    if (!(engine.switchMode(next) || engine.restart(next))) {
      return false;
    }

    toolset.mixer.cancelPick();
    toolset.colorPicker.cancel();
    toolset.layerPicker.cancel();
    track.track(undefined, undefined);
    return true;
  }
}

/** A drawing session; see `createPaintSession`. */
export type PaintSession = ReturnType<typeof createPaintSession>;

/** Values that depend on host elements or are shared between input, error reporting, and the UI. */
function createHostRefs() {
  const [editor, setEditor] = createSignal<HTMLElement>();
  const [stage, setStage] = createSignal<HTMLElement>();
  const [canvas, setCanvas] = createSignal<HTMLCanvasElement>();

  return { editor, setEditor, stage, setStage, canvas, setCanvas };
}

function createSessionBrushes(onError: (error: PaintError) => void) {
  const storage = createBrushStorage({ onError });
  const library = createBrushLibrary({ storage, onError });
  const tools = createBrushTools({
    library, storage, onError: (message) => onError(brushError('storage', message)),
    // Another drawing of the gallery, a page that reloaded for an update and one that moved to a new tab are no new start.
    goesOn: opened || arrivedByUpdate() || arrivedByMove(),
    clear: (brush) => brush.engine?.id === 'abr' ? clearAbrBrush(brush) : clearRoundBrush(brush)
  });
  opened = true;
  return { library, tools };
}

/** This page had a session before. */
let opened = false;

function createSessionTrace(enabled: boolean | undefined) {
  const trace = paintDebugEnabled && enabled ? createPaintTrace(500, import.meta.env.DEV) : undefined;
  if (trace) {
    onCleanup(capturePaintErrors(window, trace.recordPageError));
  }
  return trace;
}
