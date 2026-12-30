import { defaultBrush, type Sample } from '@taperpaint/core/brush';
import type { Curve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import type { CanvasContact } from '@taperpaint/core/input';
import { fitPath } from '@taperpaint/core/pathFit';
import { pressureWidths, widthOf } from '@taperpaint/core/pressureWidths';
import { studioProcessors, type StrokeProcessor } from '@taperpaint/core/strokeProcessors';
import { defaultStrokeSettings } from '@taperpaint/core/strokeSettings';
import { lineParts } from '@taperpaint/core/vectorCorners';
import type { VectorNode, VectorShape } from '@taperpaint/core/vectorShapes';
import { createEffect, createMemo, createSignal } from 'solid-js';
import { joinedWidths, openPath, reversed, type PathLine } from '../pen';
import type { Shapes, VectorLayerView } from '../shapes';
import { createTrimmer, type Trimmer } from './createTrimmer';

/**
 * The pencil of the shape tool: a line drawn by hand becomes a clean path with few points. A line started at an end of
 * the selected one, which the one drawn last is, goes on with it, and one brought back to its start is closed. A pen
 * makes it wider by pressing more, unless the settings say otherwise. With
 * `cuts` on, or Shift held, a sweep takes away the pieces of lines it goes over, each as far as the next crossing; see
 * `createTrimmer`. Each is one undo step. Touch keeps navigating. Must be created within a Solid owner.
 */
export function createPencil(options: {
  /** The shape tool is active with the pencil chosen. */
  active: () => boolean;
  shapes: Pick<Shapes, 'held' | 'selected' | 'find' | 'put' | 'add' | 'draw' | 'deselect' | 'nextPaint' | 'replace' | 'settings'> & {
    canvasAction: Pick<Shapes['canvasAction'], 'enabled'>;
  };
  /** The vector layers that show, bottom to top. */
  layers: () => readonly VectorLayerView[];
  activeLayer: () => string;
  /** Where a pen or a mouse is over the drawing without pressing, if one is. */
  hovered: () => Point | undefined;
  /** CSS pixels a document pixel takes. */
  scale: () => number;
  canEdit: () => boolean;
}) {
  const { shapes } = options;
  const [cuts, setCuts] = createSignal(false);
  const [sweep, setSweep] = createSignal<{ way: readonly Point[]; picked: readonly Curve[][] }>();
  /** Where letting go now would close the line, or join it to the other end of the one it goes on with. */
  const [closing, setClosing] = createSignal<Point>();
  let contact: Drawing | Sweeping | undefined;

  createEffect(options.active, (active) => {
    if (!active) {
      drop();
      setCuts(false);
    }
  });

  return {
    /** Whether a drag cuts lines instead of drawing one. */
    cuts,
    setCuts(on: boolean) {
      setCuts(on);
    },
    /** What the canvas shows besides the line being drawn. */
    view: createMemo((): PencilView | undefined => {
      if (!options.active()) {
        return undefined;
      }

      const swept = sweep();
      const ends = cuts() || swept ? [] : endsOf(shapes.selected());
      const pointer = options.hovered();
      const under = pointer && ends.find(({ point }) => away(point, pointer) <= endReach / options.scale());
      return { ends: ends.map(({ point }) => point), ...(swept && { sweep: swept }), ...(closing() && { closing: closing() }), ...(under && { goesOn: under.point }) };
    }),
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'altKey' | 'pointerType'>) => options.active() && shapes.canvasAction.enabled(event),
      run(point: Point, { shiftKey, samples }: Pick<CanvasContact, 'shiftKey' | 'samples'>) {
        drop();
        if (!options.canEdit()) {
          return;
        }

        if (cuts() || shiftKey) {
          contact = beginSweep(point);
          return;
        }

        const shape = shapes.held()?.shape;
        const end = endsOf(shape).find((end) => away(end.point, point) <= endReach / options.scale());
        const processor = studioProcessors.stabilizer(
          { ...defaultBrush(), stroke: { ...defaultStrokeSettings(), mode: 'stabilizer', stabilizer: shapes.settings().smoothing } }, options.scale()
        );
        contact = { kind: 'draw', id: crypto.randomUUID(), processor, start: point, points: processor.add(samples), ...(end && { end }) };
      },
      move(point: Point, { samples }: Pick<CanvasContact, 'samples'>) {
        if (contact?.kind === 'sweep') {
          contact.way.push(...samples.map(({ x, y }) => ({ x, y })));
          goOn(contact);
          setSweep({ way: [...contact.way], picked: contact.trimmer?.picked() ?? [] });
        } else if (contact) {
          contact.points.push(...contact.processor.add(samples));
          const shown = [...contact.points, ...contact.processor.preview()];
          const goal = goalOf(contact, shown);
          setClosing(goal && away(goal, point) <= endReach / options.scale() ? goal : undefined);
          if (shown.length > 1) {
            const paint = contact.end?.shape ?? shapes.nextPaint();
            // A drawing bends along the path that will be kept, not along every shake of the hand.
            shapes.draw(shapeOf(contact.id, paint, paint.stroke?.art ? fitted(shown, false) : asDrawn(shown, 1 / options.scale(), widens(shown))));
          }
        }
      },
      end(cancelled: boolean) {
        const ended = contact;
        contact = undefined;
        setClosing(undefined);
        if (cancelled || !ended) {
          drop();
        } else if (ended.kind === 'sweep') {
          void cut(ended);
        } else {
          keep(ended);
        }
      }
    }
  };

  function drop() {
    contact = undefined;
    setSweep(undefined);
    setClosing(undefined);
    shapes.draw(undefined);
  }

  /** Makes a path of what was drawn. */
  function keep({ id, processor, points, start, end }: Drawing) {
    const drawn: Sample[] = [...points, ...processor.finish()];
    const last = drawn.at(-1);
    if (!last || drawn.every((point) => away(point, start) * options.scale() <= tapSlop)) {
      shapes.draw(undefined);
      shapes.deselect();
      return;
    }

    const reach = endReach / options.scale();
    const goal = goalOf({ points: drawn, start, end }, drawn);
    const closes = !!goal && away(goal, last) <= reach;
    const closed = closes && !end;
    const line = fitted(drawn, closed);
    if (!end) {
      void shapes.add(shapeOf(id, shapes.nextPaint(), line));
      return;
    }

    shapes.draw(undefined);
    const held = shapes.find(end.shape.id);
    const path = held && openPath(held.shape);
    if (held && path) {
      const before = path.lines[end.line]!;
      const lines = path.lines.with(end.line, goneOn(end.first ? reversed(before) : before, line, closes));
      void shapes.put({ layerId: held.layerId, shape: path.close(lines) });
    }
  }

  /** The path of few points that a line drawn like this becomes. */
  function fitted(drawn: readonly Sample[], closed: boolean): PathLine {
    const nodes = fitPath(drawn, precision(shapes.settings().smoothing) / options.scale(), closed);
    return { closed, nodes, ...(widens(drawn) && { widths: pressureWidths(drawn, lineParts({ closed, nodes }), closed) }) };
  }

  /** Whether a line drawn like this is as wide as the pen pressed. */
  function widens(drawn: readonly Sample[]) {
    return shapes.settings().pressure && drawn[0]?.pointerType === 'pen';
  }

  /** The place that the line would end at if it came near: its own start, or the other end of the line it goes on with. */
  function goalOf({ start, end }: Pick<Drawing, 'points' | 'start' | 'end'>, drawn: readonly Point[]): Point | undefined {
    const far = drawn.some((point) => away(point, start) * options.scale() > leastRound);
    return far ? (end ? end.other : drawn[0]) : undefined;
  }

  function beginSweep(point: Point): Sweeping {
    const layers = options.layers();
    // The active layer, or else the topmost one with shapes.
    const layer = layers.find(({ id }) => id === options.activeLayer()) ?? layers.at(-1);
    const sweeping: Sweeping = { kind: 'sweep', way: [point], swept: 0, layerId: layer?.id, ready: createTrimmer(layer?.shapes ?? []) };
    void sweeping.ready.then((trimmer) => {
      sweeping.trimmer = trimmer;
    });
    return sweeping;
  }

  /** Has the trimmer follow what was swept since it last did. */
  function goOn(sweeping: Sweeping) {
    if (sweeping.trimmer) {
      sweeping.way.slice(sweeping.swept).forEach((point) => sweeping.trimmer!.sweep(point));
      sweeping.swept = sweeping.way.length;
    }
  }

  async function cut(sweeping: Sweeping) {
    const trimmer = await sweeping.ready;
    sweeping.trimmer = trimmer;
    if (sweeping.way.every((point) => away(point, sweeping.way[0]!) * options.scale() <= tapSlop)) {
      trimmer.touch(sweeping.way[0]!, tapReach / options.scale());
    } else {
      goOn(sweeping);
    }

    const result = trimmer.trim();
    if (result && sweeping.layerId !== undefined) {
      shapes.deselect();
      await shapes.replace(sweeping.layerId, result.ids, result.shapes, { select: false });
    }

    // Another sweep may be under way.
    if (contact?.kind !== 'sweep') {
      setSweep(undefined);
    }
  }
}

