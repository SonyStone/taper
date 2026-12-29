import { curvePoint } from './bezier';
import type { Brush, Sample } from './brush';
import { fitPath } from './pathFit';
import { pressureWidths } from './pressureWidths';
import { geometryMark, readTrace, writeTrace, type PenInput } from './penTrace';
import { applyMatrix, type ShapeMatrix } from './shapeMatrix';
import type { SymmetryTransform } from './symmetry';
import type { LineBrush } from './vectorBrush';
import { lineParts } from './vectorCorners';
import { placedLines, placedOutline, type VectorShape } from './vectorShapes';
import { alongCurve, createLineWidths } from './vectorWidths';

/** A shape of a layer of strokes: a line in one color that a brush paints, and nothing within it. */
export type BrushStroke = VectorShape & { stroke: { color: string; brush: LineBrush }; fill?: undefined };

/** Whether `shape` can be on a layer of strokes, which it can be on only. */
export function isBrushStroke(shape: VectorShape): shape is BrushStroke {
  return !!shape.stroke?.brush && typeof shape.stroke.color === 'string' && shape.fill === undefined && shape.opacity === undefined;
}

/**
 * The stroke that `input` makes, as it comes smoothed from the pen: a path of few points that goes where it went, with
 * the pressure as its width, and the trace of the pen, which it is painted from until the path is changed. Undefined
 * without a sample.
 */
export function penStroke(
  input: readonly PenInput[], { color, size, ...settings }: Brush, look: Omit<LineBrush, 'settings' | 'trace' | 'held' | 'duration' | 'painted'>, id: string
): BrushStroke | undefined {
  const samples = input.flatMap((packet) => ('samples' in packet ? packet.samples : []));
  const [first, last] = [samples[0], samples.at(-1)];
  if (!first || !last) {
    return undefined;
  }

  const nodes = fitPath(samples, Math.max(closeness, size * closenessOfSize));
  // A pen that stays in place marks it as hard as it ever pressed.
  const widths = nodes.length > 1
    ? pressureWidths(samples, lineParts({ closed: false, nodes }), false, { width: (pressure) => Math.min(1, Math.max(0, pressure)), evenness: pressureCloseness })
    : [{ at: 0, left: 1, right: 1 }].map((stop) => {
        const most = Math.max(...samples.map(({ pressure }) => pressure));
        return { ...stop, left: most, right: most };
      });
  const held = heldBy(samples);
  const geometry: BrushStroke['geometry'] = { kind: 'path', subpaths: [{ closed: false, nodes, ...(widths.some(({ left }) => left !== 1) && { widths }) }] };
  return {
    id, matrix: [1, 0, 0, 1, 0, 0], geometry,
    stroke: {
      color, width: size,
      brush: { ...look, settings, trace: { of: geometryMark(geometry), input: writeTrace(input) }, ...(held && { held }), duration: Math.max(0, last.time - first.time) }
    }
  };
}

/** How far the path may stray from the pen, in pixels and as a share of the brush, and its width from the pressure. */
const closeness = 0.5;
const closenessOfSize = 0.02;
const pressureCloseness = 0.03;

/** How a pen that tells it was held, on average. */
function heldBy(samples: readonly Sample[]): LineBrush['held'] {
  const told = samples.filter(({ tiltX, tiltY, rotation }) => tiltX || tiltY || rotation);
  if (!told.length) {
    return undefined;
  }

  const mean = (read: (sample: Sample) => number | undefined) => told.reduce((sum, sample) => sum + (read(sample) ?? 0), 0) / told.length;
  // Angles are averaged as directions, since a pen turned past the start of the circle is still held alike.
  const turn = Math.atan2(mean(({ rotation = 0 }) => Math.sin((rotation * Math.PI) / 180)), mean(({ rotation = 0 }) => Math.cos((rotation * Math.PI) / 180)));
  return {
    tiltX: mean(({ tiltX }) => tiltX), tiltY: mean(({ tiltY }) => tiltY),
    ...(told.some(({ rotation }) => rotation) && { rotation: ((turn * 180) / Math.PI + 360) % 360 })
  };
}

