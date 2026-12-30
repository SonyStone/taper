import type { Point } from '@taperpaint/core/camera';
import {
  gradientColor, gradientEnds, gradientMatrix, isGradient, movedPaint, placedGradient, plainColor, type Gradient, type GradientStop, type Paint
} from '@taperpaint/core/vectorPaint';
import { applyMatrix, placedOutline, type VectorShape } from '@taperpaint/core/vectorShapes';
import { createEffect, createMemo, createSignal } from 'solid-js';
import { boxPoint, onEighth, type PlacedShape, type Shapes } from '../shapes';

/**
 * The gradient part of the shape tool: a drag over the selected shape paints it with a gradient from where it starts to
 * where it ends, from the color the shape has to the current one. The ends are dragged by themselves, the colors
 * between them along the line, and that of a radial one across makes it narrower. A tap picks a color, or puts one
 * on the line. Each is one undo step. Touch keeps navigating. Must be created within a Solid owner.
 */
export function createShapeGradient(options: {
  /** The shape tool is active with gradients chosen. */
  active: () => boolean;
  shapes: Pick<Shapes, 'held' | 'selected' | 'under' | 'select' | 'deselect' | 'show' | 'revert' | 'put'> & {
    canvasAction: Pick<Shapes['canvasAction'], 'enabled'>;
  };
  /** Foreground and background colors, `#rrggbb`. */
  colors: () => { foreground: string; background: string };
  /** Where a pen or a mouse is over the drawing without pressing, if one is. */
  hovered: () => Point | undefined;
  /** CSS pixels a document pixel takes. */
  scale: () => number;
  canEdit: () => boolean;
}) {
  const { shapes } = options;
  /** What the user works on where a shape has both, a fill and a line. */
  const [wanted, setWanted] = createSignal<PaintPart>('fill');
  const [picked, setPicked] = createSignal<number>();
  let contact: Contact | undefined;

  createEffect(options.active, (active) => {
    if (!active) {
      contact = undefined;
      setPicked(undefined);
    }
  });

  const selected = createMemo(() => (options.active() ? shapes.selected() : undefined));
  const part = () => partOf(selected(), wanted());
  const shown = createMemo(() => gradientOf(selected(), part()));
  const stop = () => {
    const index = picked();
    return index === undefined ? undefined : shown()?.stops[index];
  };

  return {
    /** What the canvas shows: the outline of the shape, its gradient, and what a press would take. */
    view: createMemo((): GradientView | undefined => {
      const shape = selected();
      if (!shape) {
        return undefined;
      }

      const gradient = shown();
      const pointer = options.hovered();
      const hold = gradient && pointer && holdAt(gradient, pointer, reach());
      return {
        outline: outlineOf(shape),
        ...(gradient && {
          gradient: {
            ...gradientEnds(gradient), kind: gradient.kind, circle: circleOf(gradient),
            stops: gradient.stops.map(({ at, color }, index) => ({ point: placeAt(gradient, at), color, picked: index === picked() }))
          }
        }),
        ...(hold && { hover: hold.point })
      };
    }),
    /** Whether a shape is there to be painted, so that its box has no handles. */
    works: () => selected() !== undefined,
    /** What of the shape is worked on, and whether it has both to choose from. */
    part,
    both: () => !!selected()?.fill && !!selected()?.stroke,
    setPart(next: PaintPart) {
      setPicked(undefined);
      setWanted(next);
    },
    /** The kind of the gradient there is. */
    kind: () => shown()?.kind,
    /** Gives the shape a gradient of `kind`, across its box if it has none. */
    setKind(kind: Gradient['kind']) {
      change((shape, part) => {
        const gradient = gradientOf(shape, part);
        if (!gradient) {
          const [from, to] = [boxPoint(shape, { x: kind === 'linear' ? -1 : 0, y: 0 }), boxPoint(shape, { x: 1, y: 0 })];
          // A line that stands upright has no width to cross.
          const end = Math.hypot(to.x - from.x, to.y - from.y) * options.scale() > tapSlop ? to : { x: from.x + tapSlop / options.scale(), y: from.y };
          return { kind, stops: firstStops(shape, part), matrix: gradientMatrix(from, end) };
        }

        if (gradient.kind === kind) {
          return gradient;
        }

        // What ran from side to side runs from the middle to that side, and back.
        const { focus: _, ...rest } = gradient;
        const { start, end } = gradientEnds(gradient);
        const next = kind === 'radial' ? { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 } : { x: 2 * start.x - end.x, y: 2 * start.y - end.y };
        return { ...rest, kind, matrix: gradientMatrix(next, end) };
      });
    },
    /** Has the colors run the other way. */
    reverse() {
      const count = shown()?.stops.length ?? 0;
      setPicked((index) => (index === undefined ? undefined : count - 1 - index));
      changeGradient((gradient) => ({ ...gradient, stops: gradient.stops.map((stop) => ({ ...stop, at: 1 - stop.at })).reverse() }));
    },
    /** The picked color and how much it covers. */
    picked: (): Required<GradientStop> | undefined => {
      const at = stop();
      return at && { alpha: 1, ...at };
    },
    /** Whether the picked color can go: a gradient has two at least. */
    canRemove: () => !!stop() && shown()!.stops.length > 2,
    /** Changes the picked color; `keep` false only shows it. */
    setStop(patch: { color?: string; alpha?: number }, keep = true) {
      const index = picked();
      changeGradient((gradient) => withStop(gradient, index, patch), keep);
    },
    revert: () => shapes.revert(),
    remove() {
      const index = picked();
      setPicked(undefined);
      changeGradient((gradient) => ({ ...gradient, stops: gradient.stops.length > 2 ? gradient.stops.filter((_, at) => at !== index) : gradient.stops }));
    },
    release: () => setPicked(undefined),
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'altKey' | 'pointerType'>) => options.active() && shapes.canvasAction.enabled(event),
      run(point: Point) {
        contact = undefined;
        if (!options.canEdit()) {
          return;
        }

        const own = shapes.held();
        const under = own ? undefined : shapes.under(point);
        if (under) {
          void shapes.select(under);
        }

        const at = own ?? under;
        const gradient = gradientOf(at?.shape, partOf(at?.shape, wanted()));
        contact = { from: point, at, again: !!own, hold: gradient && holdAt(gradient, point, reach()), gradient, moved: false };
      },
      move(point: Point, { shiftKey }: { shiftKey: boolean }) {
        if (!contact) {
          return;
        }

        contact.moved ||= Math.hypot(point.x - contact.from.x, point.y - contact.from.y) * options.scale() > tapSlop;
        const { at } = contact;
        if (contact.moved && at) {
          const { gradient, index } = dragged(contact, at.shape, point, shiftKey);
          contact.result = painted(at, gradient);
          setPicked(index);
          shapes.show(contact.result);
        }
      },
      end(cancelled: boolean) {
        const ended = contact;
        contact = undefined;
        if (!ended) {
          return;
        }

        if (ended.result) {
          void (cancelled ? shapes.revert() : shapes.put(ended.result));
        } else if (!cancelled && !ended.moved) {
          tap(ended);
        }
      }
    }
  };

  function tap({ from, at, again, hold, gradient }: Contact) {
    if (hold?.kind === 'line' && at && gradient) {
      const { stops, index } = withColorAt(gradient, hold.at);
      setPicked(index);
      void shapes.put(painted(at, { ...gradient, stops }));
      return;
    }

    setPicked(hold?.index);
    if (!hold && again) {
      const under = shapes.under(from);
      if (!under) {
        shapes.deselect();
      } else if (under.shape.id !== at?.shape.id) {
        void shapes.select(under);
      }
    }
  }

  /** The gradient that a drag from where the contact began to `point` makes, and which of its colors is held. */
  function dragged({ from, hold, gradient }: Contact, shape: VectorShape, point: Point, even: boolean): { gradient: Gradient; index: number | undefined } {
    if (!gradient || !hold) {
      const matrix = gradientMatrix(from, even ? onEighth(from, point) : point);
      const { focus: _, ...rest } = gradient ?? { kind: 'linear', stops: firstStops(shape, partOf(shape, wanted())) } satisfies Pick<Gradient, 'kind' | 'stops'>;
      return { gradient: { ...rest, matrix }, index: undefined };
    }

    const { start, end, side } = gradientEnds(gradient);
    const by = { x: point.x - from.x, y: point.y - from.y };
    switch (hold.kind) {
      case 'start':
      case 'end': {
        if (hold.kind === 'start' && gradient.kind === 'radial') {
          return { gradient: movedPaint(gradient, [1, 0, 0, 1, by.x, by.y]) as Gradient, index: hold.index };
        }

        const [moved, fixed] = hold.kind === 'start' ? [start, end] : [end, start];
        const free = { x: moved.x + by.x, y: moved.y + by.y };
        const next = even ? onEighth(fixed, free) : free;
        // On top of each other they would leave no way to go.
        const apart = Math.hypot(next.x - fixed.x, next.y - fixed.y) * options.scale() < 1 ? moved : next;
        return { gradient: hold.kind === 'start' ? placedGradient(gradient, apart, fixed) : placedGradient(gradient, fixed, apart), index: hold.index };
      }
      case 'side': {
        const [x, y] = [side.x - start.x, side.y - start.y];
        const length = Math.hypot(x, y);
        const grown = Math.max(1 / options.scale(), length + (by.x * x + by.y * y) / length) / length;
        const [a, b, c, d, e, f] = gradient.matrix;
        return { gradient: { ...gradient, matrix: [a, b, c * grown, d * grown, e, f] }, index: undefined };
      }
      case 'line': {
        const { stops, index } = withColorAt(gradient, hold.at);
        return { gradient: slid({ ...gradient, stops }, index, point), index };
      }
      case 'stop':
        return { gradient: slid(gradient, hold.index, point), index: hold.index };
    }
  }

  function changeGradient(next: (gradient: Gradient) => Gradient, keep = true) {
    change((shape, part) => {
      const gradient = gradientOf(shape, part);
      return gradient && next(gradient);
    }, keep);
  }

  function change(next: (shape: VectorShape, part: PaintPart) => Gradient | undefined, keep = true) {
    const at = shapes.held();
    const gradient = at && next(at.shape, partOf(at.shape, wanted()));
    if (!gradient || !options.canEdit()) {
      return;
    }

    if (keep) {
      void shapes.put(painted(at, gradient));
    } else {
      shapes.show(painted(at, gradient));
    }
  }

  function painted({ layerId, shape }: PlacedShape, paint: Paint): PlacedShape {
    return {
      layerId, shape: partOf(shape, wanted()) === 'line' ? { ...shape, stroke: { ...shape.stroke!, color: paint } } : { ...shape, fill: paint }
    };
  }

  /** The colors of a new gradient: what the shape is painted with, and the current one or, where that is the same, the second. */
  function firstStops(shape: VectorShape, part: PaintPart): GradientStop[] {
    const { foreground, background } = options.colors();
    const paint = part === 'line' ? shape.stroke?.color : shape.fill;
    const color = paint ? plainColor(paint) : foreground;
    const other = [foreground, background].find((other) => other.toLowerCase() !== color.toLowerCase());
    return [{ at: 0, color }, { at: 1, color: other ?? (color === '#ffffff' ? '#000000' : '#ffffff') }];
  }

  function reach() {
    return pressReach / options.scale();
  }
}

