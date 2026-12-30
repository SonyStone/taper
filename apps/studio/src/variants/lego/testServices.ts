import { documentOperations, type DocumentOperation, type OperationSettlement } from '@taperpaint/core/operations/document';
import type { BrushResource } from '@taperpaint/abr-paint/resources';
import type { Brush } from '@taperpaint/core/brush';
import { defaultBrush } from '@taperpaint/core/brush';
import { createDocument, type LayerAction } from '@taperpaint/core/document';
import { isIdentityPressureCurve, type PressureCurve } from '@taperpaint/core/pressureCurve';
import { defaultPerspective, type Perspective } from '../../features/perspective';
import { defaultPaintSymmetry, type PaintSymmetry } from '@taperpaint/core/symmetry';
import { errorMessage } from '@taperpaint/solid-gpu/errors';
import { ok } from 'neverthrow';
import { createMemo, createSignal, untrack, type Accessor, type Setter } from 'solid-js';
import { vi } from 'vitest';
import { z } from 'zod';
import { createBrushFieldWrites, createBrushSettingsEditor, type createBrushTools } from '../../features/brush';
import { createBrushLibrary } from '../../features/brush-library';
import { createRecentColors } from '../../features/color';
import { createColorWheelSettings } from '../../features/color-wheel';
import { createCoolorusSettings } from '../../features/coolorus-wheel';
import { createDeveloperSettings } from '../../features/developer';
import {
  createOperatorDispatcher,
  createOperatorRegistry,
  createPaintOperators,
  defineOperator,
  type PaintOperatorSession
} from '../../features/operators';
import { createPaintProperties } from '../../features/properties';
import { engineError } from '../../shared/errors';
import type { FileCommandSet } from './FileMenu';
import { defaultCell } from './grid';
import { createLegoServices } from './LegoServices';
import {
  defaultAccent,
  defaultCorners,
  defaultLuminance,
  type LegoAccent,
  type LegoCorners
} from './options';

/** Spy file commands for mounting `PartsTray` or `BoardView` without a session; `ready` follows `ready`. */
export function createTestFileCommands(ready: () => boolean = () => true) {
  return {
    get ready() {
      return ready();
    },
    import: vi.fn(),
    download: vi.fn(),
    png: vi.fn(),
    psd: vi.fn(),
    place: vi.fn()
  } satisfies FileCommandSet;
}

/**
 * LEGO services for frame and definition tests, made by the real `createLegoServices` over a session-shaped fake: a
 * brush signal instead of brush tools, spies for the session commands, and the real operator dispatcher, operator
 * set, property registry and brush settings editor bound to them. Preset I/O operators are spies, as the fake has no
 * preset library. Observe dispatches with `services.operators.observe`.
 *
 * A few services stay spies where tests assert calls and a fake library cannot run the real thing: the own-brush
 * commands and the layer images.
 */
