import { curvePoint, nearestOnCurve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import { placedLines, type VectorShape } from '@taperpaint/core/vectorShapes';
import { alongCurve, createLineWidths, movedStops, type LinePart, type LineWidths, type Sides, type WidthStop } from '@taperpaint/core/vectorWidths';
import { createEffect, createMemo, createSignal } from 'solid-js';
import { openPath, type PathLine } from '../pen';
import type { PlacedShape, Shapes } from '../shapes';

/**
 * The width part of the shape tool: makes the line of the selected shape wider and thinner on its way. A drag away from
 * the line widens it there and one towards it makes it thinner, on both sides or on the pressed one alone; the ends of
 * a stop are dragged too, and its middle moves it along the line. A tap picks a stop, or puts one there. Each is one
 * undo step. Touch keeps navigating. Must be created within a Solid owner.
 */
export function createLineWidth(options: {
  /** The shape tool is active with widths chosen. */
  active: () => boolean;
  shapes: Pick<Shapes, 'held' | 'selected' | 'outlined' | 'select' | 'deselect' | 'show' | 'revert' | 'put'> & {
    canvasAction: Pick<Shapes['canvasAction'], 'enabled'>;
  };
  /** Where a pen or a mouse is over the drawing without pressing, if one is. */
  hovered: () => Point | undefined;
  /** CSS pixels a document pixel takes. */
  scale: () => number;
  canEdit: () => boolean;
}) {
  const { shapes } = options;
  const [oneSided, setOneSided] = createSignal(false);
  /** The picked stop: which of its line, by its place, since its number changes as others come and go. */
  const [picked, showPicked] = createSignal<StopRef>();
  let own: StopRef | undefined;
  let contact: Contact | undefined;

  createEffect(options.active, (active) => {
    if (!active) {
      contact = undefined;
      pick(undefined);
    }
  });

  const shown = createMemo(() => {
    const shape = options.active() ? shapes.selected() : undefined;
    return shape?.stroke && openPath(shape) ? marksOf(shape) : undefined;
  });

  return {
    /** What the canvas shows: the stops of the selected line, the picked one, and where a drag would hold it. */
    view: createMemo((): WidthView | undefined => {
      const marks = shown();
      const pointer = options.active() ? options.hovered() : undefined;
      const hold = marks && pointer && holdAt(marks, pointer, reach());
      const at = picked();
      return marks && {
        lines: marks.map(({ parts }) => parts.map(({ curve }) => curve)),
        stops: marks.flatMap(({ stops }, line) => stops.map((stop) => ({
          center: stop.center, left: stop.edges.left, right: stop.edges.right, picked: !!at && at.line === line && sameAt(stop.at, at.at)
        }))),
        ...(hold && { hover: hold.kind === 'line' ? hold.center : hold.kind === 'middle' ? hold.stop.center : hold.stop.edges[hold.side] })
      };
    }),
    /** Whether widths are being worked on, so that the shape's box has no handles. */
    works: () => shown() !== undefined,
    /** The width at the picked stop as a share of that of the whole line, of both sides together. */
    picked: () => {
      const stop = stopOf(shapes.selected(), picked());
      return options.active() && stop ? (stop.left + stop.right) / 2 : undefined;
    },
    /** Whether a drag changes only the side it is on. */
    oneSided,
    setOneSided(on: boolean) {
      setOneSided(on);
    },
    /** Whether the line has widths of its own. */
    varies: () => !!shown()?.some(({ stops }) => stops.length),
    /** Makes the picked stop `share` as wide as the whole line; `keep` false only shows it. */
    setWidth(share: number, keep = true) {
      const at = shapes.held();
      const stop = stopOf(at?.shape, own);
      if (at && own && stop) {
        const both = stop.left + stop.right;
        const grown = both ? { left: (stop.left * share * 2) / both, right: (stop.right * share * 2) / both } : { left: share, right: share };
        change(at, own.line, ({ widths = [] }) => widths.map((other) => (sameAt(other.at, own!.at) ? { ...other, ...grown } : other)), keep);
      }
    },
    revert: () => shapes.revert(),
    /** Takes the picked stop away; without any left the line is as wide as its stroke again. */
    remove() {
      const at = shapes.held();
      if (at && own) {
        const { line, at: place } = own;
        pick(undefined);
        change(at, line, ({ widths = [] }) => widths.filter((other) => !sameAt(other.at, place)));
      }
    },
    release: () => pick(undefined),
    /** Makes the ends of open lines pointed and closed ones thin at one place, or with `taper` false all of it even. */
    shape(taper: boolean) {
      const at = shapes.held();
      pick(undefined);
      if (at) {
        changeAll(at, (line) => (taper ? taperedStops(line) : []));
      }
    },
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'altKey' | 'pointerType'>) => options.active() && shapes.canvasAction.enabled(event),
      run(point: Point, { shiftKey }: { shiftKey: boolean }) {
        contact = undefined;
        const at = shapes.held();
        if (!options.canEdit()) {
          return;
        }

        const marks = at?.shape.stroke && openPath(at.shape) ? marksOf(at.shape) : undefined;
        contact = { from: point, at, hold: marks && holdAt(marks, point, reach()), single: shiftKey !== oneSided(), moved: false };
      },
      move(point: Point) {
        if (!contact) {
          return;
        }

        contact.moved ||= Math.hypot(point.x - contact.from.x, point.y - contact.from.y) * options.scale() > tapSlop;
        const { at, hold } = contact;
        if (contact.moved && at && hold) {
          const { line, at: place, widths } = dragged(hold, contact, point);
          contact.result = { line, widths };
          pick({ line, at: place });
          change(at, line, () => widths, false);
        }
      },
      end(cancelled: boolean) {
        const ended = contact;
        contact = undefined;
        if (!ended) {
          return;
        }

        const { at, hold, result } = ended;
        if (result && cancelled) {
          pick(undefined);
          void shapes.revert();
        } else if (result && at) {
          change(at, result.line, () => result.widths);
        } else if (!cancelled && !ended.moved) {
          if (hold && hold.kind !== 'line') {
            pick({ line: hold.line, at: hold.stop.at });
          } else if (hold && at) {
            pick({ line: hold.line, at: hold.at });
            change(at, hold.line, () => withStop(hold.mark, hold.at, hold.mark.widths.sides(hold.at)));
          } else {
            pick(undefined);
            const other = shapes.outlined(ended.from);
            void (other ? shapes.select(other) : shapes.deselect());
          }
        }
      }
    }
  };

  /** The stops that a drag of `hold` from where `contact` began to `point` makes, and where the one it holds then is. */
  function dragged(hold: Hold, { from, single }: Contact, point: Point): { line: number; at: number; widths: WidthStop[] } {
    const { line, mark } = hold;
    if (hold.kind === 'middle') {
      // A stop does not pass the ones next to it.
      const others = mark.stops.filter(({ at }) => at !== hold.stop.at);
      const [low, high] = [others.filter(({ at }) => at < hold.stop.at).at(-1)?.at ?? -apart, others.find(({ at }) => at > hold.stop.at)?.at ?? mark.count + apart];
      const at = Math.min(high - apart, Math.max(low + apart, nearestPlace(mark, point).at));
      return { line, at, widths: movedStops([...others.map(plain), { ...plain(hold.stop), at }], ({ at }) => at) };
    }

    const center = hold.kind === 'line' ? hold.center : hold.stop.center;
    const across = hold.kind === 'line' ? hold.across : hold.stop.across;
    const before = hold.kind === 'line' ? mark.widths.sides(hold.at) : hold.stop;
    const side = hold.kind === 'line' ? hold.pressed : hold.side;
    const way = side === 'left' ? 1 : -1;
    const off = ({ x, y }: Point) => ((x - center.x) * across.x + (y - center.y) * across.y) * way;
    const { half } = mark;
    const grown = (width: number) => {
      const next = Math.min(maxShare, Math.max(0, width + (off(point) - off(from)) / half));
      // As wide as the whole line, and nothing, are what a hand most often means.
      return [0, 1].find((share) => Math.abs(next - share) * half * options.scale() < snapReach) ?? next;
    };
    const next: Sides = single ? { left: before.left, right: before.right, [side]: grown(before[side]) } : { left: grown(before.left), right: grown(before.right) };
    return hold.kind === 'line'
      ? { line, at: hold.at, widths: withStop(mark, hold.at, next) }
      : { line, at: hold.stop.at, widths: mark.stops.map((stop) => ({ ...plain(stop), ...(stop.at === hold.stop.at && next) })) };
  }

  function change(at: PlacedShape, line: number, next: (line: PathLine) => readonly WidthStop[], keep = true) {
    changeLines(at, (own, index) => (index === line ? next(own) : own.widths ?? []), keep);
  }

  function changeAll(at: PlacedShape, next: (line: LineMarks) => readonly WidthStop[]) {
    const marks = marksOf(at.shape);
    changeLines(at, (_, index) => (marks[index]!.count ? next(marks[index]!) : []));
  }

  function changeLines({ layerId, shape }: PlacedShape, next: (line: PathLine, index: number) => readonly WidthStop[], keep = true) {
    const path = openPath(shape);
    if (!path) {
      return;
    }

    const changed = { layerId, shape: path.close(path.lines.map(({ widths: _, ...line }, index) => {
      const widths = next(path.lines[index]!, index);
      return { ...line, ...(widths.length && { widths }) };
    })) };
    if (keep) {
      void shapes.put(changed);
    } else {
      shapes.show(changed);
    }
  }

  function pick(next: StopRef | undefined) {
    own = next;
    showPicked(next);
  }

  function reach() {
    return pressReach / options.scale();
  }
}