export type ShapeGradient = ReturnType<typeof createShapeGradient>;

/** What of a shape is painted. */
export type PaintPart = 'fill' | 'line';

/** What the canvas shows of a gradient, in points of the drawing. */
export type GradientView = {
  /** The lines of the shape, each as a start and curves of two control points and an end. */
  outline: readonly (readonly Point[])[];
  gradient?: {
    kind: Gradient['kind'];
    start: Point;
    end: Point;
    /** Where the circle of a radial one is reached across from its end. */
    side: Point;
    /** That circle, as the outline is given. */
    circle: readonly Point[];
    stops: readonly { point: Point; color: string; picked: boolean }[];
  };
  /** What a press would take hold of. */
  hover?: Point;
};

/** What a press takes; `index` is that of the color it has there. */
type Hold = { point: Point } & (
  | { kind: 'start' | 'end'; index: number | undefined }
  | { kind: 'stop'; index: number }
  | { kind: 'side'; index?: undefined }
  | { kind: 'line'; at: number; index?: undefined }
);
type Contact = {
  from: Point; at: PlacedShape | undefined;
  /** The shape was selected before. */
  again: boolean;
  /** What the shape was painted with. */
  gradient: Gradient | undefined; hold: Hold | undefined; moved: boolean; result?: PlacedShape;
};

