import type { Point } from '@taperpaint/core/camera';
import { nodeShows } from '@taperpaint/core/document';
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import { moveShapeBy, shapeAt, type VectorShape } from '@taperpaint/core/vectorShapes';
import { createMemo, createSignal } from 'solid-js';
import { createStoredSettings } from '../../shared/createStoredSettings';
import { jsonSetting, settingsKeys } from '../../shared/settings/settingsStore';
import { dragShape, drawnShape, isLine, type ShapeHandle, type ShapeKind } from './shapeDrag';
import type { VectorCommand } from './vectorEdit';

/**
 * The UI half of the shape tool, whose engine half is `vectorEdit`: its settings, remembered on this device, the
 * selected shape, and the canvas drags. With a shape chosen in the settings a pen or mouse drag draws one, on the active
 * vector layer or on a new one, and selects it; a tap selects the shape under it, on any vector layer. A drag that
 * starts on the selected shape moves it, and with `select` chosen a drag takes hold of any shape. With `pen` chosen the
 * contacts are the pen's, see `createPen`. Touch keeps
 * navigating. Text among the shapes is changed as they are, but written by the text tool. Changes show at once and are kept, as one undo step, when the drag ends; a cancelled drag changes nothing.
 * Must be created within a Solid owner.
 */
export function createShapes(options: {
  /** A tool that works with shapes is active: this one, or the text tool. */
  active: () => boolean;
  /** Foreground and background colors, `#rrggbb`. */
  colors: () => { foreground: string; background: string };
  /** The vector layers that show, bottom to top. */
  layers: () => readonly VectorLayerView[];
  activeLayer: () => string;
  selectLayer: (id: string) => unknown;
  /** CSS pixels a document pixel takes on the screen. */
  scale: () => number;
  /** Whether a shape can be changed now: the engine accepts edits and no stroke or other edit runs. */
  canEdit: () => boolean;
  /** Changes the drawing, as one undo step. */
  commit: (command: VectorCommand) => Promise<OperationSettlement>;
  /** Shows a change that is not kept yet. */
  preview: (command: VectorCommand) => Promise<unknown>;
  /** Receives a tap on the shape that was selected already, which it may answer by opening it; true if it did. */
  press?: (held: PlacedShape, point: Point) => boolean;
  /** What a drag of a handle makes of a shape that has more to it than its size; undefined leaves it to `dragShape`. */
  reflow?: (shape: VectorShape, handle: ShapeHandle, start: Point, end: Point) => VectorShape | undefined;
}) {
  const { settings, current: currentSettings, update } = createStoredSettings<ShapeSettings>(entry);
  const [selection, setSelection] = createSignal<{ layerId: string; id: string }>();
  /** The selected shape as a change in progress has it, until the drawing has it too. */
  const [draft, setDraft] = createSignal<PlacedShape>();
  /** A shape being drawn, until it is on its layer. */
  const [drawing, setDrawing] = createSignal<VectorShape>();
  let contact: Contact | undefined;
  /** The latest change on its way into the drawing, which the next one starts from. */
  let kept: PlacedShape | undefined;
  /** A preview the engine has not shown yet, and the one to show after it. */
  let showing = false;
  let next: PlacedShape | undefined;

  const selected = createMemo((): PlacedShape | undefined => {
    return options.active() ? (draft() ?? stored()) : undefined;
  });

  return {
    settings,
    /** Changes what the tool draws next and remembers it. Choosing a shape to draw lets go of the selected one, whose points the pen takes. */
    update(patch: Partial<ShapeSettings>) {
      if (patch.kind !== undefined && patch.kind !== 'select' && patch.kind !== 'pen') {
        setSelection(undefined);
      }

      update(patch);
    },
    /** The selected shape of the active layer while the tool is active, as a change in progress shows it. */
    selected: () => selected()?.shape,
    /** A shape being drawn, to show over the canvas. */
    drawing,
    /** The colors, the line and the corners the bar shows: those of `shape`, the selected one, or of the next one drawn. */
    look: (shape = selected()?.shape): ShapeLook => {
      if (shape) {
        return {
          kind: isLine(shape) ? 'line' : shape.geometry.kind,
          fill: shape.fill, stroke: shape.stroke?.color, width: shape.stroke?.width ?? settings().width,
          radius: shape.geometry.kind === 'rect' ? (shape.geometry.radius ?? 0) : 0
        };
      }

      const { kind, width, radius } = settings();
      const { fill, stroke } = paint(kind === 'select' ? 'rect' : kind);
      return { kind, fill, stroke: stroke?.color, width, radius };
    },
    deselect: () => setSelection(undefined),
    /** Changes the look of the selected shape, and of the next one drawn. `keep` false only shows it. */
    style(patch: ShapeStyle, keep = true): Promise<OperationSettlement> | undefined {
      const at = held();
      if (keep && at?.shape.geometry.kind !== 'text') {
        const pen = currentSettings().kind === 'pen';
        update({
          ...(patch.fill !== undefined && { [pen ? 'penFilled' : 'filled']: patch.fill !== null }),
          ...(patch.stroke !== undefined && { [pen ? 'penStroked' : 'stroked']: patch.stroke !== null }),
          ...(patch.width !== undefined && { width: patch.width }),
          ...(patch.radius !== undefined && { radius: patch.radius })
        });
      }

      if (!at || !options.canEdit()) {
        return undefined;
      }

      const change = { ...at, shape: styledShape(at.shape, patch, currentSettings().width) };
      return keep ? put(change) : void show(change);
    },
    /** Drops what `style` or a drag shows without keeping it. */
    revert,
    /** The selected shape as the drawing has it, or is about to, for a change to start from. */
    held,
    /** The topmost shape under a point, those of the active layer first. */
    under: (point: Point) => shapeUnder(point, pressReach / options.scale()),
    /** The topmost shape other than text whose line or edge is under a point, those of the active layer first. */
    outlined: (point: Point) => shapeUnder(point, pressReach / options.scale(), true),
    /** What the next path of the pen is painted with. */
    nextPaint: () => paint('pen'),
    /** The shape called `id` as the drawing has it, or is about to, wherever it is. */
    find(id: string): PlacedShape | undefined {
      if (kept?.shape.id === id) {
        return kept;
      }

      for (const layer of options.layers()) {
        const shape = layer.shapes.find((shape) => shape.id === id);
        if (shape) {
          return { layerId: layer.id, shape };
        }
      }
    },
    /** Selects a shape and makes its layer active; resolves once that is so. */
    select,
    /** Shows a change of a shape without keeping it. */
    show,
    /** Keeps a change of a shape. */
    put,
    /** Shows a shape over the canvas that no layer has yet, or stops that. */
    draw: (shape: VectorShape | undefined) => setDrawing(shape),
    /** Puts a new shape on the active vector layer, or on a new one called `name`, and selects it. */
    add,
    /** Removes the selected shape, or the one given. */
    remove(at = held()): Promise<OperationSettlement> | undefined {
      return at && options.commit({ action: 'remove', layerId: at.layerId, ids: [at.shape.id] });
    },
    /** Puts a copy of the selected shape beside it, on top, and selects it. */
    duplicate(): Promise<OperationSettlement> | undefined {
      const at = held();
      const step = duplicateOffset / options.scale();
      return at && add({ ...moveShapeBy(at.shape, step, step), id: crypto.randomUUID() });
    },
    /** A drag of a handle of the selected shape, in document points; `done` keeps or drops the change. */
    dragHandle(handle: ShapeHandle, start: Point) {
      const at = held();
      if (!at || !options.canEdit()) {
        return undefined;
      }

      let change: PlacedShape | undefined;
      return {
        move(point: Point, even: boolean) {
          change = { ...at, shape: options.reflow?.(at.shape, handle, start, point) ?? dragShape(at.shape, handle, start, point, even) };
          show(change);
        },
        done(cancelled: boolean) {
          if (change) {
            void (cancelled ? revert() : put(change));
          }
        }
      };
    },
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'altKey' | 'pointerType'>) =>
        options.active() && !event.altKey && event.pointerType !== 'touch',
      run(point: Point) {
        contact = undefined;
        if (!options.canEdit()) {
          return;
        }

        const reach = pressReach / options.scale();
        const own = held();
        const again = !!own && !!shapeAt([own.shape], point, reach);
        const under = again ? own : currentSettings().kind === 'select' ? shapeUnder(point, reach) : undefined;
        if (under) {
          void select(under);
        }

        contact = { start: point, held: under, again, moved: false };
      },
      move(point: Point, { shiftKey }: { shiftKey: boolean }) {
        if (!contact) {
          return;
        }

        const { start, held: at } = contact;
        contact.moved ||= Math.hypot(point.x - start.x, point.y - start.y) * options.scale() > tapSlop;
        if (!contact.moved) {
          return;
        }

        const { kind } = currentSettings();
        if (at) {
          contact.change = { ...at, shape: moveShapeBy(at.shape, point.x - start.x, point.y - start.y) };
          show(contact.change);
        } else if (kind !== 'select' && kind !== 'pen') {
          contact.drawn = newShape(contact.drawn?.id ?? crypto.randomUUID(), kind, start, point, shiftKey);
          setDrawing(contact.drawn);
        }
      },
      end(cancelled: boolean) {
        const ended = contact;
        contact = undefined;
        if (!ended) {
          return;
        }

        if (ended.change) {
          void (cancelled ? revert() : put(ended.change));
          return;
        }

        if (ended.drawn) {
          void (cancelled ? setDrawing(undefined) : add(ended.drawn));
          return;
        }

        if (!cancelled && !ended.moved) {
          const under = shapeUnder(ended.start, pressReach / options.scale());
          if (ended.again && under?.shape.id === ended.held?.shape.id && options.press?.(under!, ended.start)) {
            return;
          }

          if (under) {
            void select(under);
          } else {
            setSelection(undefined);
          }
        }
      }
    }
  };

  /** The selected shape as the drawing has it. */
  function stored(): PlacedShape | undefined {
    const at = selection();
    const layer = at?.layerId === options.activeLayer() ? options.layers().find(({ id }) => id === at.layerId) : undefined;
    const shape = layer?.shapes.find(({ id }) => id === at!.id);
    return layer && shape && { layerId: layer.id, shape };
  }

  /** The selected shape that a change starts from, whatever is shown of it. */
  function held(): PlacedShape | undefined {
    return kept ?? stored();
  }

  /** The topmost shape under `point`, those of the active layer first. */
  function shapeUnder(point: Point, reach: number, edge = false): PlacedShape | undefined {
    const active = options.activeLayer();
    const layers = options.layers();
    for (const layer of [...layers.filter(({ id }) => id === active), ...layers.filter(({ id }) => id !== active).reverse()]) {
      const { shapes } = layer;
      const found = shapeAt(edge ? shapes.filter(({ geometry }) => geometry.kind !== 'text').map(hollow) : shapes, point, reach);
      if (found) {
        return { layerId: layer.id, shape: shapes.find(({ id }) => id === found.id)! };
      }
    }
  }

  async function select({ layerId, shape }: PlacedShape) {
    setSelection({ layerId, id: shape.id });
    if (layerId !== options.activeLayer()) {
      await options.selectLayer(layerId);
    }
  }

  /** What a new shape of `kind` is painted with: a filled one takes the second color for its line. */
  function paint(kind: ShapeKind | 'pen'): Pick<VectorShape, 'fill' | 'stroke'> {
    const { width, ...settings } = currentSettings();
    const [filled, stroked] = kind === 'pen' ? [settings.penFilled, settings.penStroked] : [settings.filled, settings.stroked];
    const { foreground, background } = options.colors();
    const fills = filled && kind !== 'line';
    return {
      ...(fills && { fill: foreground }),
      ...((stroked || !fills) && { stroke: { color: fills ? background : foreground, width } })
    };
  }

  function newShape(id: string, kind: ShapeKind, start: Point, end: Point, even: boolean): VectorShape {
    const { geometry, matrix } = drawnShape(kind, start, end, even);
    const { radius } = currentSettings();
    return {
      id, geometry: geometry.kind === 'rect' && radius ? { ...geometry, radius } : geometry, matrix, ...paint(kind)
    };
  }

  async function add(shape: VectorShape, name = 'Shapes') {
    const added = await options.commit({ action: 'add', shape, name });
    setDrawing((shown) => (shown?.id === shape.id ? undefined : shown));
    if (added.status === 'committed') {
      setSelection({ layerId: options.activeLayer(), id: shape.id });
    }

    return added;
  }

  /** Shows a change on the canvas: the outline at once, the pixels as fast as the engine draws them. */
  function show(change: PlacedShape) {
    setDraft(change);
    next = change;
    if (!showing) {
      void showNext();
    }
  }

  async function showNext() {
    showing = true;
    try {
      while (next) {
        const { layerId, shape } = next;
        next = undefined;
        await options.preview({ action: 'preview', layerId, shapes: [shape] });
      }
    } finally {
      showing = false;
    }
  }

  async function put(change: PlacedShape) {
    next = undefined;
    kept = change;
    setDraft(change);
    const settled = await options.commit({ action: 'put', layerId: change.layerId, shapes: [change.shape] });
    if (settled.status !== 'committed') {
      await options.preview({ action: 'cancel' });
    }

    if (kept === change) {
      kept = undefined;
    }

    // Another change may show by now.
    setDraft((shown) => (shown === change ? undefined : shown));
    return settled;
  }

  async function revert() {
    next = undefined;
    setDraft(undefined);
    await options.preview({ action: 'cancel' });
  }
}

