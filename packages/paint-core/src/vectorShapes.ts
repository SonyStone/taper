import { z } from 'zod';
import { curvePoint } from './bezier';
import type { Point } from './camera';
import { applyMatrix, invertMatrix, multiplyMatrix, type ShapeMatrix } from './shapeMatrix';
import { artAlong, artSchema, mirroredArt } from './vectorArt';
import { lineBrushSchema, type LineBrush } from './vectorBrush';
import { cornerKinds, lineCurves, lineParts, partCurves } from './vectorCorners';
import { dashesOf, dashSchema, type Dash } from './vectorDashes';
import { colorSchema as color, isGradient, movedPaint, paintSchema, type Paint } from './vectorPaint';
import { textCourse } from './vectorTextLine';
import { createLineWidths, lineBand, linePart, type LinePart, type LineWidths, type WidthStop } from './vectorWidths';

const finite = z.number().finite();
const point = z.object({ x: finite, y: finite });
const length = finite.min(0).max(1_000_000);
/** How many characters one text holds. */
export const maxTextLength = 20_000;

/**
 * A point of a path. `in` and `out` are where its curves are pulled to, before and after it; the path is straight
 * towards a side that has neither its own nor the other point's. Through a `smooth` one the path goes without a bend,
 * and stays so while it is edited. A bend may have a `corner`: the outline rounds or cuts it as far as there is room for
 * `radius`, and the point stays where it is; see `lineCurves`.
 */
const nodeSchema = point.extend({
  in: point.optional(), out: point.optional(), smooth: z.boolean().optional(),
  corner: z.object({ radius: length, kind: z.enum(cornerKinds) }).optional()
});

/**
 * A stretch of text that looks different from the rest: from `start` up to `end`, as offsets into the text, it has what
 * is named here and shares everything else.
 */
const spanSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  font: z.string().min(1).max(200).optional(),
  size: finite.positive().max(100_000).optional(),
  weight: z.number().int().min(1).max(1000).optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  strike: z.boolean().optional(),
  tracking: finite.min(-1).max(10).optional(),
  /** Its color, or null for hollow letters. */
  fill: color.nullable().optional()
});

/**
 * Text and how it was laid out, in a box from (0, 0) to its width and height. The letters come along as outlines, so
 * that the drawing shows the same wherever it is opened and nothing but the text tool, which lays the text out anew
 * when it changes, needs the fonts.
 */
const textSchema = z.object({
  kind: z.literal('text'),
  /** What was typed; lines end with `\n`. */
  text: z.string().max(maxTextLength),
  /** The family of its letters: `sans`, `serif` or `mono` for one that comes with the text tool, or else its name. */
  font: z.string().min(1).max(200),
  /** Size of the letters, their em. The lines are `lineHeight` times that apart, or more where a line has larger letters. */
  size: finite.positive().max(100_000),
  lineHeight: finite.positive().max(10),
  align: z.enum(['left', 'center', 'right']),
  bold: z.boolean().optional(),
  /** How heavy the letters are, from 1 to 1000, where that is neither 400 nor the 700 of `bold`. */
  weight: z.number().int().min(1).max(1000).optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  strike: z.boolean().optional(),
  /** Space added after each letter, as a share of the size. */
  tracking: finite.min(-1).max(10).optional(),
  /** Where the text looks different, from its start to its end. */
  spans: z.array(spanSchema).max(20_000).optional(),
  /** Lines break to fit `width`. Without it they end only where the text says so, and `width` is that of the longest. */
  wraps: z.boolean().optional(),
  width: length,
  height: length,
  /**
   * The line it stands on, in the same space; see `textCourse`. Everything else is as without one, so that the line can
   * change by itself. The place `at`, a share of its length, is where text that goes left starts, or its middle or end.
   */
  line: z.object({
    closed: z.boolean(), nodes: z.array(nodeSchema).min(1).max(20_000), at: finite.min(0).max(1),
    /** It goes against the line, on the other side of it. */
    flipped: z.boolean().optional(),
    /** How far over the line it stands. */
    lift: finite.min(-1_000_000).max(1_000_000).optional()
  }).optional(),
  /**
   * The letters used, each once: its contours as `[x, y, cx, cy, x, y, …]`, a start and then quadratic curves of a
   * control point and an end, in ems with y down from the baseline.
   */
  outlines: z.array(z.array(z.array(finite).min(6).refine((values) => values.length % 4 === 2)).max(5_000)).max(60_000),
  /**
   * The letters of the text, each as its place in `outlines` and where its origin lies, in ems from (0, 0). On a line a
   * letter keeps its form and turns where a fourth number says, across from there; what has none, such as the line under
   * the text, bends.
   */
  letters: z.array(z.tuple([z.number().int().nonnegative(), finite, finite, finite.optional()])).max(60_000),
  /** The letters `from` up to `to` that have a color of their own, or with null none, in place of the shape's fill. */
  tints: z.array(z.object({
    from: z.number().int().nonnegative(), to: z.number().int().positive(), fill: color.nullable()
  })).max(20_000).optional(),
  /** What other programs need to set the text themselves; absent for text that was last changed before this was kept. */
  typeset: z.object({
    /** How far the baseline of the first line lies under the top of the box, and how far its letter d rises over it, in ems. */
    baseline: finite,
    rise: finite,
    /** The fonts the letters came from, by PostScript name, each up to the offset `end` of the text; the last ends it. */
    faces: z.array(z.object({
      end: z.number().int().nonnegative(), postScript: z.string().min(1).max(200),
      /** Its letters were made to lean. */
      slanted: z.boolean().optional()
    })).min(1).max(20_000)
  }).optional()
});