/** What of `shape` a gradient is for: the one asked for, unless the shape has only the other. */
function partOf(shape: VectorShape | undefined, wanted: PaintPart): PaintPart {
  return shape?.stroke && (wanted === 'line' || !shape.fill) ? 'line' : 'fill';
}

function gradientOf(shape: VectorShape | undefined, part: PaintPart): Gradient | undefined {
  const paint = part === 'line' ? shape?.stroke?.color : shape?.fill;
  return isGradient(paint) ? paint : undefined;
}

function placeAt(gradient: Gradient, at: number): Point {
  return applyMatrix(gradient.matrix, { x: at, y: 0 });
}

/** Where along the line of `gradient` the place nearest to `point` is, which may be beyond its ends, and how far off that is. */
function nearest(gradient: Gradient, point: Point): { at: number; distance: number } {
  const { start, end } = gradientEnds(gradient);
  const [x, y] = [end.x - start.x, end.y - start.y];
  const at = ((point.x - start.x) * x + (point.y - start.y) * y) / (x * x + y * y || 1);
  return { at, distance: Math.hypot(start.x + x * at - point.x, start.y + y * at - point.y) };
}

/** What a press at `point` takes, the ends before what lies under them. */
function holdAt(gradient: Gradient, point: Point, reach: number): Hold | undefined {
  const { start, end, side } = gradientEnds(gradient);
  const { stops } = gradient;
  const holds: Hold[] = [
    { kind: 'start', point: start, index: stops[0]!.at === 0 ? 0 : undefined },
    { kind: 'end', point: end, index: stops.at(-1)!.at === 1 ? stops.length - 1 : undefined },
    ...stops.map(({ at }, index): Hold => ({ kind: 'stop', index, point: placeAt(gradient, at) })),
    ...(gradient.kind === 'radial' ? [{ kind: 'side', point: side } satisfies Hold] : [])
  ];
  const away = ({ point: { x, y } }: Hold) => Math.hypot(x - point.x, y - point.y);
  // Sorting keeps the order of those that are as near.
  const [first] = holds.filter((hold) => away(hold) <= reach).sort((a, b) => away(a) - away(b));
  if (first) {
    return first;
  }

  const { at, distance } = nearest(gradient, point);
  return at > 0 && at < 1 && distance <= reach ? { kind: 'line', at, point: placeAt(gradient, at) } : undefined;
}