/** The trace that `stroke` is painted from, if its line is still the one the pen drew. */
function traceOf({ geometry, stroke: { brush: { trace } } }: BrushStroke): PenInput[] | undefined {
  return trace && trace.of === geometryMark(geometry) ? readTrace(trace.input) : undefined;
}

/** `stroke` without the trace of a line that was changed since. */
export function withoutStaleTrace(stroke: BrushStroke): BrushStroke {
  const { trace, ...brush } = stroke.stroke.brush;
  return trace && trace.of !== geometryMark(stroke.geometry) ? { ...stroke, stroke: { ...stroke.stroke, brush } } : stroke;
}

/**
 * What a pen does to paint `stroke`: what it did as it drew it, or for a line that was changed since a contact for each of its lines, with their widths as the pressure and the size that
 * the widest place has under full pressure. A line of one point is a dab. Where the stroke is turned or mirrored as a
 * whole, the samples are those from before, and `turned` is where the marks of the brush go, so that its tip is turned
 * along with the line.
 */
export function lineStrokes(stroke: BrushStroke): { brush: Brush; contacts: PenInput[][]; turned?: SymmetryTransform } {
  const { width, color, brush: { settings, held, duration } } = stroke.stroke;
  const turned = turnOf(stroke.matrix);
  const trace = traceOf(stroke);
  if (trace) {
    const { matrix } = stroke;
    const contact = turned ? trace : trace.map((packet) => (
      'samples' in packet ? { samples: packet.samples.map((sample) => ({ ...sample, ...applyMatrix(matrix, sample) })) } : packet
    ));
    return { brush: { ...settings, color, size: width }, contacts: [contact], ...(turned && { turned }) };
  }

  const placed = turned ? { ...stroke, matrix: [1, 0, 0, 1, 0, 0] as ShapeMatrix } : stroke;
  const lines = placedLines(placed);
  const outlines = placedOutline(placed);
  const widest = Math.max(1, ...lines.flatMap(({ widths = [] }) => widths.map(({ left, right }) => (left + right) / 2)));
  const contacts = lines.map(({ parts, closed, widths: stops = [] }, line) => {
    const widths = createLineWidths(parts, stops, closed);
    const pace = duration !== undefined && widths.whole > 0 ? duration / widths.whole : 1;
    const samples: Sample[] = [];
    const add = (point: { x: number; y: number }, along: { x: number; y: number }, at: number) => {
      const { left, right } = stops.length ? widths.sides(at) : { left: 1, right: 1 };
      const aside = ((left - right) / 4) * width;
      samples.push({
        x: point.x + along.y * aside, y: point.y - along.x * aside,
        pressure: (left + right) / 2 / widest, time: widths.lengthAt(at) * pace, ...held
      });
    };
    parts.forEach(({ curve, from, to }, index) => {
      const steps = Math.max(1, Math.ceil((widths.lengthAt(to) - widths.lengthAt(from)) / spacing));
      for (let step = index ? 1 : 0; step <= steps; step++) {
        add(curvePoint(curve, step / steps), alongCurve(curve, step / steps), from + ((to - from) * step) / steps);
      }
    });
    if (!parts.length) {
      const { left, right } = stops[0] ?? { left: 1, right: 1 };
      samples.push({ ...outlines[line]!.start, pressure: (left + right) / 2 / widest, time: 0, ...held });
    }

    return [{ samples }];
  });
  return { brush: { ...settings, color, size: width * widest }, contacts, ...(turned && { turned }) };
}

/** How far apart the places are that a line is followed by, in pixels of the drawing. */
const spacing = 2;

/** `matrix`, if all it does is to turn or mirror and to move; undefined for a plain move too, which needs no such care. */
function turnOf([a, b, c, d, x, y]: ShapeMatrix): SymmetryTransform | undefined {
  const near = (value: number, wanted: number) => Math.abs(value - wanted) < 1e-6;
  const rigid = near(a * a + b * b, 1) && near(c * c + d * d, 1) && near(a * c + b * d, 0);
  return rigid && !(near(a, 1) && near(d, 1)) ? { a, b, c, d, x, y } : undefined;
}