/** The shape tool's state and canvas action. */
export type Shapes = ReturnType<typeof createShapes>;

/** A vector layer as the tool reads it from the engine's state. */
export type VectorLayerView = { id: string; shapes: readonly VectorShape[] };

/** The vector layers of an engine state that show, bottom to top. */
export function vectorLayersOf({ nodes }: {
  nodes: readonly { id: string; parentId?: string; visible: boolean; shapes?: readonly VectorShape[] }[];
}): VectorLayerView[] {
  return nodes.flatMap(({ id, shapes }) => (shapes && nodeShows(nodes, id) ? [{ id, shapes }] : []));
}

/** What the shape tool does and how the next shape looks. */
export type ShapeSettings = {
  /** What a drag draws; `select` draws nothing and takes hold of the shapes there are, `pen` works on their points. */
  kind: ShapeKind | 'select' | 'pen';
  filled: boolean;
  stroked: boolean;
  /** The same for what the pen draws, which is lines more often than areas. */
  penFilled: boolean;
  penStroked: boolean;
  /** Width of the line, in pixels of the drawing. */
  width: number;
  /** Radius of the corners of a rectangle, in pixels of the drawing. */
  radius: number;
};

/** What the tool's bar shows; see `look` of {@link createShapes}. */
export type ShapeLook = {
  kind: ShapeSettings['kind'] | 'path' | 'text';
  fill: string | undefined;
  stroke: string | undefined;
  width: number;
  radius: number;
};