/** The colors of `gradient` with the one it shows at `at` as another of them, and which that is. */
function withColorAt({ stops }: Gradient, at: number): { stops: GradientStop[]; index: number } {
  const { color, alpha } = gradientColor(stops, at);
  const next = stops.findIndex((stop) => stop.at > at);
  const index = next < 0 ? stops.length : next;
  return { stops: [...stops.slice(0, index), { at, color, ...(alpha < 1 && { alpha }) }, ...stops.slice(index)], index };
}

/** `gradient` with one of its colors as near to `point` as the colors beside it let it go. */
function slid(gradient: Gradient, index: number, point: Point): Gradient {
  const { stops } = gradient;
  const at = Math.min(stops[index + 1]?.at ?? 1, Math.max(stops[index - 1]?.at ?? 0, nearest(gradient, point).at));
  return { ...gradient, stops: stops.map((stop, other) => (other === index ? { ...stop, at } : stop)) };
}

function withStop(gradient: Gradient, index: number | undefined, { color, alpha }: { color?: string; alpha?: number }): Gradient {
  return {
    ...gradient, stops: gradient.stops.map((stop, other) => {
      const { alpha: before = 1, ...rest } = stop;
      const covers = alpha ?? before;
      return other === index ? { ...rest, ...(color && { color }), ...(covers < 1 && { alpha: covers }) } : stop;
    })
  };
}

/** The outline of `shape`, or the box around text or its line, whose letters show by themselves. */
function outlineOf(shape: VectorShape): Point[][] {
  const { geometry, matrix } = shape;
  const drawn = geometry.kind !== 'text' ? shape : {
    matrix, geometry: geometry.line
      ? { kind: 'path' as const, subpaths: [geometry.line] }
      : { kind: 'rect' as const, width: geometry.width, height: geometry.height }
  };
  return placedOutline(drawn).filter(({ curves }) => curves.length).map(({ start, curves }) => [start, ...curves.flat()]);
}

/** The circle a radial gradient ends at, on the drawing. */
function circleOf({ kind, matrix }: Gradient): Point[] {
  const k = (4 / 3) * (Math.SQRT2 - 1);
  const points: [number, number][] = [[1, 0], [1, k], [k, 1], [0, 1], [-k, 1], [-1, k], [-1, 0], [-1, -k], [-k, -1], [0, -1], [k, -1], [1, -k], [1, 0]];
  return kind === 'radial' ? points.map(([x, y]) => applyMatrix(matrix, { x, y })) : [];
}

/** How far beside the marks on a gradient a press still takes them, in CSS pixels. */
const pressReach = 12;
/** How far a contact moves before it is a drag, in CSS pixels. */
const tapSlop = 4;
