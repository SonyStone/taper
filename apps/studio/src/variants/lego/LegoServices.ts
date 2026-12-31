import type { PaintSymmetry } from '@taperpaint/core/symmetry';
import { createContext, createMemo, createSignal } from 'solid-js';
import { createOwnBrushes } from '../../features/brush';
import { type BrushPreset, createFavoritePresets, drawnResources, recentBrushes } from '../../features/brush-library';
import { hexToHsv, hexToWheel, type Hsv, hsvToHex, wheelToHex, type WheelColor } from '../../features/color';
import type { Frame } from '../../features/frames';
import type { Perspective } from '../../features/perspective';
import { dispatchPropertyWrite } from '../../features/operators';
import { path } from '../../features/properties';
import type { PaintSession } from '../../features/session';
import { createLegoOperators } from './legoOperators';
import type { Point, Span } from './board';
import {
  defaultAccent,
  defaultCorners,
  defaultLuminance,
  deviceCell,
  type LegoAccent,
  type LegoCorners
} from './options';
import type { CatalogTarget } from './PartsTray';
import type { WorkspaceControls } from './workspaces';

/**
 * Creates the LEGO capability facade once under the studio owner and registers LEGO host operators on
 * `session.commands.operators` (automatically unregistered when this owner disposes). Parts read and edit the
 * session's properties through its one registry (`properties`), whose handles are memos, so an unrelated brush change
 * stops at them; the other groups hold what no property covers: picker intent, presets, document state, tool modes
 * and workspace controls. Parts run user actions via `services.operators`.
 *
 * `openBrushSettings` is what the "Brush settings" part runs. `openPen` opens the brush panel on its Pen page, where
 * the pen's pressure lives, with the calibration steps started when `measure`. `options` are the editor's own options,
 * which the "Menu" part opens (see `PartsTray`): the grid's cell in use, choosing one, opening the sheet, and the
 * workspaces the Workspace part switches between, absent where the host keeps a single board.
 */