/**
 * One shape of a vector layer: its outline in a space of its own, where that space lies on the drawing, and its paint.
 * A rectangle and an ellipse fill the box from (0, 0) to their width and height, so that they stay what they are when
 * they are resized; text stays text, and anything else is a path.
 */
export const vectorShapeSchema = z.object({
  id: z.string().min(1).max(64),
  geometry: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('rect'), width: length, height: length, radius: length.optional() }),
    z.object({ kind: z.literal('ellipse'), width: length, height: length }),
    z.object({
      kind: z.literal('path'),
      subpaths: z.array(z.object({
        closed: z.boolean(), nodes: z.array(nodeSchema).min(1).max(20_000),
        /** Where the line is not as wide as its stroke, in order; see `WidthStop`. */
        widths: z.array(z.object({ at: finite.min(0), left: finite.min(0).max(100), right: finite.min(0).max(100) })).min(1).max(20_000).optional()
      }).refine(({ closed, nodes, widths = [] }) => (
        widths.every(({ at }, index) => (!index || at > widths[index - 1]!.at) && at <= nodes.length - (closed ? 0 : 1))
      ), { message: 'The widths of a line are out of order or beyond its end.' })).min(1).max(5_000)
    }),
    textSchema.refine(({ outlines, letters }) => letters.every(([index]) => index < outlines.length), {
      message: 'A letter has no outline.'
    }).refine(({ text, spans = [], letters, tints = [] }) => (
      ordered(spans.map(({ start, end }) => [start, end]), text.length) &&
      ordered(tints.map(({ from, to }) => [from, to]), letters.length)
    ), { message: 'The parts of a text overlap.' }).refine(({ line, typeset }) => !line || typeset, {
      message: 'Text on a line has no baseline.'
    })
  ]),
  /** `[a, b, c, d, e, f]`: the outline's (x, y) lies at (a x + c y + e, b x + d y + f) of the drawing. */
  matrix: z.tuple([finite, finite, finite, finite, finite, finite]),
  /** What the outline holds, by the nonzero rule; absent for a hollow shape. */
  fill: paintSchema.optional(),
  /**
   * The line along the outline, half of its width on either side, in pixels of the drawing whatever `matrix` does. Its
   * ends and joins are round unless they say otherwise; a pointed join is cut where it would be longer than four widths.
   */
  stroke: z.object({
    color: paintSchema, width: finite.positive().max(5_000), cap: z.enum(['butt', 'square']).optional(), join: z.enum(['miter', 'bevel']).optional(),
    /** The dashes and gaps it is made of, each dash with the ends of a line; absent for a line without gaps. */
    dash: dashSchema.optional(),
    /** The brush that paints it in place of an even line; the ends and joins are those of the brush then, and it has no gaps. */
    brush: lineBrushSchema.optional(),
    /** A drawing bent along the line in place of the line itself, which then has no dashes, ends or joins. */
    art: artSchema.optional()
  }).refine(({ art, brush }) => !art || !brush, { message: 'A line has a brush or a drawing, not both.' }).optional(),
  /** How much the whole shape covers, its line over its fill; all of it by default. */
  opacity: finite.min(0).max(1).optional(),
  /** How far its edges run out, in pixels of the drawing: the shape shows as a Gaussian of that deviation blurs it. */
  soft: finite.positive().max(1_000).optional()
});

/** How many shapes a layer has room for. */
export const maxShapes = 5_000;

/** The shapes of a vector layer, bottom to top. */
export const vectorShapesSchema = z.array(vectorShapeSchema).max(maxShapes).refine(
  (shapes) => new Set(shapes.map(({ id }) => id)).size === shapes.length,
  { message: 'Two shapes have the same id.' }
);

export type VectorShape = z.infer<typeof vectorShapeSchema>;
/** All that a shape has besides its name, its outline and where that lies: how it is painted. */
export type ShapePaint = Omit<VectorShape, 'id' | 'geometry' | 'matrix'>;
export type VectorGeometry = VectorShape['geometry'];
export type TextGeometry = z.infer<typeof textSchema>;
export type TextSpan = z.infer<typeof spanSchema>;
export type VectorNode = z.infer<typeof nodeSchema>;
export { applyMatrix, invertMatrix, multiplyMatrix, type ShapeMatrix };
/** A rectangle along the axes; right and bottom are exclusive where it names pixels. */
export type ShapeBounds = { left: number; top: number; right: number; bottom: number };