/** A change of a shape's look; `null` takes its fill or its line away. */
export type ShapeStyle = { fill?: string | null; stroke?: string | null; width?: number; radius?: number };

/** What the tool can do, in the order the bar lists it. */
export const shapeKinds = ['select', 'pen', 'rect', 'ellipse', 'line'] as const satisfies readonly ShapeSettings['kind'][];

/** A shape and the layer it is on. */
export type PlacedShape = { layerId: string; shape: VectorShape };

/** A pen or mouse contact: on a shape it holds, which `again` says was selected before, or on the canvas where it draws one. */
type Contact = { start: Point; held: PlacedShape | undefined; again: boolean; moved: boolean; change?: PlacedShape; drawn?: VectorShape };

/** `shape` with `patch`; a line that comes back has `width`. */
export function styledShape({ fill, stroke, ...shape }: VectorShape, patch: ShapeStyle, width = defaultSettings.width): VectorShape {
  const nextFill = patch.fill === undefined ? fill : (patch.fill ?? undefined);
  const color = patch.stroke === undefined ? stroke?.color : (patch.stroke ?? undefined);
  const { geometry } = shape;
  return {
    ...shape,
    geometry: patch.radius !== undefined && geometry.kind === 'rect' ? { ...geometry, radius: patch.radius } : geometry,
    ...(nextFill && { fill: nextFill }),
    ...(color && { stroke: { color, width: patch.width ?? stroke?.width ?? width } })
  };
}