export function createLegoServices(
  session: LegoSession,
  openBrushSettings: () => void = () => {},
  openPen: (measure: boolean) => void = () => {},
  options: {
    cell: () => number;
    setCell: (cell: number) => void;
    luminance?: () => number;
    setLuminance?: (luminance: number) => void;
    accent?: () => LegoAccent;
    setAccent?: (accent: LegoAccent) => void;
    corners?: () => LegoCorners;
    setCorners?: (corners: LegoCorners) => void;
    open: () => void;
    openCatalog?: (target: CatalogTarget) => void;
    editLayout?: () => void;
    exitEdit?: () => void;
    /** Where over the drawing the open pen menu was called, in CSS pixels of the canvas; reactive. */
    penPoint?: () => Point | undefined;
    togglePenMenu?: () => void;
    /** Shows the gallery; absent without one. */
    openGallery?: () => void;
    workspaces?: WorkspaceControls;
    /** Whether a part of `kind` already lies on the current board; reactive. */
    onBoard?: (kind: string) => boolean;
    /** Places a new part of `kind` (and optional `span`, defaulting to its catalog span) on a free spot on the board. */
    placePart?: (kind: string, span?: Span) => void;
    /** Puts a part of `kind` on the board, or takes it off again. */
    togglePart?: (kind: string) => void;
    /** The frames whose handles lie over the drawing, by id; reactive. */
    adjustingFrames?: () => readonly string[];
    /** Shows handles over the drawing for changing a frame's rectangle or moving several, or puts them away. */
    adjustFrames?: (ids: readonly string[]) => void;
    /** Whether the handles of the perspective guide's points lie over the drawing; reactive. */
    adjustingPerspective?: () => boolean;
    /** Shows those handles, or puts them away. */
    adjustPerspective?: (on: boolean) => void;
  } = {
    cell: deviceCell,
    setCell: () => {},
    luminance: () => defaultLuminance,
    setLuminance: () => {},
    accent: () => defaultAccent,
    setAccent: () => {},
    corners: () => defaultCorners,
    setCorners: () => {},
    open: () => {},
    openCatalog: () => {},
    editLayout: () => {},
    exitEdit: () => {}
  }
) {
  const { operators, properties } = session.commands;
  const { brushTools, library } = session.tools;
  operators.register(
    createLegoOperators({
      openBrushSettings,
      openPen,
      openOptions: options.open,
      openCatalog: options.openCatalog ?? (() => {}),
      editLayout: options.editLayout ?? (() => {}),
      exitEdit: options.exitEdit ?? (() => {}),
      toggleZen: options.workspaces?.toggleZen,
      togglePenMenu: options.togglePenMenu,
      openGallery: options.openGallery,
      setCell: options.setCell,
      setLuminance: options.setLuminance,
      setAccent: options.setAccent,
      setCorners: options.setCorners,
      workspaces: options.workspaces
    })
  );

  const colorValue = properties.bind(path.color.value);
  const color = colorValue.read;
  const tool = createMemo(session.tools.tool);
  const preset = createMemo(brushTools.preset);
  const hsv = createColorIntent(color, hexToHsv, hsvToHex);
  const oklch = createColorIntent(color, hexToWheel, wheelToHex);

  const own = createOwnBrushes({
    library: {
      find: library.find,
      update: (id, patch) => {
        if (patch.name !== undefined) {
          void operators.dispatch('brush.managePreset', { action: 'rename', id, name: patch.name }, { source: 'part' });
        }
      }
    },
    tools: {
      currentSelection: brushTools.currentSelection,
      abandonPreset: (id) => {
        void operators.dispatch('brush.managePreset', { action: 'abandon', id }, { source: 'part' });
      },
      deletePreset: (id) => {
        void operators.dispatch('brush.managePreset', { action: 'delete', id }, { source: 'part' });
      }
    },
    choose: session.tools.usePreset,
    // The brush panel offers the undo as a notification, which knows how long it was there to be read.
    delay: 'offered'
  });
  const favorites = createFavoritePresets();
  const thumbnails = session.document.layerThumbnails;

  return {
    /** Session and LEGO-host operator dispatcher for part actions. */
    operators,
    /** The session's one property registry: the brush, color, view, symmetry, pen, brush setting and layer properties. */
    properties,
    /**
     * The pickers' own state beside the `color.value` property: the HSV and OKLCH intent they keep across black and
     * white where hex has no hue or chroma, recent colors, and wheel preferences.
     */
    color: {
      hsv,
      recent: session.tools.recentColors,
      /** The color shown at a point of the canvas, in CSS pixels; see `createCanvasColorPicker`. */
      at: session.tools.colorPicker.sampleAt,
      /** The next canvas contact picks a color. */
      picking: session.tools.colorPicker.armed,
      coolorus: session.tools.coolorus,
      oklch: {
        wheel: oklch.read,
        setIntent: oklch.setIntent,
        /** Preserves OKLCH hue/chroma intent across black/white while writing the `color.value` property. */
        edit(next: WheelColor) {
          oklch.setIntent(next);
          void dispatchPropertyWrite(operators, colorValue, wheelToHex(next), 'part');
        },
        ...session.tools.colorWheel
      }
    },
    /** Brush presets, drawn stroke previews, recent history, and user-brush management. */
    presets: {
      /** The brushes that can be chosen: the library's, less those being deleted. */
      all: (): readonly BrushPreset[] => {
        const deleting = own.deleting();
        return deleting.size ? library.presets().filter(({ id }) => !deleting.has(id)) : library.presets();
      },
      /** The library's brushes, those being deleted included, as the brush library lists them. */
      listed: library.presets,
      /** A preset's images for its sample as it draws now, the images of its edit in the studio included. */
      resources: (entry: BrushPreset) => drawnResources(library, brushTools.editedResources, entry),
      /** `preset` as it draws now, with its changes and its edit in the studio; see `asDrawn`. Reactive. */
      drawn: brushTools.asDrawn,
      /** Whether preset `id` differs from its saved state; reactive. */
      modified: brushTools.modified,
      recent: () => [preset(), ...session.tools.recentPresets.recent(7)],
      /** The brushes that paint used before the one in use, the latest first. */
      recentBrushes: () => recentBrushes(session.tools.recentPresets, library),
      /** The user's starred brushes. */
      favorites,
      /** Renaming and undoable deleting of the user's own brushes; see `createOwnBrushes`. */
      own
    },
    /** Document readiness, undo/redo availability, layer tree state, mask view, and layer thumbnails. */
    document: {
      ready: session.document.ready,
      canUndo: () => session.document.ready() && session.document.engine.state().canUndo,
      canRedo: () => session.document.ready() && session.document.engine.state().canRedo,
      state: session.document.engine.state,
      maskView: session.document.engine.maskView,
      /** What is left of painting changed strokes in full, and on which layers; undefined while nothing is rough. */
      refining: session.document.engine.refining,
      /** Asks for layer images of `cssSize` while the returned release is not called; see `createLayerThumbnails`. */
      wantThumbnails: (cssSize?: number) => thumbnails?.want(cssSize) ?? (() => {}),
      thumbnail: (id: string) => thumbnails?.thumbnail(id)?.src,
      /** The layers painted at a point of the canvas, in CSS pixels, topmost first; see `PaintEngine.layersAt`. */
      layersAt: session.tools.layerPicker.find,
      /** The shapes selected on the canvas, bottom to top; none while a tool for something else is chosen. */
      chosenShapes: session.tools.shapes.chosen,
      /** The layers and folders chosen together, in a list of them or on the canvas; `layer.choose` changes them. */
      chosenLayers: session.tools.chosenLayers.ids,
      /** Small pictures of the drawing with a layer in other blend modes; see `PaintEngine.blendPictures`. */
      blendPictures: session.document.engine.blendPictures,
      /** Whether symmetry and frames can change: document commands are accepted. */
      canUpdateFeatures: session.document.canUpdateSymmetry,
      /** The document's symmetry, whether the tool in use follows it, and the view's center, where axes can go. */
      symmetry: {
        settings: session.document.symmetry.symmetry,
        followed: session.tools.supportsSymmetry,
        viewCenter: session.canvas.camera.camera
      },
      /** The document's perspective guide; edits run through `perspective.configure` and its siblings. */
      perspective: session.document.perspective.perspective,
      /** The document's frames; edits run through `frame.edit`. */
      frames: {
        all: session.document.frames.frames,
        active: session.document.frames.activeFrame,
        /** Those chosen to be changed together. */
        chosen: session.document.frames.chosen,
        linkTo: session.document.frames.linkTo
      }
    },
    /** Active tool, eraser mode, QuickShape, transform modal state, and live pen pressure probes. */
    tools: {
      current: tool,
      /** Why a tool does nothing on the active layer, if that is so. */
      refusal: session.tools.toolRefusal,
      preset,
      brush: brushTools.brush,
      /** The tool in use paints with a brush whose size can change now. */
      sizable: () => session.tools.paintsWithBrush() && session.tools.canChangeBrush() && !session.canvas.blockCursor(),
      /** The brush paints with the clear color, erasing with its own tip; `canClear` tells whether it can. */
      paintsClear: brushTools.paintsClear,
      canClear: brushTools.canClear,
      /** The next canvas contact picks a layer; see `createLayerPicker`. */
      pickingLayer: session.tools.layerPicker.armed,
      quickShape: createMemo(() => session.tools.quickShape.settings().enabled),
      /** The box of a transform is there; a layer that a drag carries has none. */
      transforming: () => session.canvas.transform.active() && !session.canvas.transform.carried(),
      /** Live pen pressure telemetry beside the `pen.pressureCurve` property. */
      pen: {
        calibrated: () => !!session.host.pressureCalibration.calibration(),
        marker: session.host.penPressure.marker,
        measured: session.host.penPressure.measured
      }
    },
    /** Floating window state, grid cell size, interface appearance, and board workspace controls. */
    workspace: {
      isWindowOpen: session.host.windows.isOpen,
      cell: options.cell,
      luminance: options.luminance ?? (() => defaultLuminance),
      accent: options.accent ?? (() => defaultAccent),
      corners: options.corners ?? (() => defaultCorners),
      /** Whether the Zen workspace is shown. */
      zen: () => options.workspaces?.active() === 'zen',
      penPoint: options.penPoint ?? (() => undefined),
      /** Lends the brush for as long as a button is held; see `createToolLoan`. */
      borrowTool: (drawing?: PointerEvent) => session.commands.borrowTool?.(drawing),
      workspaces: options.workspaces,
      onBoard: options.onBoard,
      placePart: options.placePart,
      togglePart: options.togglePart,
      adjustingFrames: options.adjustingFrames ?? (() => []),
      adjustFrames: options.adjustFrames ?? (() => {}),
      adjustingPerspective: options.adjustingPerspective ?? (() => false),
      adjustPerspective: options.adjustPerspective ?? (() => {})
    }
  };
}