/** Whether every one of `ranges` holds something and starts where the one before ended or later, the last within `length`. */
function ordered(ranges: readonly [number, number][], length: number): boolean {
  return ranges.every(([start, end], index) => start < end && start >= (ranges[index - 1]?.[1] ?? 0)) && (ranges.at(-1)?.[1] ?? 0) <= length;
}

/** The paint of `shape`, for another outline. */
export function paintOf({ id: _id, geometry: _geometry, matrix: _matrix, ...paint }: VectorShape): ShapePaint {
  return paint;
}

/**
 * The same for an outline that is put on the drawing as `shape` lies there, without its placement: what is painted beside
 * a line stays on its side of a mirrored one.
 */
export function placedPaint(shape: VectorShape): ShapePaint {
  const paint = paintOf(shape);
  return paint.stroke?.art && isMirrored(shape.matrix) ? { ...paint, stroke: { ...paint.stroke, art: mirroredArt(paint.stroke.art) } } : paint;
}

/** Whether `shape` is text that a build which knows three families in two weights would refuse. */
export function hasOwnFont({ geometry }: VectorShape): boolean {
  return geometry.kind === 'text' && (!['sans', 'serif', 'mono'].includes(geometry.font) || geometry.weight !== undefined);
}

/** Whether `shape` is text with space between its letters. */
export function isSpacedText({ geometry }: VectorShape): boolean {
  return geometry.kind === 'text' && (geometry.tracking !== undefined || !!geometry.spans?.some(({ tracking }) => tracking !== undefined));
}

/** Whether `shape` is text that looks different in places. */
export function isMixedText({ geometry }: VectorShape): boolean {
  return geometry.kind === 'text' && !!geometry.spans?.length;
}

/** Whether `shape` is text that stands on a line. */
export function isTextOnLine({ geometry }: VectorShape): boolean {
  return geometry.kind === 'text' && geometry.line !== undefined;
}

/** Whether `shape` is painted with a gradient. */
export function hasGradient({ fill, stroke }: VectorShape): boolean {
  return isGradient(fill) || isGradient(stroke?.color);
}

/** Whether `shape` has corners apart from their points, a line with ends or joins that are not round, or lets through. */
export function hasOwnFinish({ geometry, stroke, opacity }: VectorShape): boolean {
  return opacity !== undefined || !!stroke?.cap || !!stroke?.join || (geometry.kind === 'path' && geometry.subpaths.some(({ nodes }) => nodes.some(({ corner }) => corner)));
}

/** Whether `shape` has soft edges. */
export function hasSoftEdges({ soft }: VectorShape): boolean {
  return soft !== undefined;
}

/** Whether the line of `shape` is made of dashes. */
export function hasDashes({ stroke }: VectorShape): boolean {
  return !!stroke?.dash;
}

/** Whether the line of `shape` is made of a drawing. */
export function hasArt({ stroke }: VectorShape): boolean {
  return !!stroke?.art;
}

/** Whether a brush paints the line of `shape`. */
export function hasLineBrush({ stroke }: VectorShape): boolean {
  return !!stroke?.brush;
}

/** Whether the line of `shape` has a width that changes on its way. */
export function hasOwnWidths({ geometry }: VectorShape): boolean {
  return geometry.kind === 'path' && geometry.subpaths.some(({ widths }) => widths);
}

/** An outline piece: where it starts, then cubic curves, each as two control points and an end. */
export type Curves = { start: Point; curves: [Point, Point, Point][]; closed: boolean };

/** The outline of `geometry` in its own space. Straight edges are curves too, their control points on their ends. */
export function outline(geometry: VectorGeometry): Curves[] {
  switch (geometry.kind) {
    case 'rect':
      return [roundedRect(geometry.width, geometry.height, geometry.radius ?? 0)];
    case 'ellipse':
      return [ellipse(geometry.width, geometry.height)];
    case 'path':
      return geometry.subpaths.map((line) => {
        let curves = outlined.get(line);
        if (!curves) {
          curves = lineCurves(line);
          outlined.set(line, curves);
        }

        return curves;
      });
    case 'text': {
      const { letters, outlines, size, line } = geometry;
      const { place } = textCourse(geometry);
      return letters.flatMap(([index, x, y, turnsAt]) => outlines[index]!.map((contour) => {
        const curves = letterCurves(contour, x, y, size);
        return line ? movedCurves(curves, (point) => place(point, turnsAt === undefined ? undefined : turnsAt * size)) : curves;
      }));
    }
  }
}