export type LineWidth = ReturnType<typeof createLineWidth>;

/** What the canvas shows of the widths of a line. */
export type WidthView = {
  /** The curves of each line. */
  lines: readonly (readonly LinePart['curve'][])[];
  stops: readonly { center: Point; left: Point; right: Point; picked: boolean }[];
  /** What a press would take hold of. */
  hover?: Point;
};

type StopRef = { line: number; at: number };
/** A stop where it lies on the drawing: on the line, and on its left and right edge. `across` is the unit vector to its left. */
type PlacedStop = WidthStop & { center: Point; edges: { left: Point; right: Point }; across: Point };
type LineMarks = {
  parts: readonly LinePart[]; closed: boolean; widths: LineWidths; stops: readonly PlacedStop[];
  /** How many curves the line has. */
  count: number;
  /** Half the width of its stroke. */
  half: number;
};
type Hold = { line: number; mark: LineMarks } & (
  | { kind: 'middle'; stop: PlacedStop }
  | { kind: 'edge'; stop: PlacedStop; side: 'left' | 'right' }
  | { kind: 'line'; at: number; center: Point; across: Point; pressed: 'left' | 'right' }
);
type Contact = {
  from: Point; at: PlacedShape | undefined; hold: Hold | undefined; moved: boolean;
  /** Only the pressed side changes. */
  single: boolean;
  result?: { line: number; widths: readonly WidthStop[] };
};

