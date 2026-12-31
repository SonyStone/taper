import type { Point } from '@taperpaint/core/camera';
import { nodeShows } from '@taperpaint/core/document';
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import { moveShapeBy, multiplyMatrix, outlineBounds, placeShape, shapeAt, transformShape, type ShapeBounds, type ShapeMatrix, type VectorShape } from '@taperpaint/core/vectorShapes';
import { dashSchema, type LineDash } from '@taperpaint/core/vectorDashes';
import type { Paint } from '@taperpaint/core/vectorPaint';
import { maxStabilizerLevel } from '@taperpaint/core/strokeSettings';
import type { LineArt } from '@taperpaint/core/vectorArt';
import type { LineBrush } from '@taperpaint/core/vectorBrush';
import { createMemo, createSignal, onCleanup } from 'solid-js';
import { createStoredSettings } from '../../shared/createStoredSettings';
import { jsonSetting, settingsKeys } from '../../shared/settings/settingsStore';
import { aligned, orderSteps, reordered, type Alignment, type OrderStep } from './arrangeShapes';
import { combineShapes, type Combination } from './combineShapes';
import { commonAxes, fittingAxes, hasFreeAxes, withAxes } from './shapeAxes';
import { canOutline, outlined, type Outlined } from './outlineShapes';
import { boxAround, dragShape, drawnShape, freeHandle, isLine, touchesBox, turnOf, type ShapeHandle, type ShapeKind } from './shapeDrag';
import { nearOutline } from './nearOutline';
import { boxPlaces, snapLines, snapped, type SnapGuide } from './snapShapes';
import type { VectorCommand } from './vectorEdit';

/**
 * The UI half of the shape tool, whose engine half is `vectorEdit`: its settings, remembered on this device, the
 * selected shapes, and the canvas drags. With a shape chosen in the settings a pen or mouse drag draws one, on the active
 * vector layer or on a new one, and selects it; a tap selects the shape under it, on any vector layer. A drag that
 * starts on a selected shape moves what is selected, and with `select` chosen a drag takes hold of any shape, or beside
 * them picks those that its box touches. Several shapes are of one layer; Shift or `several` puts more to them.
 * With `pen`, `pencil`, `width`, `reshape`, `gradient` or `areas` chosen the contacts are theirs, see `createPen`, `createPencil`, `createLineWidth`,
 * `createReshape`, `createShapeGradient` and `createAreas`. Touch keeps navigating. Text among the shapes is changed as they are, but written by the text tool. Changes show at once and are kept, as one undo step, when the drag ends; a cancelled drag changes nothing.
 * What is moved, resized or drawn snaps to the sides and middles of the other shapes and the frames in view, unless the
 * settings say otherwise.
 * Must be created within a Solid owner.
 */