/** The line that `text` stands on, in its own space; undefined without one. */
export function textLine({ line }: TextGeometry): Curves | undefined {
  return line && lineCurves(line);
}

/** Lines never change, and where circles touch curves takes a while to find. */
const outlined = new WeakMap<object, Curves>();

/** The outline of `shape` where it lies on the drawing. */
export function placedOutline(shape: Pick<VectorShape, 'geometry' | 'matrix'>): Curves[] {
  return outline(shape.geometry).map((curves) => movedCurves(curves, (point) => applyMatrix(shape.matrix, point)));
}

function movedCurves({ start, curves, closed }: Curves, move: (point: Point) => Point): Curves {
  return { start: move(start), curves: curves.map(([a, b, c]) => [move(a), move(b), move(c)]), closed };
}

/**
 * The lines of `shape` where they lie on the drawing, with their widths there: a mirrored shape has its left on its
 * right. The curves are those of its outline, and `from` and `to` places of the line's own curves, as the stops have them.
 */
export function placedLines(shape: Pick<VectorShape, 'geometry' | 'matrix'>): { parts: LinePart[]; closed: boolean; widths?: readonly WidthStop[] }[] {
  const { geometry, matrix } = shape;
  if (geometry.kind !== 'path') {
    return placedOutline(shape).map(({ start, curves, closed }) => ({
      closed, parts: curves.map(([out, into, end], index) => linePart([index ? curves[index - 1]![2] : start, out, into, end], index, index + 1))
    }));
  }

  const mirrored = isMirrored(matrix);
  return geometry.subpaths.map((line) => ({
    closed: line.closed,
    parts: lineParts(line).map((part) => ({ ...part, curve: part.curve.map((point) => applyMatrix(matrix, point)) as [Point, Point, Point, Point] })),
    ...(line.widths && { widths: mirrored ? mirroredStops(line.widths) : line.widths })
  }));
}

/** Whether `matrix` turns left into right. */
export function isMirrored([a, b, c, d]: ShapeMatrix): boolean {
  return a * d < b * c;
}

/** `stops` with left and right the other way round. */
export function mirroredStops(stops: readonly WidthStop[]): WidthStop[] {
  return stops.map(({ at, left, right }) => ({ at, left: right, right: left }));
}

/**
 * What is painted of the lines of `shape`, where they lie on the drawing: all of them, or their dashes. `along` has the
 * widths of the whole line, which are its own where it `varies`.
 */
export function paintedLines(shape: VectorShape): (Dash & { along: LineWidths; varies: boolean })[] {
  const { stroke } = shape;
  return placedLines(shape).flatMap(({ parts, closed, widths }) => {
    const along = createLineWidths(parts, widths ?? [], closed);
    const line = { parts, closed };
    return (stroke?.dash && !stroke.brush && !stroke.art ? dashesOf(line, along, stroke.dash, stroke.width) : [line]).map((dash) => ({ ...dash, along, varies: !!widths }));
  });
}

/**
 * The line of `shape` where it is more than its outline: as contours to fill by the nonzero rule for the lines of the
 * path that have widths of their own, and what is stroked of the others. Undefined for a shape whose outline is stroked
 * as it is.
 */
export function strokeBand(shape: VectorShape): { band: Point[][]; stroked: Curves[] } | undefined {
  const { stroke } = shape;
  if (!stroke || (!hasOwnWidths(shape) && (!stroke.dash || stroke.brush || stroke.art))) {
    return undefined;
  }

  let found = bands.get(shape);
  if (!found) {
    found = { band: [], stroked: [] };
    for (const { parts, closed, along, varies } of paintedLines(shape)) {
      if (varies) {
        found.band.push(...lineBand(parts, along, stroke.width / 2, closed, stroke));
      } else if (parts.length) {
        found.stroked.push(partCurves(parts, closed));
      }
    }

    bands.set(shape, found);
  }

  return found;
}

/** Shapes never change, and a band takes many points. */
const bands = new WeakMap<VectorShape, { band: Point[][]; stroked: Curves[] }>();

/** The areas of the drawing that the line of `shape` is made of, where they lie on the drawing, bottom to top; none for another line. */
export function artAreas(shape: VectorShape): readonly { fill: Paint; curves: Curves[] }[] {
  const { stroke } = shape;
  const { art } = stroke ?? {};
  if (!stroke || !art) {
    return [];
  }

  let found = bentArt.get(shape);
  if (!found) {
    const tolerance = Math.min(0.02, stroke.width / 200);
    // As the widths of a mirrored line, the sides of its drawing are the other way round.
    const drawn = isMirrored(shape.matrix) ? mirroredArt(art) : art;
    const lines = paintedLines(shape).map(({ parts, closed, along }) => artAlong(parts, along, closed, drawn, stroke.width, tolerance));
    found = art.parts.flatMap(({ color }, part) => {
      const curves = lines.flatMap((areas) => areas[part]?.curves ?? []);
      return curves.length ? [{ fill: art.tinted ? stroke.color : color, curves }] : [];
    });
    bentArt.set(shape, found);
  }

  return found;
}