export function createTestServices() {
  const [brush, setBrush] = createSignal({ ...defaultBrush(), color: '#ff0000' });
  const recentColors = createRecentColors();
  const errors = vi.fn();
  const [penCurve, setPenCurve] = createSignal<PressureCurve>();
  const [gridCell, setGridCell] = createSignal(defaultCell);
  const [luminance, setLuminanceSignal] = createSignal(defaultLuminance);
  const [accent, setAccentSignal] = createSignal<LegoAccent>(defaultAccent);
  const [corners, setCornersSignal] = createSignal<LegoCorners>(defaultCorners);
  const [view, setView] = createSignal({ zoom: 1, angle: 0, mirrored: false });
  const [perspective, setPerspective] = createSignal<Perspective>(defaultPerspective());
  const guide = {
    perspective,
    toggle: () => {
      const { points, on, snap } = perspective();
      setPerspective({ on: !on, snap, points: points.length ? points : [{ x: 0, y: 0 }] });
      return true;
    },
    setCount: vi.fn(() => true),
    update: (settings: Perspective) => {
      setPerspective(settings);
      return true;
    }
  };
  const [symmetryMode, setSymmetryModeSignal] = createSignal<PaintSymmetry['mode']>('off');
  const [canUndo, setCanUndo] = createSignal(true);
  const [canRedo, setCanRedo] = createSignal(true);
  const [layerState, setLayerState] = createSignal(createDocument().state());
  const engineState = createMemo(() => ({ ...layerState(), canUndo: canUndo(), canRedo: canRedo() }));
  const ready = createMemo(() => true);
  const off = createMemo(() => false);
  const quickShape = createMemo(() => ({ enabled: true, delay: 500 }));
  // The calibration the pen curve stands for; only its curve is read.
  const calibration = createMemo(() => {
    const curve = penCurve();
    return curve && { curve, date: '', userAgent: '' };
  });

  const spies = {
    setColor: vi.fn((color: string) => setBrush((current) => ({ ...current, color }))),
    restoreColor: vi.fn((color: string) => setBrush((current) => ({ ...current, color }))),
    swapColors: vi.fn(),
    resetColors: vi.fn(),
    updateBrush: vi.fn((patch: Partial<Brush>) => setBrush((current) => ({ ...current, ...patch }))),
    toggleTool: vi.fn(() => true),
    setClear: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    symmetryToggle: vi.fn(),
    symmetrySetMode: vi.fn((mode: PaintSymmetry['mode']) => setSymmetryModeSignal(mode)),
    quickShapeToggle: vi.fn(),
    pickLayer: vi.fn(),
    windowToggle: vi.fn(),
    openBrushSettings: vi.fn(),
    openPen: vi.fn(),
    openOptions: vi.fn(),
    openCatalog: vi.fn(),
    editLayout: vi.fn(),
    exitEdit: vi.fn(),
    setCell: vi.fn((cell: number) => setGridCell(cell)),
    setLuminance: vi.fn((value: number) => setLuminanceSignal(value)),
    setAccent: vi.fn((value: LegoAccent) => setAccentSignal(value)),
    setCorners: vi.fn((value: LegoCorners) => setCornersSignal(value)),
    saveCurve: vi.fn((curve: PressureCurve) => setPenCurve(isIdentityPressureCurve(curve) ? undefined : curve)),
    resetCurve: vi.fn(() => setPenCurve(undefined)),
    importBrushFile: vi.fn<(file: File) => Promise<void>>().mockResolvedValue(undefined),
    exportBrushFile: vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined),
    usePreset: vi.fn(),
    choosePreset: vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined),
    toggleTransform: vi.fn(),
    layerAction: vi.fn<(action: LayerAction) => void>(),
    blending: vi.fn<(linear: boolean) => void>(),
    maskOverlay: vi.fn<(enabled: boolean) => void>(),
    maskPaint: vi.fn<(paint: 'reveal' | 'hide') => void>(),
    fileImport: vi.fn<(file: Blob) => void>(),
    fileDownload: vi.fn(),
    filePng: vi.fn(),
    filePsd: vi.fn(),
    filePlace: vi.fn<(file: File) => void>(),
    resetZoom: vi.fn(() => setView((current) => ({ ...current, zoom: 1 }))),
    resetRotation: vi.fn(() => setView((current) => ({ ...current, angle: 0 }))),
    fullscreenToggle: vi.fn(async () => {})
  };

  const library = createBrushLibrary({});
  const brushSettings = createBrushEditor(brush, setBrush);

  async function operate(operation: DocumentOperation): Promise<OperationSettlement> {
    switch (operation.id) {
      case documentOperations.undo.id:
        spies.undo();
        return canUndo() ? { status: 'committed' } : { status: 'noop', reason: 'Nothing to undo.' };
      case documentOperations.redo.id: spies.redo(); break;
      case documentOperations.import.id:
        if ('file' in operation.params) {
          spies.fileImport(operation.params.file);
        }
        break;
      case documentOperations.maskOverlay.id: spies.maskOverlay(operation.params.enabled); break;
      case documentOperations.maskPaint.id: spies.maskPaint(operation.params.paint); break;
      case documentOperations.blending.id: spies.blending(operation.params.linear); break;
      case documentOperations.download.id: spies.fileDownload(); break;
      case documentOperations.png.id: spies.filePng(); break;
      case documentOperations.psd.id: spies.filePsd(); break;
      case documentOperations.layer.id:
      case documentOperations.opacity.id: {
        const action: LayerAction = operation.id === documentOperations.layer.id
          ? operation.params
          : { type: 'update', id: operation.params.id, patch: { opacity: operation.params.opacity } };
        if ('id' in action && !engineState().nodes.some(({ id }) => id === action.id)) {
          return { status: 'refused', code: 'missing-target', reason: `Layer ${action.id} does not exist.` };
        }

        spies.layerAction(action);
        break;
      }
    }

    return { status: 'committed' };
  }

  const context = {
    brushSettings,
    ready,
    tool: () => 'brush' as const,
    tools: {
      brush,
      updateBrush: (patch: Partial<Brush>) => {
        if ('color' in patch && patch.color !== undefined && Object.keys(patch).length === 1) {
          spies.restoreColor(patch.color);
          return;
        }

        spies.updateBrush(patch);
      },
      scaleSize: vi.fn(),
      preset: () => '',
      resetPreset: vi.fn(),
      savePreset: vi.fn(),
      savePresetAs: vi.fn(),
      deletePreset: vi.fn(),
      deletePresets: vi.fn(),
      abandonPreset: vi.fn(),
      setSharedSize: vi.fn(),
      swapColors: () => spies.swapColors(),
      resetColors: () => spies.resetColors(),
      canClear: ready
    },
    engine: { state: engineState, canEdit: ready },
    selection: {
      drawing: off,
      selected: off,
      selectAll: vi.fn(),
      clear: vi.fn(),
      invert: vi.fn(),
      finish: vi.fn(),
      feather: vi.fn(),
      cancel: vi.fn(),
      setTool: vi.fn(),
      setMode: vi.fn(),
      updateWand: vi.fn()
    },
    camera: {
      camera: () => ({ x: 0, y: 0, ...view() }),
      zoomBy: vi.fn(),
      resetZoom: () => spies.resetZoom(),
      resetRotation: () => spies.resetRotation(),
      toggleMirror: () => setView((current) => ({ ...current, mirrored: !current.mirrored })),
      reset: vi.fn(),
      navigate: vi.fn(),
      present: vi.fn()
    },
    symmetry: {
      symmetry: () => ({ ...defaultPaintSymmetry(), mode: symmetryMode() }),
      setMode: (mode: PaintSymmetry['mode'], _center, send) => {
        spies.symmetrySetMode(mode);
        send?.({ type: 'feature', feature: 'symmetry', command: { ...defaultPaintSymmetry(), mode } });
        return true;
      },
      toggle: (_center, send) => {
        spies.symmetryToggle();
        send?.({ type: 'feature', feature: 'symmetry', command: defaultPaintSymmetry() });
        return true;
      },
      update: vi.fn()
    },
    perspective: guide,
    frames: { canUpdate: ready, add: vi.fn(), activate: vi.fn(), rename: vi.fn(), resize: vi.fn(), move: vi.fn(), clip: vi.fn(), remove: vi.fn(), goTo: vi.fn(), choose: vi.fn(), moveAll: vi.fn(), clipAll: vi.fn(), removeAll: vi.fn(), arrange: vi.fn(), activeFrame: () => undefined },
    drawingFolder: { supported: false, save: vi.fn(), open: vi.fn(), unlink: vi.fn(), allow: vi.fn() },
    canUpdateSymmetry: () => true,
    mixer: { cancelPick: vi.fn(), command: vi.fn(), pick: vi.fn(), available: off },
    colorPicker: { cancel: vi.fn(), arm: vi.fn(), settings: { update: vi.fn() } },
    layerPicker: { cancel: vi.fn(), toggle: () => spies.pickLayer() },
    fill: { update: vi.fn() },
    gradient: { fillSelection: vi.fn(), update: vi.fn() },
    shapes: {
      active: off, pick: vi.fn(), update: vi.fn(), chosen: () => [], remove: vi.fn(), duplicate: vi.fn(), deselect: vi.fn(), combine: vi.fn(),
      canOrder: () => false, order: vi.fn(), align: vi.fn(), canTurnBox: () => false, turnBox: vi.fn(), setSeveral: vi.fn(), canOutline: () => false, outline: vi.fn()
    },
    strokeBrushes: { use: vi.fn() },
    lineArt: { canMake: () => false, make: vi.fn(), find: () => undefined, use: vi.fn(), remove: vi.fn() },
    trace: { view: () => undefined, canStart: () => false, start: vi.fn(), update: vi.fn(), finish: vi.fn(), release: vi.fn() },
    twoLines: { view: () => undefined, start: vi.fn(), setKeepsSize: vi.fn(), back: vi.fn(), release: vi.fn() },
    bend: { view: () => undefined, start: vi.fn(), setGrid: vi.fn(), finish: vi.fn(), release: vi.fn() },
    parallel: { view: () => undefined, start: vi.fn(), update: vi.fn(), finish: vi.fn(), release: vi.fn() },
    pencil: { setCuts: vi.fn() },
    reshape: { setKind: vi.fn() },
    shapeGradient: {
      works: () => false, kind: () => undefined, picked: () => undefined, canRemove: () => false, setPart: vi.fn(), setKind: vi.fn(),
      reverse: vi.fn(), setStop: vi.fn(), remove: vi.fn(), release: vi.fn()
    },
    lineWidth: {
      works: () => false, picked: () => undefined, setOneSided: vi.fn(), setWidth: vi.fn(), remove: vi.fn(), release: vi.fn(), shape: vi.fn()
    },
    pen: {
      view: () => undefined, picked: () => undefined, drawing: () => false, cleaning: () => undefined,
      setKind: vi.fn(), setSlides: vi.fn(), corner: vi.fn(), remove: vi.fn(), clean: vi.fn(), setCleanBrush: vi.fn(), finish: vi.fn(), release: vi.fn()
    },
    text: { style: vi.fn(), line: () => undefined, setLine: vi.fn(), leaveLine: vi.fn(), lineOffer: () => undefined, takeLine: vi.fn() },
    runEdit: vi.fn(async () => ({ status: 'committed' as const })),
    textFiles: { place: vi.fn() },
    svg: { place: vi.fn(), canExport: () => false, export: vi.fn() },
    pictures: {
      open: vi.fn(async () => ({ status: 'committed' as const })),
      close: vi.fn(),
      opened: () => undefined,
      exported: () => undefined,
      copy: undefined,
      share: vi.fn(async () => undefined),
      canShare: () => false
    },
    placeImage: async (file: File) => {
      spies.filePlace(file);
      return { status: 'committed' };
    },
    transform: {
      setBox: vi.fn(), setSettings: vi.fn(), flip: vi.fn(), rotate: vi.fn(),
      distort: vi.fn(), warp: vi.fn(), warpGrid: vi.fn(),
      active: off, end: vi.fn(async () => undefined), stamp: vi.fn(async () => undefined), cancelAndWait: vi.fn(async () => undefined), reset: vi.fn() },
    localUndo: {
      open: () => false, apply: vi.fn(async () => undefined), cancelAndWait: vi.fn(async () => undefined),
      update: vi.fn(), setDepth: vi.fn()
    },
    fullscreen: {
      shown: true,
      isActive: () => false,
      props: { disabled: false, onClick: () => void spies.fullscreenToggle() }
    },
    recentColors,
    recentPresets: { recent: () => [] },
    windows: { toggle: (id: string) => spies.windowToggle(id), open: vi.fn(), close: vi.fn() },
    pressureCalibration: {
      calibration,
      save: (curve: PressureCurve) => spies.saveCurve(curve),
      reset: () => spies.resetCurve()
    },
    quickShape: {
      settings: quickShape,
      update: () => spies.quickShapeToggle(),
      cancel: vi.fn()
    },
    developer: createDeveloperSettings(),
    viewOptions: { update: vi.fn() },
    library,
    chooseTool: vi.fn(),
    chooseLocalUndo: vi.fn(),
    toggleTransform: async () => {
      spies.toggleTransform();
      return ok(undefined);
    },
    choosePreset: async (id: string) => {
      await spies.choosePreset(id);
      return ok(undefined);
    },
    usePreset: async (id: string) => {
      spies.usePreset(id);
      return ok(undefined);
    },
    loadColor: (color: string) => spies.setColor(color),
    setColor: (color: string) => spies.setColor(color),
    setClear: (on?: boolean) => spies.setClear(on),
    toggleTool: () => spies.toggleTool(),
    operate,
    selectionAction: async () => ({ status: 'noop', reason: 'No pixels selected.' }),
    selectionTool: () => undefined
  } satisfies PaintOperatorSession;

  // Preset I/O becomes spies, as the fake session has no preset library to read or write.
  const overridden = new Set(['brush.importFile', 'brush.exportFile', 'brush.choosePreset']);
  const operators = createOperatorDispatcher(
    context,
    createOperatorRegistry<PaintOperatorSession>([
      ...createPaintOperators().filter((op) => !overridden.has(op.id)),
      defineOperator<PaintOperatorSession, z.ZodObject<{ id: z.ZodString }>>({
        id: 'brush.choosePreset',
        label: 'Choose brush preset',
        category: 'brush',
        params: z.object({ id: z.string().min(1) }),
        run: (_s, { id }) => spies.choosePreset(id)
      }),
      defineOperator<PaintOperatorSession, z.ZodObject<{ file: z.ZodCustom<File> }>>({
        id: 'brush.importFile',
        label: 'Import brush file',
        category: 'brush',
        params: z.object({ file: z.instanceof(File) }),
        run: (_s, { file }) => spies.importBrushFile(file)
      }),
      defineOperator<PaintOperatorSession, z.ZodObject<{ id: z.ZodString }>>({
        id: 'brush.exportFile',
        label: 'Export brush file',
        category: 'brush',
        params: z.object({ id: z.string().min(1) }),
        run: (_s, { id }) => spies.exportBrushFile(id)
      })
    ]),
    { onError: (cause) => errors(engineError('failed', errorMessage(cause), cause)) }
  );

  const services = createLegoServices(
    {
      host: {
        windows: { isOpen: () => false },
        pressureCalibration: { calibration },
        penPressure: { marker: () => undefined, measured: () => [] }
      },
      document: {
        ready,
        canUpdateSymmetry: context.canUpdateSymmetry,
        symmetry: context.symmetry,
        perspective: context.perspective,
        frames: { frames: () => [], activeFrame: () => undefined, chosen: () => [], linkTo: (id: string) => id },
        engine: { state: engineState, maskView: createMemo(() => ({ overlay: false, paint: 'reveal' as const })), refining: createMemo(() => undefined) }
      },
      tools: {
        tool: context.tool,
        supportsSymmetry: ready,
        paintsWithBrush: ready,
        toolRefusal: () => undefined,
        canChangeBrush: ready,
        usePreset: context.usePreset,
        recentColors,
        coolorus: createCoolorusSettings(),
        colorWheel: createColorWheelSettings(),
        brushTools: {
          brush,
          preset: () => '',
          canClear: ready,
          paintsClear: off,
          editedResources: () => undefined,
          asDrawn: (preset) => preset,
          modified: () => false
        },
        library: { ...library, presets: () => [], resources: async () => ok([]) },
        quickShape: context.quickShape,
        layerPicker: { armed: off, find: async () => ok([]) },
        shapes: { chosen: () => [] },
        colorPicker: { armed: off, sampleAt: async () => ok({ color: null }) },
        recentPresets: { recent: () => [] }
      },
      canvas: {
        blockCursor: off,
        camera: context.camera,
        transform: context.transform
      },
      commands: {
        operators,
        properties: createPaintProperties(context, { state: layerState })
      }
    },
    () => spies.openBrushSettings(),
    (measure) => spies.openPen(measure),
    {
      cell: gridCell,
      setCell: (cell) => spies.setCell(cell),
      luminance,
      setLuminance: (value) => spies.setLuminance(value),
      accent,
      setAccent: (value) => spies.setAccent(value),
      corners,
      setCorners: (value) => spies.setCorners(value),
      open: () => spies.openOptions(),
      openCatalog: (target) => spies.openCatalog(target),
      editLayout: () => spies.editLayout(),
      exitEdit: () => spies.exitEdit()
    }
  );
  services.presets.recent = () => [];
  services.presets.own = { deleting: () => new Map(), rename: vi.fn(() => true), remove: vi.fn(() => true), undo: vi.fn() };
  services.document.wantThumbnails = vi.fn(services.document.wantThumbnails);
  services.document.thumbnail = vi.fn(services.document.thumbnail);

  return {
    services,
    spies,
    setBrush,
    brush,
    brushSettings,
    errors,
    setView,
    setSymmetryMode: setSymmetryModeSignal,
    setLayerState,
    setCanUndo,
    setCanRedo
  };
}