/**
 * The subsystems of a drawing session (`PaintSession`) the LEGO facade reads: host windows and pen telemetry, document
 * engine and thumbnails, tools/presets/color preferences, transform state, and the command/property registry.
 */
export type LegoSession = {
  host: {
    windows: Pick<PaintSession['host']['windows'], 'isOpen'>;
    pressureCalibration: Pick<PaintSession['host']['pressureCalibration'], 'calibration'>;
    penPressure: Pick<PaintSession['host']['penPressure'], 'marker' | 'measured'>;
  };
  document: Pick<PaintSession['document'], 'ready' | 'canUpdateSymmetry'> & {
    symmetry: { symmetry: () => PaintSymmetry };
    perspective: { perspective: () => Perspective };
    frames: {
      frames: () => readonly Frame[];
      chosen: () => readonly Frame[];
      activeFrame: () => Frame | undefined;
      linkTo: (id: string) => string;
    };
    engine: Pick<PaintSession['document']['engine'], 'state' | 'maskView' | 'refining'> &
      /** Without it blend modes show samples. */
      Partial<Pick<PaintSession['document']['engine'], 'blendPictures'>>;
    /** Layer images for the layer parts; without it they show none. */
    layerThumbnails?: Pick<PaintSession['document']['layerThumbnails'], 'want' | 'thumbnail'>;
  };
  tools: Pick<
    PaintSession['tools'],
    | 'tool'
    | 'usePreset'
    | 'recentColors'
    | 'coolorus'
    | 'colorWheel'
    | 'supportsSymmetry'
    | 'paintsWithBrush'
    | 'canChangeBrush'
    | 'toolRefusal'
  > & {
    brushTools: Pick<
      PaintSession['tools']['brushTools'],
      'brush' | 'preset' | 'currentSelection' | 'canClear' | 'paintsClear' | 'editedResources' | 'asDrawn' | 'modified'
    >;
    library: Pick<PaintSession['tools']['library'], 'presets' | 'resources' | 'find'>;
    quickShape: Pick<PaintSession['tools']['quickShape'], 'settings'>;
    layerPicker: Pick<PaintSession['tools']['layerPicker'], 'armed' | 'find'>;
    shapes: Pick<PaintSession['tools']['shapes'], 'chosen'>;
    chosenLayers: { ids: () => readonly string[] };
    colorPicker: Pick<PaintSession['tools']['colorPicker'], 'armed' | 'sampleAt'>;
    recentPresets: Pick<PaintSession['tools']['recentPresets'], 'recent'>;
  };
  canvas: Pick<PaintSession['canvas'], 'blockCursor'> & {
    camera: { camera: () => Point };
    transform: Pick<PaintSession['canvas']['transform'], 'active' | 'carried'>;
  };
  commands: Pick<PaintSession['commands'], 'operators' | 'properties'> &
    /** Without it a held Pen menu button lends no tool. */
    Partial<Pick<PaintSession['commands'], 'borrowTool'>>;
};

/** The inferred capabilities keep their contracts tied to the session and feature factories. */
export type LegoServices = ReturnType<typeof createLegoServices>;

/** One studio scope. Only PartFrame, StudioSettingRow and definition bindings read this context. */
export const LegoServicesContext = createContext<LegoServices>();

/** Keeps picker coordinates across black/white where hex loses hue or chroma, updating when hex diverges. */
function createColorIntent<Coordinates>(
  color: () => string,
  fromHex: (hex: string, previous?: Coordinates) => Coordinates,
  toHex: (coordinates: Coordinates) => string
) {
  const [intent, setIntent] = createSignal<Coordinates>();
  const read = createMemo<Coordinates>((previous) => {
    const requested = intent();
    const hex = color();
    const kept = requested && toHex(requested) === hex ? requested : previous;
    return kept && toHex(kept) === hex ? kept : fromHex(hex, kept);
  });
  return { read, setIntent };
}