export function createShapes(options: {
  /** A tool that works with shapes is active: this one, or the text tool. */
  active: () => boolean;
  /** The active one takes hold of shapes and draws none: the kind of the settings is `select` then, whatever is stored. */
  selects?: () => boolean;
  /** Foreground and background colors, `#rrggbb`. */
  colors: () => { foreground: string; background: string };
  /** The vector layers that show, bottom to top. */
  layers: () => readonly VectorLayerView[];
  activeLayer: () => string;
  /** The brush in use, which paints what is drawn on a layer of strokes; undefined for one that cannot. */
  strokeBrush?: () => StrokeBrush | undefined;
  /** The drawing for lines called `name`, if there still is one. */
  lineArt?: (name: string) => LineArt | undefined;
  selectLayer: (id: string) => unknown;
  /** CSS pixels a document pixel takes on the screen. */
  scale: () => number;
  /** Document point to CSS pixels of the canvas, and back. */
  toScreen: (point: Point) => Point;
  toDocument: (point: Point) => Point;
  /** The box on the drawing around what the canvas shows of it, and the frames there are, which shapes snap to too. */
  view: () => ShapeBounds;
  frames: () => readonly ShapeBounds[];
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
  const stored = createStoredSettings<ShapeSettings>(entry);
  const { update } = stored;
  const withTool = (settings: ShapeSettings): ShapeSettings => (options.selects?.() ? { ...settings, kind: 'select' } : settings);
  const inUse = createMemo(() => withTool(stored.settings()));
  const settings = (): ShapeSettings => inUse();
  const currentSettings = () => withTool(stored.current());
  const [selection, setSelection] = createSignal<{ layerId: string; ids: readonly string[] }>();
  /** The selected shapes as a change in progress has them, until the drawing has them too, and the box around them. */
  const [draft, setDraft] = createSignal<PlacedShapes & { box?: VectorShape }>();
  /** Whether a tap puts a shape to the selected ones, or takes it from them, without Shift. */
  const [several, setSeveral] = createSignal(false);
  /** The box that picks shapes, on the drawing. */
  const [box, setBox] = createSignal<readonly Point[]>();
  /** A shape being drawn, until it is on its layer. */
  const [drawing, setDrawing] = createSignal<VectorShape>();
  /** Where what is dragged is lined up with others. */
  const [guides, setGuides] = createSignal<readonly SnapGuide[]>([]);
  let contact: Contact | undefined;
  /** The latest change on its way into the drawing, which the next one starts from. */
  let kept: PlacedShapes | undefined;
  /** A preview the engine has not shown yet, and the one to show after it. */
  let showing = false;
  let next: PlacedShapes | PlacedParts | undefined;
  /** Until the pen has rested long enough for brushes to go along strokes that show as lines, and the change those are of. */
  let resting: ReturnType<typeof setTimeout> | undefined;
  let painting: PlacedShapes | undefined;
  onCleanup(() => clearTimeout(resting));

  const chosen = createMemo((): (PlacedShapes & { box?: VectorShape }) | undefined => {
    return options.active() ? (draft() ?? inDrawing()) : undefined;
  });
  const selected = () => only(chosen());
  /** Whether the active layer holds strokes of brushes, which is what is drawn on it then. */
  const onStrokes = () => !!options.layers().find(({ id }) => id === options.activeLayer())?.strokes;
  /** Where the selected shapes can go among the others of their layer, and the order that makes. A drag does not ask for it anew. */
  const orders = createMemo(() => {
    const at = options.active() ? inDrawing() : undefined;
    const layer = at && options.layers().find(({ id }) => id === at.layerId)!;
    const ids = new Set(at?.shapes.map(({ id }) => id));
    return new Map(orderSteps.flatMap((step) => {
      const next = layer && reordered(layer.shapes, ids, step);
      return next ? [[step, { layerId: layer.id, ids: next.map(({ id }) => id) }] as const] : [];
    }));
  });

  return {
    onStrokes,
    /** Whether a tool that works with shapes is chosen. */
    active: options.active,
    /** Whether a press at a point is on one of the selected shapes. */
    holds: (point: Point) => !!shapeAt(heldAll()?.shapes ?? [], point, pressReach / options.scale()),
    settings,
    /** Changes what the tool draws next and remembers it. Choosing a shape to draw lets go of the selected one, unless it is one for shapes there are. */
    update(patch: Partial<Omit<ShapeSettings, 'kind'> & { kind: ShapeToolKind }>) {
      if (patch.kind !== undefined && !keepsSelection.has(patch.kind)) {
        setSelection(undefined);
      }

      update(patch);
    },
    /** The selected shape of the active layer while the tool is active, as a change in progress shows it; undefined for several. */
    selected: () => selected()?.shape,
    /** All selected shapes, bottom to top. */
    chosen: () => chosen()?.shapes ?? [],
    /** What the handles are around: the selected shape, or a box around several. */
    framed: (): VectorShape | undefined => {
      const all = chosen();
      return all && (all.box ?? (all.shapes.length > 1 ? boxAround(all.shapes) : all.shapes[0]));
    },
    /** The corners of the box that a drag picks shapes with. */
    box,
    several,
    setSeveral(on: boolean) {
      setSeveral(on);
    },
    guides,
    /** A shape being drawn, to show over the canvas. */
    drawing,
    /** The colors, the line and the corners the bar shows: those of `shape`, the topmost selected one, or of the next one drawn. */
    look: (shape = chosen()?.shapes.at(-1)): ShapeLook => {
      if (shape) {
        return {
          kind: isLine(shape) ? 'line' : shape.geometry.kind,
          fill: shape.fill, stroke: shape.stroke?.color, width: shape.stroke?.width ?? settings().width,
          radius: shape.geometry.kind === 'rect' ? (shape.geometry.radius ?? 0) : 0, opacity: shape.opacity ?? 1, soft: shape.soft ?? 0,
          dash: shape.stroke?.dash, cap: shape.stroke?.cap, art: shape.stroke?.art, ...(shape.stroke?.brush && { strokes: true, brush: shape.stroke.brush.name })
        };
      }

      const { kind, width, radius, dash, cap, art } = settings();
      const { fill, stroke } = paint(kind === 'select' || kind === 'width' || kind === 'reshape' || kind === 'gradient' || kind === 'areas' ? 'rect' : kind === 'pencil' ? 'pen' : kind);
      return { kind, fill, stroke: stroke?.color, width, radius, opacity: 1, soft: 0, dash: dash ?? undefined, cap: cap ?? undefined, art: artCalled(art), ...(onStrokes() && { strokes: true }) };
    },
    deselect: () => setSelection(undefined),
    /** Changes the look of the selected shape, and of the next one drawn. `keep` false only shows it. */
    style(patch: ShapeStyle, keep = true): Promise<OperationSettlement> | undefined {
      const at = heldAll();
      if (keep && !onStrokes() && !at?.shapes.some(({ geometry }) => geometry.kind === 'text')) {
        const pen = ['pen', 'pencil'].includes(currentSettings().kind);
        update({
          ...(patch.fill !== undefined && { [pen ? 'penFilled' : 'filled']: patch.fill !== null }),
          ...(patch.stroke !== undefined && { [pen ? 'penStroked' : 'stroked']: patch.stroke !== null }),
          ...(patch.width !== undefined && { width: patch.width }),
          ...(patch.radius !== undefined && { radius: patch.radius }),
          ...(patch.dash !== undefined && { dash: patch.dash }),
          ...(patch.art !== undefined && { art: patch.art?.name ?? null }),
          ...(patch.cap !== undefined && { cap: patch.cap })
        });
      }

      if (!at || !options.canEdit()) {
        return undefined;
      }

      const change = { ...at, shapes: at.shapes.map((shape) => styledShape(shape, patch, currentSettings().width)) };
      return keep ? putAll(change) : void showAll(change);
    },
    /** Drops what `style` or a drag shows without keeping it. */
    revert,
    /** The selected shape as the drawing has it, or is about to, for a change to start from. */
    held,
    /** The same for all selected shapes. */
    heldAll,
    within,
    /** The topmost shape under a point, those of the active layer first. */
    under: (point: Point) => shapeUnder(point, pressReach / options.scale()),
    /** The topmost shape other than text whose line or edge is under a point, those of the active layer first. */
    outlined: (point: Point) => shapeUnder(point, pressReach / options.scale(), true),
    /** What the next path of the pen is painted with. */
    nextPaint: () => paint('pen'),
    /** The shape called `id` as the drawing has it, or is about to, wherever it is. */
    find(id: string): PlacedShape | undefined {
      const changed = kept?.shapes.find((shape) => shape.id === id);
      if (changed) {
        return { layerId: kept!.layerId, shape: changed };
      }

      for (const layer of options.layers()) {
        const shape = layer.shapes.find((shape) => shape.id === id);
        if (shape) {
          return { layerId: layer.id, shape };
        }
      }
    },
    /** Selects shapes of a layer, or with none lets go of all. */
    choose: (layerId: string, ids: readonly string[]) => (ids.length ? choose({ layerId, ids }) : void setSelection(undefined)),
    /** Selects a shape and makes its layer active; resolves once that is so. */
    select,
    /**
     * Selects the shape `id` of a layer, as chosen from a list, and makes that layer active. With `adds`, or `several`
     * on, it joins the selected ones or leaves them. One on a hidden layer shows as selected once the layer does.
     */
    pick(layerId: string, id: string, adds = false) {
      if (adds || several()) {
        toggle(layerId, id);
      } else {
        void choose({ layerId, ids: [id] });
      }
    },
    /** Shows a change of a shape without keeping it. */
    show: ({ layerId, shape }: PlacedShape) => showAll({ layerId, shapes: [shape] }),
    /** Shows changes of selected shapes without keeping them; those that are not named stay as they are. */
    showChanged: (changed: readonly VectorShape[]) => showAll(withChanged(changed)),
    /** Keeps such changes, as one undo step. */
    putChanged: (changed: readonly VectorShape[]) => putAll(withChanged(changed)),
    /** Keeps a change of a shape. */
    put: ({ layerId, shape }: PlacedShape) => putAll({ layerId, shapes: [shape] }),
    /** The layer of the selected shapes. */
    layerOfChosen: () => chosen()?.layerId,
    /** Shows shapes in the places of others of a layer without keeping them, until `putParts` or `revert`; `rests` once they are not dragged on, as `preview` of `vectorEdit` has it. */
    showParts: (layerId: string, parts: PlacedParts['parts'], rests: boolean) => request({ layerId, parts, rests }),
    /** Keeps shapes in the places of others of a layer and selects them. */
    async putParts(layerId: string, parts: PlacedParts['parts']): Promise<OperationSettlement> {
      stopPainting();
      next = undefined;
      const settled = await options.commit({ action: 'split', layerId, parts });
      if (settled.status === 'committed') {
        setSelection({ layerId, ids: parts.flatMap(({ shapes }) => shapes.map(({ id }) => id)) });
      } else {
        await options.preview({ action: 'cancel' });
      }

      return settled;
    },
    /** Shows a shape over the canvas that no layer has yet, or stops that. */
    draw: (shape: VectorShape | undefined) => setDrawing(shape),
    /** Puts a new shape on the active vector layer, or on a new one called `name`, and selects it. */
    add,
    /** Puts shapes in place of others of a layer; see `replace` of `vectorEdit`. */
    replace,
    /** Puts a new shape over all of the selected ones or `under` them, and selects it. */
    async insert(shape: VectorShape, under: boolean): Promise<OperationSettlement | undefined> {
      const at = heldAll();
      const beside = at?.shapes.at(under ? 0 : -1);
      if (!beside || !options.canEdit()) {
        return undefined;
      }

      const settled = await options.commit({
        action: 'split', layerId: at!.layerId, parts: [{ id: beside.id, shapes: under ? [shape, beside] : [beside, shape] }]
      });
      if (settled.status === 'committed') {
        setSelection({ layerId: at!.layerId, ids: [shape.id] });
      }

      return settled;
    },
    /** Removes the selected shapes, or the one given. */
    remove(one?: PlacedShape): Promise<OperationSettlement> | undefined {
      const at = one ? { layerId: one.layerId, shapes: [one.shape] } : heldAll();
      return at && options.commit({ action: 'remove', layerId: at.layerId, ids: at.shapes.map(({ id }) => id) });
    },
    /** Puts copies of the selected shapes beside them, on top, and selects those. */
    duplicate(): Promise<OperationSettlement> | undefined {
      const at = heldAll();
      const step = duplicateOffset / options.scale();
      return at && replace(at.layerId, [], at.shapes.map((shape) => ({ ...moveShapeBy(shape, step, step), id: crypto.randomUUID() })));
    },
    /** Whether the selected shapes have others to go over or under. */
    canOrder: (step: OrderStep) => orders().has(step),
    /** Puts the selected shapes over or under others of their layer; see {@link reordered}. */
    order(step: OrderStep): Promise<OperationSettlement> | undefined {
      const change = orders().get(step);
      return change && options.canEdit() ? options.commit({ action: 'order', ...change }) : undefined;
    },
    /** Whether the box around what is selected is turned. */
    hasTurnedBox: (): boolean => {
      const shapes = chosen()?.shapes ?? [];
      return Math.abs(Math.sin(2 * commonAxes(shapes))) > 1e-4;
    },
    /** Whether `turnBox` changes anything. It looks at all of their outlines, so ask for it where it shows only. */
    canTurnBox: (): boolean => !onStrokes() && !!turnedAxes(chosen()?.shapes ?? []),
    /**
     * Turns the box around the selected shapes to where it is smallest, or a turned one upright, and leaves the shapes
     * as they are: only their handles go along other axes from then on.
     */
    turnBox(): Promise<OperationSettlement> | undefined {
      const at = heldAll();
      const shapes = at && options.canEdit() && !onStrokes() ? turnedAxes(at.shapes) : undefined;
      return shapes && putAll({ layerId: at!.layerId, shapes });
    },
    /** Lines the selected shapes up; see {@link aligned}. */
    align(how: Alignment): Promise<OperationSettlement> | undefined {
      const at = heldAll();
      const shapes = at && options.canEdit() ? aligned(at.shapes, how) : undefined;
      return shapes && putAll({ layerId: at!.layerId, shapes });
    },
    /**
     * Makes one shape of the areas of the selected ones, where the topmost of them was and painted as that, or for
     * `subtract` as the bottom one, which the others are cut out of. Throws where nothing would be left.
     */
    async combine(how: Combination): Promise<OperationSettlement | undefined> {
      const at = heldAll();
      if (!at || at.shapes.length < 2) {
        return undefined;
      }

      const shape = await combineShapes(at.shapes, how);
      if (!shape) {
        throw new Error('Nothing would be left of these shapes.');
      }

      return replace(at.layerId, at.shapes.map(({ id }) => id), [shape]);
    },
    /** Whether any of the selected shapes has letters or a line to make paths of. */
    canOutline: (what: Outlined) => !!chosen()?.shapes.some((shape) => canOutline(shape, what)),
    /** Makes paths of the letters or the lines of the selected shapes, each where it was, and selects all that comes of them. */
    async outline(what: Outlined): Promise<OperationSettlement | undefined> {
      const at = heldAll();
      const parts = await Promise.all((at?.shapes ?? []).map(async (shape) => ({ id: shape.id, shapes: canOutline(shape, what) ? await outlined(shape, what) : [shape] })));
      // Shapes that changed while the outlines were made would be put back as they were.
      if (!parts.length || !options.canEdit() || heldAll()?.shapes.some((shape, index) => shape !== at!.shapes[index])) {
        return undefined;
      }

      const settled = await options.commit({ action: 'split', layerId: at!.layerId, parts });
      if (settled.status === 'committed') {
        setSelection({ layerId: at!.layerId, ids: parts.flatMap(({ shapes }) => shapes.map(({ id }) => id)) });
      }

      return settled;
    },
    /** Shows the selected shapes as `matrix` moves, turns and scales them together, without keeping that. */
    showPlaced(matrix: ShapeMatrix) {
      const at = heldAll();
      if (at) {
        showAll(placedBy(at, matrix));
      }
    },
    /** Keeps them so, as one undo step. */
    putPlaced(matrix: ShapeMatrix): Promise<OperationSettlement> | undefined {
      const at = heldAll();
      return at && options.canEdit() ? putAll(placedBy(at, matrix)) : undefined;
    },
    /** Where on the outlines of the selected shapes, or of all `other` ones that show, a point near them snaps to, unless nothing is to snap. */
    nearOutline(point: Point, own: boolean): Point | undefined {
      const ids = new Set(heldAll()?.shapes.map(({ id }) => id));
      const shapes = options.layers().flatMap(({ shapes }) => shapes.filter(({ id }) => ids.has(id) === own));
      return currentSettings().snaps ? nearOutline(shapes, point, outlineReach / options.scale()) : undefined;
    },
    /** A drag of a handle of the selected shape, or of the box around several, in document points; `done` keeps or drops the change. */
    dragHandle(handle: ShapeHandle, start: Point) {
      const at = heldAll();
      if (!at || !options.canEdit()) {
        return undefined;
      }

      const [first, ...others] = at.shapes;
      const around = others.length ? boxAround(at.shapes) : undefined;
      let change: (PlacedShapes & { box?: VectorShape }) | undefined;
      const free = freeHandle(around ?? first!, handle);
      const snap = free ? snapping(at.shapes) : noSnap;
      return {
        move(to: Point, even: boolean) {
          // Even sides leave a handle one way to go, which no line would be on.
          const by = free && !even ? snap({ x: free.point.x + to.x - start.x, y: free.point.y + to.y - start.y }, free.axes) : noSnap();
          const point = movedPoint(to, by);
          if (around) {
            const box = dragShape(around, handle, start, point, even);
            const matrix = turnOf(around, box);
            change = { ...placedBy(at, matrix), box };
          } else {
            change = { ...at, shapes: [options.reflow?.(first!, handle, start, point) ?? dragShape(first!, handle, start, point, even, currentSettings().snaps ? snapReach / options.scale() : 0)] };
          }

          showAll(change);
        },
        done(cancelled: boolean) {
          setGuides([]);
          if (change) {
            void (cancelled ? revert() : putAll({ layerId: change.layerId, shapes: change.shapes, ...(change.by && { by: change.by }) }));
          }
        }
      };
    },
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'altKey' | 'pointerType'>) =>
        options.active() && !event.altKey && event.pointerType !== 'touch',
      run(point: Point, { shiftKey }: { shiftKey: boolean } = { shiftKey: false }) {
        contact = undefined;
        if (!options.canEdit()) {
          return;
        }

        const reach = pressReach / options.scale();
        const own = heldAll();
        const again = !!own && !!shapeAt(own.shapes, point, reach);
        const adds = shiftKey || several();
        const under = again || currentSettings().kind !== 'select' ? undefined : shapeUnder(point, reach);
        // A press that may put the shape to the others waits for what it becomes.
        if (under && !adds) {
          void select(under);
        }

        contact = { start: point, held: again ? own : under && !adds ? { layerId: under.layerId, shapes: [under.shape] } : undefined, again, adds, moved: false };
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
          contact.snap ??= snapping(at.shapes);
          contact.around ??= boundsOf(at.shapes);
          const { left, top, right, bottom } = contact.around;
          const [dx, dy] = [point.x - start.x, point.y - start.y];
          const by = contact.snap({ left: left + dx, top: top + dy, right: right + dx, bottom: bottom + dy });
          contact.change = { ...at, by: [1, 0, 0, 1, dx + by.x, dy + by.y], shapes: at.shapes.map((shape) => moveShapeBy(shape, dx + by.x, dy + by.y)) };
          showAll(contact.change);
        } else if (kind === 'select') {
          contact.box = boxOf(start, point);
          setBox(contact.box);
        } else if (kind === 'rect' || kind === 'ellipse' || kind === 'line') {
          contact.snap ??= snapping([]);
          contact.from ??= movedPoint(start, contact.snap(start));
          const end = movedPoint(point, shiftKey ? noSnap() : contact.snap(point));
          contact.drawn = newShape(contact.drawn?.id ?? crypto.randomUUID(), kind, contact.from, end, shiftKey);
          setDrawing(contact.drawn);
        }
      },
      /** Returns the box that it picked shapes with, if that is what it did, and the layer of these. */
      end(cancelled: boolean): { box: readonly Point[]; layerId: string | undefined } | undefined {
        const ended = contact;
        contact = undefined;
        setBox(undefined);
        setGuides([]);
        if (!ended) {
          return;
        }

        if (ended.change) {
          void (cancelled ? revert() : putAll(ended.change));
          return;
        }

        if (ended.box) {
          return cancelled ? undefined : { box: ended.box, layerId: pickIn(ended.box, ended.adds) };
        }

        if (ended.drawn) {
          void (cancelled ? setDrawing(undefined) : add(ended.drawn));
          return;
        }

        if (!cancelled && !ended.moved) {
          const under = shapeUnder(ended.start, pressReach / options.scale());
          if (under && ended.adds) {
            toggle(under.layerId, under.shape.id);
            return;
          }

          const own = only(ended.held);
          if (ended.again && under && under.shape.id === own?.shape.id && options.press?.(under, ended.start)) {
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

  /** The selected shapes as the drawing has them. */
  function inDrawing(): PlacedShapes | undefined {
    const at = selection();
    const layer = at?.layerId === options.activeLayer() ? options.layers().find(({ id }) => id === at.layerId) : undefined;
    const shapes = layer?.shapes.filter(({ id }) => at!.ids.includes(id));
    return layer && shapes?.length ? { layerId: layer.id, shapes } : undefined;
  }

  /** The selected shapes that a change starts from, whatever is shown of them. */
  function heldAll(): PlacedShapes | undefined {
    return kept ?? inDrawing();
  }

  /** `at` as `matrix` puts all of its shapes elsewhere. Lines and rounded corners stay as wide as they are, but for those that a brush painted. */
  function placedBy(at: PlacedShapes, matrix: ShapeMatrix): PlacedShapes {
    return { ...at, by: matrix, shapes: at.shapes.map((shape) => (shape.stroke?.brush ? transformShape(shape, matrix) : placeShape(shape, multiplyMatrix(matrix, shape.matrix)))) };
  }

  /** The same for one selected shape. */
  function held(): PlacedShape | undefined {
    return only(heldAll());
  }

  /**
   * What a drag of `held` snaps with: called with where a point or a box would be, it says how far to move that and
   * shows the lines it is on then. The lines are those of the drawing as the drag starts.
   */
  function snapping(held: readonly VectorShape[]): Snap {
    if (!currentSettings().snaps) {
      return noSnap;
    }

    const ids = new Set(held.map(({ id }) => id));
    const view = options.view();
    const others = options.layers().flatMap(({ shapes }) => shapes.filter(({ id }) => !ids.has(id)).map(outlineBounds));
    const lines = snapLines([...options.frames(), ...others].filter(({ left, top, right, bottom }) =>
      left <= view.right && right >= view.left && top <= view.bottom && bottom >= view.top));
    return (what, axes = { x: true, y: true }) => {
      const box = 'left' in what ? what : { left: what.x, top: what.y, right: what.x, bottom: what.y };
      const places = 'left' in what ? boxPlaces(what) : { x: [what.x], y: [what.y] };
      const { by, guides } = snapped({ x: axes.x ? places.x : [], y: axes.y ? places.y : [] }, box, lines, snapReach / options.scale());
      setGuides(guides);
      return by;
    };
  }

  function noSnap(): Point {
    setGuides([]);
    return { x: 0, y: 0 };
  }

  /** The box from one point to another, upright on the screen. */
  function boxOf(from: Point, to: Point): readonly Point[] {
    const [a, b] = [options.toScreen(from), options.toScreen(to)];
    return [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }].map(options.toDocument);
  }

  /** The shapes that `box` touches, by layer from the bottom up, and whether these are all that the layer has. */
  function within(box: readonly Point[]): { layerId: string; ids: string[]; all: boolean }[] {
    return options.layers().flatMap(({ id, shapes }) => {
      const ids = shapes.filter((shape) => touchesBox(shape, box, options.toScreen)).map(({ id }) => id);
      return ids.length ? [{ layerId: id, ids, all: ids.length === shapes.length }] : [];
    });
  }

  /** Selects the shapes that `box` touches: those of the active layer, or else of the topmost layer with some, which it returns. */
  function pickIn(box: readonly Point[], adds: boolean): string | undefined {
    const active = options.activeLayer();
    const own = adds ? heldAll() : undefined;
    const all = within(box);
    const found = all.find(({ layerId }) => layerId === active) ?? (own ? undefined : all.at(-1));
    if (found) {
      choose({ layerId: found.layerId, ids: [...new Set([...(own?.shapes ?? []).map(({ id }) => id), ...found.ids])] });
    } else if (!own) {
      setSelection(undefined);
    }

    return found?.layerId;
  }

  /** Puts a shape to the selected ones or takes it from them. One of another layer is selected alone. */
  function toggle(layerId: string, id: string) {
    const own = heldAll();
    if (own?.layerId !== layerId) {
      choose({ layerId, ids: [id] });
      return;
    }

    const others = own.shapes.map((shape) => shape.id).filter((other) => other !== id);
    setSelection(others.length < own.shapes.length ? { layerId, ids: others } : { layerId, ids: [...others, id] });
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

  function select({ layerId, shape }: PlacedShape) {
    return choose({ layerId, ids: [shape.id] });
  }

  async function choose({ layerId, ids }: { layerId: string; ids: readonly string[] }) {
    setSelection({ layerId, ids });
    if (layerId !== options.activeLayer()) {
      await options.selectLayer(layerId);
    }
  }

  /** What a new shape of `kind` is painted with: a filled one takes the second color for its line. */
  function paint(kind: ShapeKind | 'pen'): Pick<VectorShape, 'fill' | 'stroke'> {
    const { width, dash, cap, art: name, ...settings } = currentSettings();
    const art = artCalled(name);
    const brush = onStrokes() ? options.strokeBrush?.() : undefined;
    if (brush) {
      return { stroke: { color: options.colors().foreground, width: brush.size, brush: withSeed(brush) } };
    }

    const [filled, stroked] = kind === 'pen' ? [settings.penFilled, settings.penStroked] : [settings.filled, settings.stroked];
    const { foreground, background } = options.colors();
    const fills = filled && kind !== 'line';
    return {
      ...(fills && { fill: foreground }),
      ...((stroked || !fills) && { stroke: { color: fills ? background : foreground, width, ...(cap && { cap }), ...(dash && { dash }), ...(art && { art }) } })
    };
  }

  function artCalled(name: string | null): LineArt | undefined {
    return name === null ? undefined : options.lineArt?.(name);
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
      setSelection({ layerId: options.activeLayer(), ids: [shape.id] });
    }

    return added;
  }

  /** Puts `shapes` in place of those called `ids` and selects them, unless told not to. */
  async function replace(layerId: string, ids: readonly string[], shapes: readonly VectorShape[], { select = true } = {}) {
    const settled = await options.commit({ action: 'replace', layerId, ids: [...ids], shapes: [...shapes] });
    if (settled.status === 'committed' && select) {
      setSelection({ layerId, ids: shapes.map(({ id }) => id) });
    }

    return settled;
  }

  /** Shows a change on the canvas: the outline at once, the pixels as fast as the engine draws them. */
  function showAll(change: PlacedShapes & { box?: VectorShape }) {
    setDraft(change);
    request(change);
  }

  /** Has the engine show `change` once it has shown the one before, unless another comes until then. */
  function request(change: PlacedShapes | PlacedParts) {
    stopPainting();
    next = change;
    if (!showing) {
      void showNext();
    }
  }

  async function showNext() {
    showing = true;
    let change: PlacedShapes | PlacedParts | undefined;
    try {
      while (next) {
        change = next;
        next = undefined;
        await options.preview('parts' in change ? { action: 'preview', layerId: change.layerId, shapes: [], parts: change.parts, rests: change.rests } : placedTogether(change) ? { action: 'show-placed', ...placement(change) } : { action: 'preview', layerId: change.layerId, shapes: altered(change) });
      }
    } finally {
      showing = false;
    }

    if (change && !('parts' in change) && change === draft() && onStrokes() && !placedTogether(change) && altered(change).length > 1) {
      resting = setTimeout(paintLines, restMs, change);
    }
  }

  /**
   * Has brushes go along the strokes of `change`, which may show as lines, one after another until there is another change.
   * Nothing comes of it for those that are painted.
   */
  async function paintLines(change: PlacedShapes) {
    painting = change;
    showing = true;
    try {
      for (const { id } of altered(change)) {
        if (painting !== change) {
          break;
        }

        await options.preview({ action: 'paint-line', layerId: change.layerId, id });
      }
    } finally {
      showing = false;
    }

    if (next) {
      await showNext();
    }
  }

  function stopPainting() {
    clearTimeout(resting);
    painting = undefined;
  }

  /** The shapes of `change` that are not as the drawing has them. */
  function altered({ layerId, shapes }: PlacedShapes): VectorShape[] {
    const known = new Set(options.layers().find(({ id }) => id === layerId)?.shapes);
    return shapes.filter((shape) => !known.has(shape));
  }

  /** The selected shapes with `changed` in place of those they are of. */
  function withChanged(changed: readonly VectorShape[]): PlacedShapes {
    const { layerId, shapes } = heldAll()!;
    const byId = new Map(changed.map((shape) => [shape.id, shape]));
    return { layerId, shapes: shapes.map((shape) => byId.get(shape.id) ?? shape) };
  }

  /** Whether `change` puts strokes elsewhere as they are, which the engine does with a picture of them instead of their brushes. */
  function placedTogether(change: PlacedShapes): change is PlacedShapes & { by: ShapeMatrix } {
    return !!change.by && !!options.layers().find(({ id }) => id === change.layerId)?.strokes;
  }

  async function putAll(change: PlacedShapes) {
    stopPainting();
    next = undefined;
    kept = change;
    setDraft(change);
    const settled = await options.commit(
      placedTogether(change) ? { action: 'place', ...placement(change) } : { action: 'put', layerId: change.layerId, shapes: altered(change) }
    );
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

  function placement({ layerId, shapes, by }: PlacedShapes & { by: ShapeMatrix }) {
    return { layerId, ids: shapes.map(({ id }) => id), matrix: by };
  }

  async function revert() {
    stopPainting();
    next = undefined;
    setDraft(undefined);
    await options.preview({ action: 'cancel' });
  }
}

/** The shape tool's state and canvas action. */
export type Shapes = ReturnType<typeof createShapes>;

/** What the screen has of it; everything else goes through its commands. */
export const shapesView = [
  'settings', 'look', 'selected', 'chosen', 'framed', 'box', 'guides', 'several', 'drawing', 'canOrder', 'hasTurnedBox', 'canTurnBox', 'dragHandle', 'style', 'revert', 'canOutline', 'onStrokes'
] as const satisfies readonly (keyof Shapes)[];

/** A vector layer as the tool reads it from the engine's state. */
export type VectorLayerView = { id: string; shapes: readonly VectorShape[]; /** They are strokes of brushes; see `Layer.strokes`. */ strokes?: true };

/** The vector layers of an engine state that show, bottom to top. */
export function vectorLayersOf({ nodes }: {
  nodes: readonly { id: string; parentId?: string; visible: boolean; shapes?: readonly VectorShape[]; strokes?: true }[];
}): VectorLayerView[] {
  return nodes.flatMap(({ id, shapes, strokes }) => (shapes && nodeShows(nodes, id) ? [{ id, shapes, ...(strokes && { strokes }) }] : []));
}

/** What the shape tool does and how the next shape looks. */
export type ShapeSettings = {
  /**
   * What a drag draws; `select` draws nothing and takes hold of the shapes there are, `pen` works on their points,
   * `pencil` draws lines by hand, `width` makes lines wider and thinner on their way, `reshape` pushes outlines and
   * `gradient` has colors run into each other. `areas` works on what lies between outlines.
   */
  kind: (typeof shapeKinds)[number];
  filled: boolean;
  stroked: boolean;
  /** Whether what is moved, resized or drawn snaps to other shapes and frames. */
  snaps: boolean;
  /** The same for what the pen and the pencil draw, which is lines more often than areas. */
  penFilled: boolean;
  penStroked: boolean;
  /** Width of the line, in pixels of the drawing. */
  width: number;
  /** The dashes of the line, and its ends where they are not round. */
  dash: LineDash | null;
  cap: LineCap | null;
  /** The name of the drawing that the line is made of. */
  art: string | null;
  /** Radius of the corners of a rectangle, in pixels of the drawing. */
  radius: number;
  /** How calm the pencil makes a line: a level of the stabilizer, see `StrokeSettings`. */
  smoothing: number;
  /** Whether a pen makes the pencil's line wider by pressing more. */
  pressure: boolean;
  /** How far around a press an outline is pushed along, in CSS pixels. */
  reach: number;
  /** What becomes of the areas between lines that are swept over: a fill, one shape, or nothing. */
  areas: AreaUse;
  /** How far apart the ends of lines may be for an area to count as closed, in pixels of the drawing. */
  gap: number;
  /** Whether the pen shows how much lines bend, and has handles snap to an even bend. */
  comb: boolean;
};

type LineCap = 'butt' | 'square';

export type AreaUse = (typeof areaUses)[number];
export const areaUses = ['fill', 'join', 'cut'] as const;
/** The widest gap between lines that the bar offers to close. */
export const maxGap = 200;

/** What the tool's bar shows; see `look` of {@link createShapes}. */
export type ShapeLook = {
  kind: ShapeSettings['kind'] | 'path' | 'text';
  fill: Paint | undefined;
  stroke: Paint | undefined;
  width: number;
  radius: number;
  /** From 0 to 1. */
  opacity: number;
  /** How far its edges run out, in pixels of the drawing; 0 for sharp ones. */
  soft: number;
  /** The dashes of the line; undefined for one without gaps. */
  dash: LineDash | undefined;
  /** The ends of the line and of its dashes; undefined for round ones. */
  cap: LineCap | undefined;
  /** The drawing that the line is made of; undefined for a plain one. */
  art: LineArt | undefined;
  /** It is about strokes of brushes, which have a color and a size only. */
  strokes?: true;
  /** What the brush of a stroke is called, if it is known. */
  brush?: string | undefined;
};

/** A brush to paint strokes with, as {@link LineBrush} has it, and the size it was chosen with. */
export type StrokeBrush = Pick<LineBrush, 'name' | 'settings' | 'images'> & { size: number };

/**
 * A change of a shape's look; `null` takes its fill, its line or the gaps or the drawing of that away, or makes the ends of it round, and
 * `brush` paints a stroke of a layer of them.
 */
export type ShapeStyle = {
  fill?: string | null; stroke?: string | null; width?: number; radius?: number; opacity?: number; soft?: number; dash?: LineDash | null; cap?: LineCap | null; art?: LineArt | null; brush?: StrokeBrush;
};

/** What the tool can do, in the order the bar lists it: a mode of the tool that is chosen there has its kind here. `select` is a tool of its own. */
export const shapeKinds = ['select', 'pen', 'pencil', 'width', 'reshape', 'gradient', 'areas', 'rect', 'ellipse', 'line'] as const;

/** What the shape tool itself does. */
export type ShapeToolKind = Exclude<(typeof shapeKinds)[number], 'select'>;

/** The kinds that work on the selected shape. */
const keepsSelection: ReadonlySet<ShapeSettings['kind']> = new Set(['select', 'pen', 'width', 'reshape', 'gradient', 'areas']);

/** A shape and the layer it is on. */
export type PlacedShape = { layerId: string; shape: VectorShape };
/** Shapes that take the places of others of a layer; see `split` of `vectorEdit`. */
type PlacedParts = { layerId: string; parts: { id: string; shapes: VectorShape[] }[]; rests: boolean };
/** Some shapes of a layer, bottom to top. */
type PlacedShapes = { layerId: string; shapes: readonly VectorShape[]; /** What put all of them elsewhere together, if that is all that changed. */ by?: ShapeMatrix };

/**
 * A pen or mouse contact: on shapes it holds, which `again` says were selected before, or on the canvas where it draws
 * one or picks some with a box. `adds` says that what it picks goes to the selected ones.
 */
type Contact = {
  start: Point; held: PlacedShapes | undefined; again: boolean; adds: boolean; moved: boolean;
  change?: PlacedShapes; drawn?: VectorShape; box?: readonly Point[];
  /** What it snaps with, the box around what it holds, and where the shape it draws starts. */
  snap?: Snap; around?: ShapeBounds; from?: Point;
};

/** How far to move a point or a box, on the `axes` it can go along, for it to be in line with others. */
type Snap = (what: Point | ShapeBounds, axes?: { x: boolean; y: boolean }) => Point;

function movedPoint(point: Point, by: Point): Point {
  return { x: point.x + by.x, y: point.y + by.y };
}

/** The box around the outlines of `shapes`. */
function boundsOf(shapes: readonly VectorShape[]): ShapeBounds {
  return shapes.map(outlineBounds).reduce((a, b) => ({
    left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom)
  }));
}

function only(all: PlacedShapes | undefined): PlacedShape | undefined {
  return all?.shapes.length === 1 ? { layerId: all.layerId, shape: all.shapes[0]! } : undefined;
}

/** `shape` with `patch`; a line that comes back has `width`. */
export function styledShape({ fill, stroke, opacity = 1, soft = 0, ...shape }: VectorShape, patch: ShapeStyle, width = defaultSettings.width): VectorShape {
  const nextFill = patch.fill === undefined ? fill : (patch.fill ?? undefined);
  const color = patch.stroke === undefined ? stroke?.color : (patch.stroke ?? undefined);
  const { dash, cap, art, ...line } = stroke ?? {};
  const nextArt = patch.art === undefined ? art : (patch.art ?? undefined);
  const nextDash = patch.dash === undefined ? dash : (patch.dash ?? undefined);
  const nextCap = patch.cap === undefined ? cap : (patch.cap ?? undefined);
  const { geometry } = shape;
  return {
    ...shape,
    geometry: patch.radius !== undefined && geometry.kind === 'rect' ? { ...geometry, radius: patch.radius } : geometry,
    ...(nextFill && { fill: nextFill }),
    ...(color && { stroke: {
      ...line, color, width: patch.width ?? stroke?.width ?? width, ...(nextCap && { cap: nextCap }), ...(nextDash && { dash: nextDash }), ...(nextArt && { art: nextArt }), ...(patch.brush && { brush: withSeed(patch.brush, stroke?.brush) })
    } }),
    ...((patch.opacity ?? opacity) < 1 && { opacity: patch.opacity ?? opacity }), ...((patch.soft ?? soft) > 0 && { soft: patch.soft ?? soft })
  };
}

/**
 * `brush` for one stroke, which has random parts of its own, and all else that `before` says of how it was drawn but the
 * paint that was on that brush.
 */
function withSeed({ size: _, ...brush }: StrokeBrush, before?: LineBrush): LineBrush {
  const { mixer: _mixer, ...drawn } = before ?? {};
  return { ...drawn, ...brush, seed: before?.seed ?? crypto.getRandomValues(new Uint32Array(1))[0]! };
}

/** `shape` with only its edge to press. */
function hollow({ fill: _, ...shape }: VectorShape): VectorShape {
  return shape;
}

/** How far beside a shape a press still takes it, in CSS pixels. */
const pressReach = 6;
/** How far from an outline a point snaps to it, in CSS pixels. */
const outlineReach = 10;
/** How long a pen has to stay where it is to rest, in milliseconds: longer than between two moves of a slow one. */
const restMs = 120;
/** From how far something snaps, in CSS pixels. */
const snapReach = 6;
/** How far a contact moves before it is a drag, in CSS pixels. */
const tapSlop = 4;
/** How far from a shape its copy lies, in CSS pixels. */
const duplicateOffset = 16;

const defaultSettings: ShapeSettings = {
  kind: 'rect', snaps: true, filled: true, stroked: false, penFilled: false, penStroked: true, width: 8, dash: null, cap: null, art: null, radius: 0, smoothing: 10, pressure: true, reach: 90, areas: 'fill', gap: 8, comb: false
};

/** `shapes` with their box turned as `turnBox` does; undefined where most of them have the axes they have, or it is upright already. */
function turnedAxes(shapes: readonly VectorShape[]): VectorShape[] | undefined {
  if (shapes.filter((shape) => hasFreeAxes(shape) && !isLine(shape)).length <= shapes.length / 2) {
    return undefined;
  }

  const upright = Math.abs(Math.sin(2 * commonAxes(shapes))) <= 1e-4;
  const angle = upright ? fittingAxes(shapes) : 0;
  return upright && !angle ? undefined : shapes.map((shape) => withAxes(shape, angle));
}

/** Stored settings, with defaults for missing or invalid values. */
function readSettings(parsed: unknown): ShapeSettings {
  const stored = parsed as Partial<Record<keyof ShapeSettings, unknown>>;
  const length = (value: unknown, least: number, otherwise: number) =>
    typeof value === 'number' && value >= least && value <= maxLineWidth ? value : otherwise;
  const flag = (key: 'filled' | 'stroked' | 'penFilled' | 'penStroked' | 'pressure' | 'snaps' | 'comb') => {
    const value = stored[key];
    return typeof value === 'boolean' ? value : defaultSettings[key];
  };
  return {
    // Taking hold of shapes was a kind here before it was a tool.
    kind: shapeKinds.find((kind) => kind === stored.kind && kind !== 'select') ?? defaultSettings.kind,
    snaps: flag('snaps'),
    comb: flag('comb'),
    filled: flag('filled'),
    stroked: flag('stroked'),
    penFilled: flag('penFilled'),
    penStroked: flag('penStroked'),
    pressure: flag('pressure'),
    reach: typeof stored.reach === 'number' && stored.reach >= reaches.min && stored.reach <= reaches.max ? stored.reach : defaultSettings.reach,
    areas: areaUses.find((use) => use === stored.areas) ?? defaultSettings.areas,
    gap: typeof stored.gap === 'number' && stored.gap >= 0 && stored.gap <= maxGap ? stored.gap : defaultSettings.gap,
    width: length(stored.width, 1, defaultSettings.width),
    dash: dashSchema.safeParse(stored.dash).data ?? null,
    art: typeof stored.art === 'string' ? stored.art : null,
    cap: stored.cap === 'butt' || stored.cap === 'square' ? stored.cap : null,
    radius: length(stored.radius, 0, defaultSettings.radius),
    smoothing: typeof stored.smoothing === 'number' && Number.isInteger(stored.smoothing) && stored.smoothing >= 0 && stored.smoothing <= maxStabilizerLevel
      ? stored.smoothing : defaultSettings.smoothing
  };
}

/** The smallest and the largest push the bar offers, in CSS pixels around a press. */
export const reaches = { min: 10, max: 600 };

/** The widest line and the roundest corner the bar offers. */
export const maxLineWidth = 1000;

const entry = jsonSetting(settingsKeys.prefs.shapes, defaultSettings, readSettings);