/** The lines of `shape` with their stops on the drawing. */
function marksOf(shape: VectorShape): LineMarks[] {
  const half = shape.stroke!.width / 2;
  return placedLines(shape).map(({ parts, closed, widths: stops = [] }) => ({
    parts, closed, half, widths: createLineWidths(parts, stops, closed),
    count: parts.length ? Math.round(parts.at(-1)!.to - parts[0]!.from) : 0,
    stops: stops.map((stop) => {
      const { center, across } = placeOn(parts, stop.at);
      const edge = (off: number) => ({ x: center.x + across.x * off, y: center.y + across.y * off });
      return { ...stop, center, across, edges: { left: edge(stop.left * half), right: edge(-stop.right * half) } };
    })
  }));
}

/** Where on the drawing the place `at` of a line is, and which way its left. */
function placeOn(parts: readonly LinePart[], at: number): { center: Point; across: Point } {
  const last = parts.at(-1)!;
  const place = at > last.to ? at - Math.round(last.to - parts[0]!.from) : at;
  const { curve, from, to } = parts.find((part) => place >= part.from && place <= part.to) ?? last;
  const t = Math.min(1, Math.max(0, (place - from) / (to - from || 1)));
  const { x, y } = alongCurve(curve, t);
  return { center: curvePoint(curve, t), across: { x: y, y: -x } };
}