/** Shapes never change, and bending a drawing takes a while. */
const bentArt = new WeakMap<VectorShape, { fill: Paint; curves: Curves[] }[]>();

/**
 * What `shape` fills and with which paint, bottom to top: all of it in one, except for text whose letters differ. Its
 * line goes around the whole shape, over all of these.
 */
export function filledParts(shape: VectorShape): { fill: Paint; part: Pick<VectorShape, 'geometry' | 'matrix'> }[] {
  const { geometry, matrix, fill } = shape;
  if (geometry.kind !== 'text' || !geometry.tints?.length) {
    return fill === undefined ? [] : [{ fill, part: shape }];
  }

  const { tints, letters } = geometry;
  const parts = new Map<Paint | null, TextGeometry['letters']>([[fill ?? null, []]]);
  let next = 0;
  for (const [index, letter] of letters.entries()) {
    while (tints[next] && index >= tints[next]!.to) {
      next++;
    }

    const color = tints[next] && index >= tints[next]!.from ? tints[next]!.fill : (fill ?? null);
    const part = parts.get(color);
    if (part) {
      part.push(letter);
    } else {
      parts.set(color, [letter]);
    }
  }

  return [...parts].flatMap(([fill, letters]) => (fill !== null && letters.length ? [{ fill, part: { matrix, geometry: { ...geometry, letters } } }] : []));
}

/** The box `geometry` fills in its own space, its line left out. A path's is that of its curves; that of text on a line holds both. */
export function geometryBox(geometry: VectorGeometry): ShapeBounds {
  if (geometry.kind === 'path') {
    return curveBounds(outline(geometry));
  }

  const line = geometry.kind === 'text' ? textLine(geometry) : undefined;
  if (!line) {
    return { left: 0, top: 0, right: geometry.width, bottom: geometry.height };
  }

  let box = boxes.get(geometry);
  if (!box) {
    box = curveBounds([line, ...outline(geometry)]);
    boxes.set(geometry, box);
  }

  return box;
}

/** Texts never change, and have many letters. */
const boxes = new WeakMap<VectorGeometry, ShapeBounds>();

/**
 * What the lines of `text` take up in its own space, letters or not: the box they fill, or on a line the pieces of the
 * band along it, side by side, each with four corners.
 */
export function textArea(text: TextGeometry): Point[][] {
  const { top, bottom } = textCourse(text).sides({ x: 0, y: 0, width: text.width, height: text.height });
  return top.slice(1).map((corner, index) => [top[index]!, corner, bottom[index + 1]!, bottom[index]!]);
}

/**
 * Where `shape` paints on the drawing, its line included; the points of a sharp corner may reach a little further. Text
 * without a letter to paint has an empty box where it starts.
 */
export function shapeBounds(shape: VectorShape): ShapeBounds {
  let bounds = measured.get(shape);
  if (!bounds) {
    const { left, top, right, bottom } = outlineBounds(shape);
    const { width = 0, cap, join } = shape.stroke ?? {};
    // A pointed join reaches as far as its limit, and the corner of a square end over half of the width.
    const half = placedOutline(shape).length ? (width / 2) * (join === 'miter' ? miterLimit : cap === 'square' ? Math.SQRT2 : 1) : 0;
    bounds = { left: left - half, top: top - half, right: right + half, bottom: bottom + half };
    // A brush paints beside the line too, and leaves out some of it.
    const { painted } = shape.stroke?.brush ?? {};
    const art = artAreas(shape).flatMap(({ curves }) => curves);
    if (art.length) {
      const drawn = curveBounds(art);
      bounds = { left: Math.min(left, drawn.left), top: Math.min(top, drawn.top), right: Math.max(right, drawn.right), bottom: Math.max(bottom, drawn.bottom) };
    }

    if (painted) {
      bounds = {
        left: Math.min(left, painted.left), top: Math.min(top, painted.top), right: Math.max(right, painted.right), bottom: Math.max(bottom, painted.bottom)
      };
    }

    // Where a line has widths of its own they may be more than that of its stroke.
    for (const { x, y } of (painted || art.length || !hasOwnWidths(shape) ? undefined : strokeBand(shape))?.band.flat() ?? []) {
      bounds = { left: Math.min(bounds.left, x), top: Math.min(bounds.top, y), right: Math.max(bounds.right, x), bottom: Math.max(bounds.bottom, y) };
    }

    if (shape.soft && right > left) {
      const reach = shape.soft * softReach;
      bounds = { left: bounds.left - reach, top: bounds.top - reach, right: bounds.right + reach, bottom: bounds.bottom + reach };
    }

    measured.set(shape, bounds);
  }

  return bounds;
}