/**
 * The real brush settings editor over `brush`, as a session without presets has it: the brush's own document, with
 * document edits held for the one unnamed preset and published into `brush`.
 */
function createBrushEditor(brush: Accessor<Brush>, setBrush: Setter<Brush>) {
  const [edit, setEdit] = createSignal<ReturnType<ReturnType<typeof createBrushTools>['documentEdit']>>(undefined, {
    ownedWrite: true
  });
  const selection = { preset: '', generation: 0 };
  const tools = {
    preset: () => '',
    selection: () => selection,
    currentSelection: () => selection,
    currentBrush: () => untrack(brush),
    slotBrush: () => untrack(brush),
    owner: () => ({ slot: 'brush', preset: '' }),
    ownerStands: () => true,
    writes: createBrushFieldWrites(),
    documentText: () => edit()?.abrDocument,
    documentEdit: () => edit(),
    setDocumentEdit: (_id: string, abrDocument: string, engine: Brush['engine'], resources: readonly BrushResource[]) =>
      setEdit({ base: undefined, abrDocument, engine, resources }),
    restoreDocumentEdit: (_id: string, restored: ReturnType<ReturnType<typeof createBrushTools>['documentEdit']>) =>
      setEdit(restored),
    updateBrush: (patch: Partial<Brush>) => setBrush((current) => ({ ...current, ...patch }))
  };
  return createBrushSettingsEditor({
    tools,
    brush,
    library: { find: () => undefined },
    engine: { putResources: async () => ok(undefined) }
  } as unknown as Parameters<typeof createBrushSettingsEditor>[0]);
}
