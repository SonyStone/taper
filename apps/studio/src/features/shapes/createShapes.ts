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
 * starts on the selected shape moves it, and with `select` chosen a drag takes hold of any shape. Touch keeps
 * navigating. Changes show at once and are kept, as one undo step, when the drag ends; a cancelled drag changes nothing.
 * Must be created within a Solid owner.
 */
export function createShapes(options: {
  /** The shape tool is active. */
  active: () => boolean;
  /** Foreground and background colors, `#rrggbb`. */
  colors: () => { foreground: string; background: string };
  /** The vector layers that show, bottom to top. */
  layers: () => readonly VectorLayerView[];
  activeLayer: () => string;
  selectLayer: (id: string) => void;
  /** CSS pixels a document pixel takes on the screen. */
  scale: () => number;
  /** Whether a shape can be changed now: the engine accepts edits and no stroke or other edit runs. */
  canEdit: () => boolean;
  /** Changes the drawing, as one undo step. */
  commit: (command: VectorCommand) => Promise<OperationSettlement>;
  /** Shows a change that is not kept yet. */
  preview: (command: VectorCommand) => Promise<unknown>;
}) {
  const { settings, current: currentSettings, update } = createStoredSettings<ShapeSettings>(entry);
  const [selection, setSelection] = createSignal<{ layerId: string; id: string }>();
  /** The selected shape as a change in progress has it, until the drawing has it too. */
  const [draft, setDraft] = createSignal<Draft>();
  /** A shape being drawn, until it is on its layer. */
  const [drawing, setDrawing] = createSignal<VectorShape>();
  let contact: Contact | undefined;
  /** The latest change on its way into the drawing, which the next one starts from. */
  let kept: Draft | undefined;
  /** A preview the engine has not shown yet, and the one to show after it. */
  let showing = false;
  let next: Draft | undefined;

  const selected = createMemo((): Draft | undefined => {
    return options.active() ? (draft() ?? stored()) : undefined;
  });

  return {
    settings,
    /** Changes what the tool draws next and remembers it. Choosing a shape to draw lets go of the selected one. */
    update(patch: Partial<ShapeSettings>) {
      if (patch.kind !== undefined && patch.kind !== 'select') {
        setSelection(undefined);
      }

      update(patch);
    },
    /** The selected shape of the active layer while the tool is active, as a change in progress shows it. */
    selected: () => selected()?.shape,
    /** A shape being drawn, to show over the canvas. */
    drawing,
    /** The colors, the line and the corners the bar shows: those of the selected shape, or of the next one drawn. */
    look: (): ShapeLook => {
      const shape = selected()?.shape;
      if (shape) {
        return {
          kind: shape.geometry.kind === 'path' ? (isLine(shape) ? 'line' : 'path') : shape.geometry.kind,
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
      if (keep) {
        update({
          ...(patch.fill !== undefined && { filled: patch.fill !== null }),
          ...(patch.stroke !== undefined && { stroked: patch.stroke !== null }),
          ...(patch.width !== undefined && { width: patch.width }),
          ...(patch.radius !== undefined && { radius: patch.radius })
        });
      }

      const at = base();
      if (!at || !options.canEdit()) {
        return undefined;
      }

      const change = { ...at, shape: styled(at.shape, patch, currentSettings().width) };
      return keep ? put(change) : void show(change);
    },
    /** Drops what `style` or a drag shows without keeping it. */
    revert,
    /** Removes the selected shape. */
    remove(): Promise<OperationSettlement> | undefined {
      const at = base();
      return at && options.commit({ action: 'remove', layerId: at.layerId, ids: [at.shape.id] });
    },
    /** Puts a copy of the selected shape beside it, on top, and selects it. */
    duplicate(): Promise<OperationSettlement> | undefined {
      const at = base();
      const step = duplicateOffset / options.scale();
      return at && add({ ...moveShapeBy(at.shape, step, step), id: crypto.randomUUID() });
    },
    /** A drag of a handle of the selected shape, in document points; `done` keeps or drops the change. */
    dragHandle(handle: ShapeHandle, start: Point) {
      const at = base();
      if (!at || !options.canEdit()) {
        return undefined;
      }

      let change: Draft | undefined;
      return {
        move(point: Point, even: boolean) {
          change = { ...at, shape: dragShape(at.shape, handle, start, point, even) };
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
        const own = base();
        const held = own && shapeAt([own.shape], point, reach)
          ? own
          : currentSettings().kind === 'select' ? shapeUnder(point, reach) : undefined;
        if (held) {
          select(held);
        }

        contact = { start: point, held, moved: false };
      },
      move(point: Point, { shiftKey }: { shiftKey: boolean }) {
        if (!contact) {
          return;
        }

        const { start, held } = contact;
        contact.moved ||= Math.hypot(point.x - start.x, point.y - start.y) * options.scale() > tapSlop;
        if (!contact.moved) {
          return;
        }

        const { kind } = currentSettings();
        if (held) {
          contact.change = { ...held, shape: moveShapeBy(held.shape, point.x - start.x, point.y - start.y) };
          show(contact.change);
        } else if (kind !== 'select') {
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
          if (under) {
            select(under);
          } else {
            setSelection(undefined);
          }
        }
      }
    }
  };

  /** The selected shape as the drawing has it. */
  function stored(): Draft | undefined {
    const at = selection();
    const layer = at?.layerId === options.activeLayer() ? options.layers().find(({ id }) => id === at.layerId) : undefined;
    const shape = layer?.shapes.find(({ id }) => id === at!.id);
    return layer && shape && { layerId: layer.id, shape };
  }

  /** The selected shape that a change starts from, whatever is shown of it. */
  function base(): Draft | undefined {
    return kept ?? stored();
  }

  /** The topmost shape under `point`, those of the active layer first. */
  function shapeUnder(point: Point, reach: number): Draft | undefined {
    const active = options.activeLayer();
    const layers = options.layers();
    for (const layer of [...layers.filter(({ id }) => id === active), ...layers.filter(({ id }) => id !== active).reverse()]) {
      const shape = shapeAt(layer.shapes, point, reach);
      if (shape) {
        return { layerId: layer.id, shape };
      }
    }
  }

  function select({ layerId, shape }: Draft) {
    setSelection({ layerId, id: shape.id });
    if (layerId !== options.activeLayer()) {
      options.selectLayer(layerId);
    }
  }

  /** What a new shape of `kind` is painted with: a filled one takes the second color for its line. */
  function paint(kind: ShapeKind): Pick<VectorShape, 'fill' | 'stroke'> {
    const { filled, stroked, width } = currentSettings();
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

  async function add(shape: VectorShape) {
    const added = await options.commit({ action: 'add', shape, name: 'Shapes' });
    setDrawing((shown) => (shown?.id === shape.id ? undefined : shown));
    if (added.status === 'committed') {
      setSelection({ layerId: options.activeLayer(), id: shape.id });
    }

    return added;
  }

  /** Shows a change on the canvas: the outline at once, the pixels as fast as the engine draws them. */
  function show(change: Draft) {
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

  async function put(change: Draft) {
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
  /** What a drag draws; `select` draws nothing and takes hold of the shapes there are. */
  kind: ShapeKind | 'select';
  filled: boolean;
  stroked: boolean;
  /** Width of the line, in pixels of the drawing. */
  width: number;
  /** Radius of the corners of a rectangle, in pixels of the drawing. */
  radius: number;
};

/** What the tool's bar shows; see `look` of {@link createShapes}. */
export type ShapeLook = {
  kind: ShapeSettings['kind'] | 'path';
  fill: string | undefined;
  stroke: string | undefined;
  width: number;
  radius: number;
};

/** A change of a shape's look; `null` takes its fill or its line away. */
export type ShapeStyle = { fill?: string | null; stroke?: string | null; width?: number; radius?: number };

/** What the tool can do, in the order the bar lists it. */
export const shapeKinds = ['select', 'rect', 'ellipse', 'line'] as const satisfies readonly ShapeSettings['kind'][];

type Draft = { layerId: string; shape: VectorShape };

/** A pen or mouse contact: on a shape it holds, or on the canvas where it draws one. */
type Contact = { start: Point; held: Draft | undefined; moved: boolean; change?: Draft; drawn?: VectorShape };

/** `shape` with `patch`; a line that comes back has `width`. */
function styled({ fill, stroke, ...shape }: VectorShape, patch: ShapeStyle, width: number): VectorShape {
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

/** How far beside a shape a press still takes it, in CSS pixels. */
const pressReach = 6;
/** How far a contact moves before it is a drag, in CSS pixels. */
const tapSlop = 4;
/** How far from a shape its copy lies, in CSS pixels. */
const duplicateOffset = 16;

const defaultSettings: ShapeSettings = { kind: 'rect', filled: true, stroked: false, width: 8, radius: 0 };

/** Stored settings, with defaults for missing or invalid values. */
function readSettings(parsed: unknown): ShapeSettings {
  const stored = parsed as Partial<Record<keyof ShapeSettings, unknown>>;
  const length = (value: unknown, least: number, otherwise: number) =>
    typeof value === 'number' && value >= least && value <= maxLineWidth ? value : otherwise;
  return {
    kind: shapeKinds.find((kind) => kind === stored.kind) ?? defaultSettings.kind,
    filled: typeof stored.filled === 'boolean' ? stored.filled : defaultSettings.filled,
    stroked: typeof stored.stroked === 'boolean' ? stored.stroked : defaultSettings.stroked,
    width: length(stored.width, 1, defaultSettings.width),
    radius: length(stored.radius, 0, defaultSettings.radius)
  };
}

/** The widest line and the roundest corner the bar offers. */
export const maxLineWidth = 1000;

const entry = jsonSetting(settingsKeys.prefs.shapes, defaultSettings, readSettings);