/** The box around the outline of `shape` on the drawing, its line left out; empty, where it starts, for text without a letter. */
export function outlineBounds(shape: Pick<VectorShape, 'geometry' | 'matrix'>): ShapeBounds {
  const outlines = placedOutline(shape);
  const [, , , , x, y] = shape.matrix;
  return outlines.length ? curveBounds(outlines) : { left: x, top: y, right: x, bottom: y };
}

/** How far soft edges run out beyond the outline, as a multiple of `soft`; what is farther would not show. */
export const softReach = 3.2;

/** How many times half the width of a line its pointed joins may reach out, as in SVG and on a canvas for paths without a limit of their own. */
export const miterLimit = 4;

/** Shapes never change, and every tile of a layer asks for the bounds of all of its shapes. */
const measured = new WeakMap<VectorShape, ShapeBounds>();

/** The topmost of `shapes` under `point`, within `reach` of its line, gaps included, or its edge. Text is as large as its lines. */
export function shapeAt(shapes: readonly VectorShape[], point: Point, reach: number): VectorShape | undefined {
  return shapes.findLast((shape) => {
    if (shape.geometry.kind === 'text') {
      return textArea(shape.geometry).some((corners) => {
        const piece = { points: corners.map((corner) => applyMatrix(shape.matrix, corner)), closed: true };
        return winding([piece], point) !== 0 || distance(piece, point) <= reach;
      });
    }

    const bounds = shapeBounds(shape);
    if (
      point.x < bounds.left - reach || point.x > bounds.right + reach ||
      point.y < bounds.top - reach || point.y > bounds.bottom + reach
    ) {
      return false;
    }

    const lines = placedOutline(shape).map(flatten);
    const own = hasOwnWidths(shape) && strokeBand(withoutGaps(shape));
    if (own) {
      const band = own.band.map((points) => ({ points, closed: true }));
      return (shape.fill !== undefined && winding(lines, point) !== 0) || winding(band, point) !== 0 ||
        [...band, ...lines].some((line) => distance(line, point) <= reach) ||
        own.stroked.map(flatten).some((line) => distance(line, point) <= shape.stroke!.width / 2 + reach);
    }

    const near = (shape.stroke?.width ?? 0) / 2 + reach;
    return (shape.fill !== undefined && winding(lines, point) !== 0) || lines.some((line) => distance(line, point) <= near);
  });
}

/** `shape` with a line that has no gaps. */
function withoutGaps(shape: VectorShape): VectorShape {
  return shape.stroke?.dash ? { ...shape, stroke: { ...shape.stroke, dash: undefined } } : shape;
}

/**
 * Tells which points of the drawing the area of `shape` holds, for many of them: that of its fill, or without one what
 * its closed lines go around. The width of its line does not count.
 */
export function shapeArea(shape: VectorShape): (point: Point) => boolean {
  const { left, top, right, bottom } = shapeBounds(shape);
  const lines = placedOutline(shape).filter(({ closed }) => closed || shape.fill !== undefined).map(flatten);
  return (point) => point.x >= left && point.x <= right && point.y >= top && point.y <= bottom && winding(lines, point) !== 0;
}

/** `shape` as `matrix` moves, turns and scales the drawing under it, its line and its rounded corners included. */
export function transformShape(shape: VectorShape, matrix: ShapeMatrix): VectorShape {
  const growth = Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]));
  const placed = placeShape(shape, multiplyMatrix(matrix, shape.matrix));
  const { geometry, stroke } = placed;
  return {
    ...placed,
    ...(geometry.kind === 'rect' && geometry.radius !== undefined && { geometry: { ...geometry, radius: geometry.radius * growth } }),
    ...(geometry.kind === 'path' && { geometry: { ...geometry, subpaths: geometry.subpaths.map((line) => withCorners(line, growth)) } }),
    ...(stroke && { stroke: { ...stroke, width: stroke.width * growth } }), ...(shape.soft && { soft: shape.soft * growth })
  };
}

/** `line` with the radius of its corners `growth` times as large. */
function withCorners<Line extends { nodes: VectorNode[] }>(line: Line, growth: number): Line {
  return line.nodes.some(({ corner }) => corner)
    ? { ...line, nodes: line.nodes.map((node) => (node.corner ? { ...node, corner: { ...node.corner, radius: node.corner.radius * growth } } : node)) }
    : line;
}

/**
 * The shape with its outline lying where `matrix` puts it, and its gradients taken along. The scale in it goes into the outline, so that the placement
 * keeps only where the shape is and how it is turned; its line and its rounded corners stay as they are. Letters are
 * scaled by their height, and what they are stretched by beyond that stays in the placement.
 */