/** `shape` with only its edge to press. */
function hollow({ fill: _, ...shape }: VectorShape): VectorShape {
  return shape;
}

/** How far beside a shape a press still takes it, in CSS pixels. */
const pressReach = 6;
/** How far a contact moves before it is a drag, in CSS pixels. */
const tapSlop = 4;
/** How far from a shape its copy lies, in CSS pixels. */
const duplicateOffset = 16;

const defaultSettings: ShapeSettings = {
  kind: 'rect', filled: true, stroked: false, penFilled: false, penStroked: true, width: 8, radius: 0
};

/** Stored settings, with defaults for missing or invalid values. */
function readSettings(parsed: unknown): ShapeSettings {
  const stored = parsed as Partial<Record<keyof ShapeSettings, unknown>>;
  const length = (value: unknown, least: number, otherwise: number) =>
    typeof value === 'number' && value >= least && value <= maxLineWidth ? value : otherwise;
  const flag = (key: 'filled' | 'stroked' | 'penFilled' | 'penStroked') => {
    const value = stored[key];
    return typeof value === 'boolean' ? value : defaultSettings[key];
  };
  return {
    kind: shapeKinds.find((kind) => kind === stored.kind) ?? defaultSettings.kind,
    filled: flag('filled'),
    stroked: flag('stroked'),
    penFilled: flag('penFilled'),
    penStroked: flag('penStroked'),
    width: length(stored.width, 1, defaultSettings.width),
    radius: length(stored.radius, 0, defaultSettings.radius)
  };
}

/** The widest line and the roundest corner the bar offers. */
export const maxLineWidth = 1000;

const entry = jsonSetting(settingsKeys.prefs.shapes, defaultSettings, readSettings);