export type Pencil = ReturnType<typeof createPencil>;

/** What the canvas shows of the pencil besides the line being drawn. */
export type PencilView = {
  /** The ends of the selected line, which a new one can go on from, and the one under the pointer. */
  ends: readonly Point[];
  goesOn?: Point;
  /** Where letting go closes the line. */
  closing?: Point | undefined;
  /** The way of a sweep and the pieces it takes. */
  sweep?: { way: readonly Point[]; picked: readonly Curve[][] };
};

/** An end of a line, and the other one of it. */
type End = { shape: VectorShape; line: number; first: boolean; point: Point; other: Point };
type Drawing = { kind: 'draw'; id: string; processor: StrokeProcessor; start: Point; points: Sample[]; end?: End };
type Sweeping = {
  kind: 'sweep'; way: Point[]; /** How many points of the way the trimmer has seen. */ swept: number;
  layerId: string | undefined; ready: Promise<Trimmer>; trimmer?: Trimmer;
};

/** The ends of the open lines of `shape`. */
function endsOf(shape: VectorShape | undefined): End[] {
  return shape?.stroke ? (openPath(shape)?.lines ?? []).flatMap(({ closed, nodes }, line): End[] => {
    const [first, last] = [nodes[0]!, nodes.at(-1)!];
    return closed || nodes.length < 2 ? [] : [{ shape, line, first: false, point: last, other: first }, { shape, line, first: true, point: first, other: last }];
  }) : [];
}