function nearestPlace({ parts, count }: LineMarks, point: Point): { at: number; distance: number } {
  let best = { at: 0, distance: Infinity };
  for (const { curve, from, to } of parts) {
    const { t, distance } = nearestOnCurve(curve, point);
    if (distance < best.distance) {
      best = { at: from + (to - from) * t, distance };
    }
  }

  return best.at < 0 ? { ...best, at: best.at + count } : best;
}

/** What of the lines a press at `point` takes: the edge or the middle of a stop, or else the line itself. */
function holdAt(marks: readonly LineMarks[], point: Point, reach: number): Hold | undefined {
  const near = (to: Point) => Math.hypot(to.x - point.x, to.y - point.y);
  const sideOf = (center: Point, across: Point) => ((point.x - center.x) * across.x + (point.y - center.y) * across.y >= 0 ? 'left' : 'right');
  const [first] = marks.flatMap((mark, line) => mark.stops.flatMap((stop): { hold: Hold & { stop: PlacedStop }; distance: number }[] => [
    { hold: { kind: 'middle', line, mark, stop }, distance: near(stop.center) },
    { hold: { kind: 'edge', line, mark, stop, side: 'left' }, distance: near(stop.edges.left) },
    { hold: { kind: 'edge', line, mark, stop, side: 'right' }, distance: near(stop.edges.right) }
  ])).filter(({ distance }) => distance <= reach).sort((a, b) => a.distance - b.distance);
  if (first) {
    const { line, mark, stop } = first.hold;
    // Where a line is thin all three are one place, and a drag from there is to make it wider.
    return (stop.left + stop.right) * mark.half < reach ? { kind: 'edge', line, mark, stop, side: sideOf(stop.center, stop.across) } : first.hold;
  }

  const [nearest] = marks.map((mark, line) => ({ mark, line, ...nearestPlace(mark, point) })).filter(({ mark }) => mark.count)
    .sort((a, b) => a.distance - b.distance);
  if (!nearest) {
    return undefined;
  }

  const { mark, line, at, distance } = nearest;
  const { center, across } = placeOn(mark.parts, at);
  const pressed = sideOf(center, across);
  return distance <= reach + mark.widths.sides(at)[pressed] * mark.half ? { kind: 'line', line, mark, at, center, across, pressed } : undefined;
}

/**
 * The stops of a line with one more. The first of a line that was even so far gets others where the line keeps its
 * width: at its ends, or opposite on a closed one.
 */
function withStop({ stops, closed, count, widths }: LineMarks, at: number, sides: Sides): WidthStop[] {
  const full = (at: number) => ({ at, left: 1, right: 1 });
  const others = stops.length ? stops.map(plain)
    : closed ? [full(widths.placeAt((widths.lengthAt(at) + widths.whole / 2) % widths.whole))] : [full(0), full(count)];
  return movedStops([...others.filter((other) => Math.abs(other.at - at) > apart), { at, ...sides }], ({ at }) => at);
}

/** Widths that come to a point at both ends of a line, or make a closed one thin where it starts. */
function taperedStops({ closed, count, widths }: LineMarks): WidthStop[] {
  const stop = (share: number, width: number) => ({ at: share < 1 ? widths.placeAt(share * widths.whole) : count, left: width, right: width });
  return closed ? [stop(0, 0.15), stop(0.5, 1)] : [stop(0, 0), stop(0.35, 1), stop(0.65, 1), stop(1, 0)];
}

function stopOf(shape: VectorShape | undefined, at: StopRef | undefined): WidthStop | undefined {
  return shape && at && openPath(shape)?.lines[at.line]?.widths?.find((stop) => sameAt(stop.at, at.at));
}

function plain({ at, left, right }: WidthStop): WidthStop {
  return { at, left, right };
}

function sameAt(a: number, b: number) {
  return Math.abs(a - b) < 1e-9;
}

/** How near two stops may come to each other, as a share of a curve. */
const apart = 0.01;
/** How many times the width of its stroke a line may get at a place. */
export const maxShare = 10;
/** How far beside a line or the marks on it a press still takes them, in CSS pixels. */
const pressReach = 11;
/** How near to nothing and to the whole width a drag snaps to them, in CSS pixels. */
const snapReach = 2.5;
/** How far a contact moves before it is a drag, in CSS pixels. */
const tapSlop = 4;