export function placeShape(before: VectorShape, matrix: ShapeMatrix): VectorShape {
  const back = invertMatrix(before.matrix);
  const shape = back ? withMovedPaint(before, multiplyMatrix(matrix, back)) : before;
  const [a, b, c, d, e, f] = matrix;
  const high = Math.hypot(c, d);
  const wide = shape.geometry.kind === 'text' ? high : Math.hypot(a, b);
  // What only turns or moves leaves the outline alone, which rounding would change a little.
  if (Math.abs(wide - 1) < 1e-9 && Math.abs(high - 1) < 1e-9) {
    return { ...shape, matrix: [a, b, c, d, e, f] };
  }

  return wide && high
    ? { ...shape, geometry: scaled(shape.geometry, wide, high), matrix: [a / wide, b / wide, c / high, d / high, e, f] }
    : { ...shape, matrix: [a, b, c, d, e, f] };
}

/** Moves `shape` over the drawing. */
export function moveShapeBy(shape: VectorShape, dx: number, dy: number): VectorShape {
  return movedShape(shape, [1, 0, 0, 1, dx, dy]);
}

/** `shape` as `by`, which only moves, turns and mirrors, moves the drawing under it. */
export function movedShape(shape: VectorShape, by: ShapeMatrix): VectorShape {
  return { ...withMovedPaint(shape, by), matrix: multiplyMatrix(by, shape.matrix) };
}

/** What `by` makes of where a brush painted, which only a plain move leaves as it is. */
function movedBrush({ painted, ...brush }: LineBrush, [a, b, c, d, x, y]: ShapeMatrix): LineBrush {
  return painted && a === 1 && b === 0 && c === 0 && d === 1
    ? { ...brush, painted: { left: painted.left + x, top: painted.top + y, right: painted.right + x, bottom: painted.bottom + y } }
    : brush;
}

function withMovedPaint(shape: VectorShape, by: ShapeMatrix): VectorShape {
  const { fill, stroke } = shape;
  return {
    ...shape, ...(isGradient(fill) && { fill: movedPaint(fill, by) }),
    ...(stroke && (isGradient(stroke.color) || stroke.brush) && {
      stroke: {
        ...stroke, ...(isGradient(stroke.color) && { color: movedPaint(stroke.color, by) }), ...(stroke.brush && { brush: movedBrush(stroke.brush, by) })
      }
    })
  };
}

function scaled(geometry: VectorGeometry, wide: number, high: number): VectorGeometry {
  switch (geometry.kind) {
    case 'rect':
    case 'ellipse':
      return { ...geometry, width: geometry.width * wide, height: geometry.height * high };
    case 'text':
      return {
        ...geometry, size: geometry.size * high, width: geometry.width * high, height: geometry.height * high,
        ...(geometry.spans && {
          spans: geometry.spans.map((span) => (span.size === undefined ? span : { ...span, size: span.size * high }))
        }),
        // Letters stay where they are on their line, so all of it grows with them.
        ...(geometry.line && {
          line: {
            ...withCorners({ ...geometry.line, nodes: scaledNodes(geometry.line.nodes, high, high) }, high),
            ...(geometry.line.lift !== undefined && { lift: geometry.line.lift * high })
          }
        })
      };
    case 'path':
      return { kind: 'path', subpaths: geometry.subpaths.map((line) => ({ ...line, nodes: scaledNodes(line.nodes, wide, high) })) };
  }
}

function scaledNodes(nodes: readonly VectorNode[], wide: number, high: number): VectorNode[] {
  const scale = ({ x, y }: Point) => ({ x: x * wide, y: y * high });
  return nodes.map((node) => ({ ...node, ...scale(node), ...(node.in && { in: scale(node.in) }), ...(node.out && { out: scale(node.out) }) }));
}

function edge(from: Point, to: Point): [Point, Point, Point] {
  return [from, to, to];
}

/** A contour of a letter as {@link TextGeometry} keeps it, at (x, y) ems and `size` large, its curves made cubic. */
function letterCurves(contour: readonly number[], x: number, y: number, size: number): Curves {
  const placed = (index: number): Point => ({ x: (x + contour[index]!) * size, y: (y + contour[index + 1]!) * size });
  const toward = (from: Point, to: Point): Point => ({ x: from.x + ((to.x - from.x) * 2) / 3, y: from.y + ((to.y - from.y) * 2) / 3 });
  const start = placed(0);
  const curves: Curves['curves'] = [];
  let from = start;
  for (let index = 2; index < contour.length; index += 4) {
    const [control, to] = [placed(index), placed(index + 2)];
    curves.push([toward(from, control), toward(to, control), to]);
    from = to;
  }

  return { start, curves, closed: true };
}

/** How far the control points of a quarter circle lie from its ends, as a share of its radius. */
const quarter = (4 / 3) * (Math.SQRT2 - 1);

