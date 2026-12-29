import type { CanvasMark, LabelMark, MarkColor, PictureMark } from '../canvasMarks';
import { pointShapes } from '../canvasMarks';

/**
 * Turns marks into what the GPU draws at once: instances of strokes and points, triangles of areas, and textures, with
 * the runs of each that keep their order.
 */
export function markInstances(marks: readonly CanvasMark[]) {
  const strokes: number[] = [];
  const points: number[] = [];
  const areas: number[] = [];
  const textures: (LabelMark | PictureMark)[] = [];
  const runs: MarkRun[] = [];

  const add = (kind: MarkRun['kind'], count: number, bend = 0) => {
    const last = runs.at(-1);
    if (last?.kind === kind && kind !== 'texture') {
      last.count += count;
      last.bend = Math.max(last.bend, bend);
    } else if (count) {
      const data = { stroke: strokes.length / strokeFloats, point: points.length / pointFloats, area: areas.length / areaFloats, texture: textures.length };
      runs.push({ kind, first: data[kind] - count, count, bend });
    }
  };

  for (const mark of marks) {
    switch (mark.kind) {
      case 'line': {
        // A point given twice in a row would have no direction to join its lines in.
        const at = pairs(mark.points).filter((point, index, all) => !index || apart(point, all[index - 1]!));
        while (mark.closed && at.length > 1 && !apart(at[0]!, at.at(-1)!)) {
          at.pop();
        }

        const joined = mark.closed ? [...at, at[0]!] : at;
        let along = 0;
        for (let index = 0; index < joined.length - 1; index++) {
          const [from, to] = [joined[index]!, joined[index + 1]!];
          const before = index ? joined[index - 1]! : mark.closed ? at.at(-1)! : from;
          const after = joined[index + 2] ?? (mark.closed ? at[1]! : to);
          straight(from, to, before, after, mark, mark.dash, along);
          along += Math.hypot(to[0] - from[0], to[1] - from[1]);
        }
        add('stroke', joined.length - 1);
        break;
      }

      case 'segments': {
        for (let index = 0; index < mark.points.length; index += 4) {
          const [x0, y0, x1, y1] = mark.points.slice(index, index + 4) as [number, number, number, number];
          straight([x0, y0], [x1, y1], [x0, y0], [x1, y1], mark, mark.dash, 0);
        }
        add('stroke', mark.points.length / 4);
        break;
      }

      case 'curve': {
        const at = pairs(mark.points);
        const curves = (at.length - 1) / 3;
        let bend = 0;
        for (let index = 0; index < curves; index++) {
          const [a, b, c, d] = at.slice(index * 3, index * 3 + 4) as [Pair, Pair, Pair, Pair];
          const before = index ? arrival(at, index - 1) : mark.closed ? arrival(at, curves - 1) : a;
          const after = index < curves - 1 ? departure(at, index + 1) : mark.closed ? departure(at, 0) : d;
          strokes.push(...a, ...d, ...b, ...c, ...before, ...after, ...rgba(mark.color), mark.width, 0, 0, 0, 0, 0, 0, 0);
          bend = Math.max(bend, bendOf(a, b, c), bendOf(b, c, d));
        }
        add('stroke', curves, bend);
        break;
      }

      case 'stem':
        strokes.push(...mark.at, ...mark.at, ...mark.at, ...mark.at, ...mark.at, ...mark.at, ...rgba(mark.color), mark.width, 0, 0, 0, ...mark.offset, 0, 0);
        add('stroke', 1);
        break;

      case 'area': {
        const at = pairs(mark.points);
        const color = rgba(mark.color);
        for (let index = 1; index < at.length - 1; index++) {
          for (const corner of [at[0]!, at[index]!, at[index + 1]!]) {
            areas.push(...corner, 0, 0, ...color);
          }
        }
        add('area', (at.length - 2) * 3);
        break;
      }

      case 'points': {
        const { within } = mark;
        const look = [
          ...(mark.offset ?? [0, 0]), ...rgba(mark.fill ?? '#00000000'), ...rgba(mark.color ?? '#00000000'),
          ...(within ? [within.left, within.top, within.left + within.width, within.top + within.height] : [-far, -far, far, far]),
          mark.size, mark.color ? (mark.width ?? 0) : 0, pointShapes.indexOf(mark.shape), 0
        ];
        for (const at of pairs(mark.points)) {
          points.push(...at, ...look);
        }
        add('point', mark.points.length / 2);
        break;
      }

      case 'label':
      case 'picture':
        textures.push(mark);
        add('texture', 1);
    }
  }

  return { strokes: new Float32Array(strokes), points: new Float32Array(points), areas: new Float32Array(areas), textures, runs };

  function straight(from: Pair, to: Pair, before: Pair, after: Pair, { color, width }: { color: MarkColor; width: number }, dash: readonly [number, number] | undefined, along: number) {
    const third = (t: number): Pair => [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
    strokes.push(...from, ...to, ...third(1 / 3), ...third(2 / 3), ...before, ...after, ...rgba(color), width, dash?.[0] ?? 0, dash?.[1] ?? 0, along, 0, 0, 0, 0);
  }
}

/** Instances, or vertices of areas, drawn at once. `bend` says how far the strokes are from straight; see {@link strokeSteps}. */
export type MarkRun = { kind: 'stroke' | 'point' | 'area' | 'texture'; first: number; count: number; bend: number };

export const strokeFloats = 24;
export const pointFloats = 20;
export const areaFloats = 8;

/**
 * Straight pieces that draw a curve of this `bend`, at `zoom` CSS pixels per document pixel, no further than
 * {@link strokeError} from it. The vertex shader takes as many for each curve; this is for the one that needs most.
 */
export function strokeSteps(bend: number, zoom: number) {
  return Math.min(maxStrokeSteps, Math.max(1, Math.ceil(Math.sqrt((0.75 * bend * zoom) / strokeError))));
}

/** CSS pixels. */
export const strokeError = 0.1;
export const maxStrokeSteps = 256;

type Pair = [x: number, y: number];

function pairs(points: readonly number[]): Pair[] {
  return Array.from({ length: points.length / 2 }, (_, index) => [points[index * 2]!, points[index * 2 + 1]!]);
}

/** Of three control points in a row, the second difference that bounds how far a curve is from its pieces. */
function bendOf(a: Pair, b: Pair, c: Pair) {
  return Math.hypot(a[0] - 2 * b[0] + c[0], a[1] - 2 * b[1] + c[1]);
}

/** The last point before the end of curve `index` that is apart from it: where the curve comes from. */
function arrival(at: readonly Pair[], index: number): Pair {
  const [a, b, c, d] = at.slice(index * 3, index * 3 + 4) as [Pair, Pair, Pair, Pair];
  return [c, b].find((point) => apart(point, d)) ?? a;
}

/** The first point after the start of curve `index` that is apart from it: where the curve goes to. */
function departure(at: readonly Pair[], index: number): Pair {
  const [a, b, c, d] = at.slice(index * 3, index * 3 + 4) as [Pair, Pair, Pair, Pair];
  return [b, c].find((point) => apart(point, a)) ?? d;
}

function apart(a: Pair, b: Pair) {
  return a[0] !== b[0] || a[1] !== b[1];
}

/** Premultiplied components from 0 to 1. */
export function rgba(color: MarkColor): [number, number, number, number] {
  const part = (at: number) => Number.parseInt(color.slice(at, at + 2), 16) / 255;
  const alpha = color.length > 7 ? part(7) : 1;
  return [part(1) * alpha, part(3) * alpha, part(5) * alpha, alpha];
}

/** CSS pixels no canvas reaches: marks without `within` stay where they are. */
const far = 1e9;