/** `line` with what was drawn from its last point, going on without a bend where the hand did, and closed if `closes`. */
function goneOn(line: PathLine, added: PathLine, closes: boolean): PathLine {
  const drawn = added.nodes;
  const widths = joinedWidths(line, added);
  const joint = line.nodes.at(-1)!;
  const [{ out }, ...others] = drawn as [VectorNode, ...VectorNode[]];
  const before = joint.in ?? line.nodes.at(-2)!.out ?? line.nodes.at(-2)!;
  const start = drawn[0]!;
  const handle = out && { x: joint.x + out.x - start.x, y: joint.y + out.y - start.y };
  const through = handle && unbent(before, joint, handle);
  const { smooth: _, ...place } = joint;
  const nodes = [
    ...line.nodes.slice(0, -1), { ...place, ...(handle && { out: through ?? handle }), ...(through && { smooth: true }) }, ...others
  ];
  if (!closes) {
    return { closed: false, nodes, ...widths };
  }

  const { in: into } = nodes.pop()!;
  return { closed: true, ...widths, nodes: [{ ...nodes[0]!, ...(into && { in: into }) }, ...nodes.slice(1)] };
}

/** `handle` turned to go straight on from `before` through `at`, if it nearly does. */
function unbent(before: Point, at: Point, handle: Point): Point | undefined {
  const [a, b] = [{ x: at.x - before.x, y: at.y - before.y }, { x: handle.x - at.x, y: handle.y - at.y }];
  const [long, length] = [Math.hypot(a.x, a.y), Math.hypot(b.x, b.y)];
  return long && a.x * b.x + a.y * b.y > nearlyStraight * long * length ? { x: at.x + (a.x / long) * length, y: at.y + (a.y / long) * length } : undefined;
}

/** The line as it was drawn, for as long as it is: points at least `step` apart, joined straight. */
function asDrawn(drawn: readonly Sample[], step: number, widens: boolean): PathLine {
  const shown = drawn.filter((point, index) => !index || index === drawn.length - 1 || index % 2 === 0 || away(point, drawn[index - 1]!) >= step);
  return {
    closed: false, nodes: shown.map(({ x, y }) => ({ x, y })),
    ...(widens && { widths: shown.map(({ pressure }, at) => ({ at, left: widthOf(pressure), right: widthOf(pressure) })) })
  };
}

function shapeOf(id: string, paint: Pick<VectorShape, 'fill' | 'stroke' | 'opacity'>, { closed, nodes, widths }: PathLine): VectorShape {
  const { x, y } = nodes[0]!;
  const local = (point: Point) => ({ x: point.x - x, y: point.y - y });
  const { fill, stroke, opacity } = paint;
  return {
    id, matrix: [1, 0, 0, 1, x, y], ...(fill && { fill }), ...(stroke && { stroke }), ...(opacity !== undefined && { opacity }),
    geometry: { kind: 'path', subpaths: [{
      closed, ...(widths && { widths: [...widths] }), nodes: nodes.map((node) => ({ ...node, ...local(node), ...(node.in && { in: local(node.in) }), ...(node.out && { out: local(node.out) }) }))
    }] }
  };
}

function away(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** How far the path may lie from what was drawn, in CSS pixels: more smoothing also makes for fewer points. */
function precision(smoothing: number) {
  return 0.8 + smoothing * 0.12;
}

/** How near to an end a line goes on from it or closes, in CSS pixels. */
const endReach = 12;
/** How far a line goes before coming back to its start closes it, in CSS pixels. */
const leastRound = 40;
/** How near to a line a tap takes a piece of it, in CSS pixels. */
const tapReach = 10;
/** How far a contact moves before it is a drag, in CSS pixels. */
const tapSlop = 4;
/** The cosine of the angle under which a line goes on without a bend, about 25°. */
const nearlyStraight = 0.9;