function ellipse(width: number, height: number): Curves {
  const [rx, ry] = [width / 2, height / 2];
  const [kx, ky] = [rx * quarter, ry * quarter];
  return {
    start: { x: width, y: ry },
    closed: true,
    curves: [
      [{ x: width, y: ry + ky }, { x: rx + kx, y: height }, { x: rx, y: height }],
      [{ x: rx - kx, y: height }, { x: 0, y: ry + ky }, { x: 0, y: ry }],
      [{ x: 0, y: ry - ky }, { x: rx - kx, y: 0 }, { x: rx, y: 0 }],
      [{ x: rx + kx, y: 0 }, { x: width, y: ry - ky }, { x: width, y: ry }]
    ]
  };
}

/** A rectangle, its corners rounded as far as its sides allow. */
function roundedRect(width: number, height: number, radius: number): Curves {
  const r = Math.min(radius, width / 2, height / 2);
  const k = r * (1 - quarter);
  if (!r) {
    const corners = [{ x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }, { x: 0, y: 0 }];
    return { start: { x: 0, y: 0 }, closed: true, curves: corners.map((corner, index) => edge(corners.at(index - 1)!, corner)) };
  }

  return {
    start: { x: r, y: 0 },
    closed: true,
    curves: [
      edge({ x: r, y: 0 }, { x: width - r, y: 0 }),
      [{ x: width - k, y: 0 }, { x: width, y: k }, { x: width, y: r }],
      edge({ x: width, y: r }, { x: width, y: height - r }),
      [{ x: width, y: height - k }, { x: width - k, y: height }, { x: width - r, y: height }],
      edge({ x: width - r, y: height }, { x: r, y: height }),
      [{ x: k, y: height }, { x: 0, y: height - k }, { x: 0, y: height - r }],
      edge({ x: 0, y: height - r }, { x: 0, y: r }),
      [{ x: 0, y: k }, { x: k, y: 0 }, { x: r, y: 0 }]
    ]
  };
}

/** The box around curves, exactly: a curve turns back where its slope along an axis is zero. */
function curveBounds(pieces: readonly Curves[]): ShapeBounds {
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  const include = ({ x, y }: Point) => {
    bounds.left = Math.min(bounds.left, x);
    bounds.right = Math.max(bounds.right, x);
    bounds.top = Math.min(bounds.top, y);
    bounds.bottom = Math.max(bounds.bottom, y);
  };
  for (const { start, curves } of pieces) {
    let from = start;
    include(from);
    for (const [a, b, to] of curves) {
      include(to);
      for (const axis of ['x', 'y'] as const) {
        for (const t of turns(from[axis], a[axis], b[axis], to[axis])) {
          include(curvePoint([from, a, b, to], t));
        }
      }

      from = to;
    }
  }

  return bounds;
}

/** Where between 0 and 1 the cubic through these values stops rising or falling. */
function turns(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;
  const found: number[] = [];
  if (Math.abs(a) < 1e-12) {
    if (b) {
      found.push(-c / b);
    }
  } else {
    const root = b * b - 4 * a * c;
    if (root >= 0) {
      found.push((-b + Math.sqrt(root)) / (2 * a), (-b - Math.sqrt(root)) / (2 * a));
    }
  }

  return found.filter((t) => t > 0 && t < 1);
}

type Polyline = { points: Point[]; closed: boolean };

/** Curves as short straight lines, for telling what lies under a point. */
function flatten({ start, curves, closed }: Curves): Polyline {
  const points = [start];
  let from = start;
  for (const [a, b, to] of curves) {
    // How far the control points stand off the chord bounds how far the curve does.
    const bend = Math.max(offChord(from, to, a), offChord(from, to, b));
    const steps = Math.min(64, Math.max(1, Math.ceil(Math.sqrt(bend) * 2)));
    for (let step = 1; step <= steps; step++) {
      points.push(curvePoint([from, a, b, to], step / steps));
    }

    from = to;
  }

  return { points, closed };
}

function offChord(from: Point, to: Point, point: Point) {
  return segmentDistance(from, to, point);
}

/** How often the lines go round `point`, open ones as if closed, as a fill has them. */
function winding(lines: readonly Polyline[], point: Point): number {
  let count = 0;
  for (const { points } of lines) {
    points.forEach((a, index) => {
      const b = points[(index + 1) % points.length]!;
      const side = (b.x - a.x) * (point.y - a.y) - (point.x - a.x) * (b.y - a.y);
      if (a.y <= point.y && b.y > point.y && side > 0) {
        count++;
      } else if (a.y > point.y && b.y <= point.y && side < 0) {
        count--;
      }
    });
  }

  return count;
}

function distance({ points, closed }: Polyline, point: Point): number {
  let least = Math.hypot(point.x - points[0]!.x, point.y - points[0]!.y);
  for (let index = 1; index < points.length + (closed ? 1 : 0); index++) {
    least = Math.min(least, segmentDistance(points[index - 1]!, points[index % points.length]!, point));
  }

  return least;
}

function segmentDistance(a: Point, b: Point, { x, y }: Point): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const squared = dx * dx + dy * dy;
  const t = squared ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / squared)) : 0;
  return Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
}
