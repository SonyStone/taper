import { shapeCells } from '../../src/gpu/shapeCells';
import type { Gradient, Paint } from '../../src/vectorPaint';
import { vectorShapeSchema, type TextGeometry, type VectorNode, type VectorShape } from '../../src/vectorShapes';

/**
 * Everything a shape can have, each with a change of it. A new property of the schema has to be added here, which
 * `shapeProperties.test.ts` asks for; the checks that go through this list then find every place that forgot it.
 */
export type ShapeProperty = {
  /** Where the schema has it: the kinds of a geometry count as steps, lists do not. */
  path: string;
  /** `shape` with another value there, that shows as far as the property does; undefined for a shape that has no such thing. */
  change: (shape: VectorShape) => VectorShape | undefined;
  /** It says something about the shape without which the shape looks the same. */
  hidden?: true;
};

/**
 * What becomes of the examples in `make`. `lost` are the changes after which a view shows the shape otherwise, while what
 * `make` makes of it stays the same; names of new shapes do not count. It may refuse a shape, with nothing or with an error
 * for the user: `refuses` are the examples it makes nothing of as they are, and `says` all of its errors. A check names both,
 * so that it fails where something is refused that was not.
 */
export async function tried(make: (shape: VectorShape) => unknown, counts: (change: ShapeChange) => boolean = () => true) {
  const says = new Set<string>();
  const made = async (shape: VectorShape) => {
    try {
      const result = await make(shape);
      return result === undefined ? undefined : JSON.stringify(result, (key, value: unknown) => (key === 'id' ? undefined : value));
    } catch (error) {
      says.add(error instanceof Error ? error.message : String(error));
      return undefined;
    }
  };
  const refuses: string[] = [];
  for (const [name, shape] of Object.entries(shapeExamples)) {
    if (await made(shape) === undefined) {
      refuses.push(name);
    }
  }

  const lost: string[] = [];
  for (const change of changedShapes().filter((change) => counts(change) && lookOf(change.before) !== lookOf(change.after))) {
    const after = await made(change.after);
    if (after !== undefined && after === await made(change.before)) {
      lost.push(`${change.path} of ${change.base}`);
    }
  }

  return { lost, refuses, says: [...says].sort() };
}

/** What {@link tried} comes to where nothing is lost and nothing is refused. */
export const nothingLost = { lost: [], refuses: [], says: [] };

/** Whether a change is one of the paint, and not of the outline that is painted. */
export function isPaint({ path }: ShapeChange): boolean {
  return /^(?:fill|stroke|opacity|soft)\b/.test(path);
}

export type ShapeChange = { base: string; path: string; before: VectorShape; after: VectorShape };

/** Every example with every property that it can have changed. */
export function changedShapes(): ShapeChange[] {
  return Object.entries(shapeExamples).flatMap(([base, before]) => shapeProperties.flatMap(({ path, change }) => {
    const after = change(before);
    return after ? [{ base, path, before, after }] : [];
  }));
}

/** All that a view shows of `shape`, to be compared. */
export function lookOf(shape: VectorShape): string {
  return JSON.stringify(shapeCells(shape, 1).map(({ cells, sides, ...item }) => ({ ...item, cells: [...cells], sides: [...sides] })));
}

/** Every property that the schema has, as {@link ShapeProperty} names them. */
export function schemaPaths(): string[] {
  return pathsOf(vectorShapeSchema as unknown as Schema, '');
}

const line = (color: Paint = '#2040c0') => ({ color, width: 8 });
const matrix: VectorShape['matrix'] = [1, 0, 0, 1, 30, 40];
const zigzag: VectorNode[] = [{ x: 0, y: 10 }, { x: 40, y: 0, out: { x: 60, y: 0 }, in: { x: 25, y: 5 } }, { x: 80, y: 40, corner: { radius: 6, kind: 'round' } }, { x: 110, y: 5 }, { x: 118, y: 42 }];
const gradient: Gradient = { kind: 'linear', matrix: [90, 10, -10, 90, 30, 45], stops: [{ at: 0.1, color: '#e02020' }, { at: 0.8, color: '#20c040', alpha: 0.7 }] };
const path = (closed: boolean, widths?: { at: number; left: number; right: number }[]) =>
  ({ kind: 'path' as const, subpaths: [{ closed, nodes: zigzag, ...(widths && { widths }) }] });
/** An A of straight sides with a hole, and a box, which go around the same way as the letters of a font do. */
const outlines = [[[0, 0, 0.15, -0.35, 0.3, -0.7, 0.45, -0.35, 0.6, 0, 0.3, 0, 0, 0], [0.2, -0.15, 0.3, -0.15, 0.4, -0.15, 0.35, -0.3, 0.3, -0.45, 0.25, -0.3, 0.2, -0.15]], [[0, 0, 0, -0.25, 0, -0.5, 0.2, -0.5, 0.4, -0.5, 0.4, -0.25, 0.4, 0, 0.2, 0, 0, 0]]];
const letters: TextGeometry = {
  kind: 'text', text: 'Ao', font: 'sans', size: 60, lineHeight: 1.2, align: 'left', width: 70, height: 72, outlines, letters: [[0, 0, 1], [1, 0.65, 1]],
  typeset: { baseline: 1, rise: 0.7, faces: [{ end: 2, postScript: 'Sans' }] }
};
/** A drawing for a line: a bar and a smaller one of another color on it. */
const drawing = {
  length: 1.5, parts: [{ color: '#c02080', contours: [bar(0, -0.5, 1.2, 0.5)] }, { color: '#20a0a0', contours: [bar(0.4, -0.2, 0.9, 0.3)] }]
};

/** Shapes of every kind, each with something that what draws, writes or changes shapes has a way of its own for. */
export const shapeExamples = {
  box: { id: 'box', matrix, geometry: { kind: 'rect', width: 90, height: 60, radius: 9 }, fill: '#e08020', stroke: line() },
  'turned circle': { id: 'circle', matrix: [0.8, 0.6, -0.6, 0.8, 60, 30], geometry: { kind: 'ellipse', width: 90, height: 60 }, fill: '#e08020', stroke: line() },
  area: { id: 'area', matrix, geometry: path(true), fill: '#e08020', stroke: line() },
  line: { id: 'line', matrix, geometry: path(false), stroke: line() },
  'dashed line': { id: 'dashed', matrix, geometry: path(false), stroke: { ...line(), dash: { pattern: [2, 1.5], offset: 0.5 } } },
  'uneven line': { id: 'uneven', matrix, geometry: path(false, [{ at: 0.4, left: 0.3, right: 1.6 }, { at: 2, left: 2, right: 0.8 }]), fill: '#e08020', stroke: line() },
  'uneven dashed line': {
    id: 'uneven-dashed', matrix, geometry: path(false, [{ at: 1, left: 2, right: 1 }]), stroke: { ...line(), dash: { pattern: [2, 1.5] } }
  },
  'drawing along a line': { id: 'drawing', matrix, geometry: path(false), stroke: { ...line(), width: 16, art: drawing } },
  'drawing around an area': { id: 'around', matrix, geometry: path(true), fill: '#e08020', stroke: { ...line(), art: { ...drawing, repeats: { gap: 0.3 }, tinted: true } } },
  shaded: { id: 'shaded', matrix, geometry: { kind: 'rect', width: 90, height: 60 }, fill: { ...gradient, kind: 'radial', focus: { x: 0.2, y: 0.1 } }, stroke: line(gradient) },
  'shaded ring': {
    id: 'ring', matrix, geometry: { kind: 'ellipse', width: 90, height: 60 }, stroke: { ...line({ ...gradient, kind: 'radial', matrix: [60, 0, 0, 60, 75, 70] }), width: 20 }
  },
  'soft box': { id: 'soft', matrix, geometry: { kind: 'rect', width: 90, height: 60 }, fill: '#e08020', stroke: line(), soft: 3 },
  'see-through box': { id: 'through', matrix, geometry: { kind: 'rect', width: 90, height: 60 }, fill: '#e08020', stroke: line(), opacity: 0.6 },
  text: { id: 'text', matrix, geometry: letters, fill: '#e08020' },
  'lined text': { id: 'lined', matrix, geometry: { ...letters, spans: [{ start: 1, end: 2, fill: '#208020' }], tints: [{ from: 1, to: 2, fill: '#208020' }] }, fill: '#e08020', stroke: { ...line(), width: 2 } },
  'hollow text': { id: 'hollow', matrix, geometry: { ...letters, spans: [{ start: 0, end: 2, fill: null }], tints: [{ from: 0, to: 2, fill: null }] }, fill: '#e08020', stroke: { ...line(), width: 2 } },
  'text on a line': { id: 'on-line', matrix, geometry: { ...letters, letters: [[0, 0, 1, 0.3], [1, 0.65, 1, 0.85]], line: { closed: false, nodes: zigzag, at: 0.2, lift: 2 } }, fill: '#e08020' }
} satisfies Record<string, VectorShape>;

const others = { color: '#7030a0', width: 11 } as const;

export const shapeProperties: readonly ShapeProperty[] = [
  { path: 'id', hidden: true, change: (shape) => ({ ...shape, id: 'other' }) },
  { path: 'matrix', change: (shape) => ({ ...shape, matrix: [0.96, 0.28, -0.28, 0.96, shape.matrix[4] + 12, shape.matrix[5] + 5] }) },
  { path: 'opacity', change: (shape) => ({ ...shape, opacity: 0.35 }) },
  { path: 'soft', change: (shape) => ({ ...shape, soft: 5 }) },

  { path: 'geometry.rect.width', change: inKind('rect', (geometry) => ({ ...geometry, width: geometry.width + 20 })) },
  { path: 'geometry.rect.height', change: inKind('rect', (geometry) => ({ ...geometry, height: geometry.height + 20 })) },
  { path: 'geometry.rect.radius', change: inKind('rect', (geometry) => ({ ...geometry, radius: 20 })) },
  { path: 'geometry.ellipse.width', change: inKind('ellipse', (geometry) => ({ ...geometry, width: geometry.width + 20 })) },
  { path: 'geometry.ellipse.height', change: inKind('ellipse', (geometry) => ({ ...geometry, height: geometry.height + 20 })) },
  { path: 'geometry.path.subpaths.closed', change: inKind('path', (geometry) => ({ ...geometry, subpaths: geometry.subpaths.map((line) => ({ ...line, closed: !line.closed })) })) },
  { path: 'geometry.path.subpaths.widths.at', change: inWidths((stop) => ({ ...stop, at: stop.at + 0.4 })) },
  { path: 'geometry.path.subpaths.widths.left', change: inWidths((stop) => ({ ...stop, left: stop.left + 1 })) },
  { path: 'geometry.path.subpaths.widths.right', change: inWidths((stop) => ({ ...stop, right: stop.right + 1 })) },
  ...ofNodes('geometry.path.subpaths.nodes', (change) => inKind('path', (geometry) => ({ ...geometry, subpaths: geometry.subpaths.map((line) => ({ ...line, nodes: change(line.nodes) })) }))),

  // What letters are and where they lie shows. What was typed and how it was laid out is for changing it and for other programs.
  ...([
    ['text', { text: 'Ae' }], ['font', { font: 'serif' }], ['lineHeight', { lineHeight: 1.5 }], ['bold', { bold: true }], ['weight', { weight: 900 }],
    ['italic', { italic: true }], ['underline', { underline: true }], ['strike', { strike: true }], ['tracking', { tracking: 0.2 }], ['wraps', { wraps: true }]
  ] satisfies [string, Partial<TextGeometry>][]).map(([key, patch]): ShapeProperty => ({
    path: `geometry.text.${key}`, hidden: true, change: inKind('text', (geometry) => ({ ...geometry, ...patch }))
  })),
  // Text on a line lies along it from there.
  { path: 'geometry.text.align', change: inKind('text', (geometry) => geometry.line && { ...geometry, align: 'center' }) },
  { path: 'geometry.text.size', change: inKind('text', (geometry) => ({ ...geometry, size: 45 })) },
  { path: 'geometry.text.width', hidden: true, change: inKind('text', (geometry) => (geometry.line ? undefined : { ...geometry, width: 90 })) },
  { path: 'geometry.text.height', hidden: true, change: inKind('text', (geometry) => (geometry.line ? undefined : { ...geometry, height: 90 })) },
  ...(['font', 'size', 'weight', 'italic', 'underline', 'strike', 'tracking', 'fill', 'start', 'end'] as const).map((key): ShapeProperty => ({
    path: `geometry.text.spans.${key}`, hidden: true,
    change: inKind('text', (geometry) => (geometry.line ? undefined : {
      ...geometry, spans: [{ start: 0, end: 1, fill: '#208020', ...{
        font: { font: 'serif' }, size: { size: 30 }, weight: { weight: 700 }, italic: { italic: true }, underline: { underline: true }, strike: { strike: true },
        tracking: { tracking: 0.3 }, fill: { fill: '#a02020' }, start: { start: 1, end: 2 }, end: { end: 2 }
      }[key] }]
    }))
  })),
  { path: 'geometry.text.outlines', change: inKind('text', (geometry) => ({ ...geometry, outlines: geometry.outlines.toReversed() })) },
  { path: 'geometry.text.letters', change: inKind('text', (geometry) => ({ ...geometry, letters: geometry.letters.map(([index, x, y, turns]) => (turns === undefined ? [index, x + 0.2, y] : [index, x + 0.2, y, turns + 0.2])) })) },
  { path: 'geometry.text.tints.from', change: inKind('text', (geometry) => ({ ...geometry, tints: [{ from: 0, to: 2, fill: '#208020' }] })) },
  { path: 'geometry.text.tints.to', change: inKind('text', (geometry) => ({ ...geometry, tints: [{ from: 0, to: 1, fill: '#208020' }] })) },
  { path: 'geometry.text.tints.fill', change: inKind('text', (geometry) => ({ ...geometry, tints: [{ from: 1, to: 2, fill: null }] })) },
  { path: 'geometry.text.typeset.baseline', change: inKind('text', (geometry) => geometry.line && { ...geometry, typeset: { ...geometry.typeset!, baseline: 0.9 } }) },
  { path: 'geometry.text.typeset.rise', hidden: true, change: inTypeset((typeset) => ({ ...typeset, rise: 0.8 })) },
  { path: 'geometry.text.typeset.faces.end', hidden: true, change: inTypeset((typeset) => ({ ...typeset, faces: [{ end: 1, postScript: 'Sans' }, { end: 2, postScript: 'Serif' }] })) },
  { path: 'geometry.text.typeset.faces.postScript', hidden: true, change: inTypeset((typeset) => ({ ...typeset, faces: [{ end: 2, postScript: 'Serif' }] })) },
  { path: 'geometry.text.typeset.faces.slanted', hidden: true, change: inTypeset((typeset) => ({ ...typeset, faces: [{ end: 2, postScript: 'Sans', slanted: true }] })) },
  { path: 'geometry.text.line.at', change: inTextLine((line) => ({ ...line, at: 0.4 })) },
  { path: 'geometry.text.line.flipped', change: inTextLine((line) => ({ ...line, flipped: true })) },
  { path: 'geometry.text.line.lift', change: inTextLine((line) => ({ ...line, lift: 9 })) },
  { path: 'geometry.text.line.closed', change: inTextLine((line) => ({ ...line, closed: true })) },
  ...ofNodes('geometry.text.line.nodes', (change) => inTextLine((line) => ({ ...line, nodes: change(line.nodes) }))),

  ...ofPaint('fill', (change) => (shape) => {
    const fill = shape.fill === undefined ? undefined : change(shape.fill);
    return fill === undefined ? undefined : { ...shape, fill };
  }),
  ...ofPaint('stroke.color', (change) => inStroke((stroke) => {
    const color = change(stroke.color);
    return color === undefined ? undefined : { ...stroke, color };
  })),
  { path: 'stroke.width', change: (shape) => ({ ...shape, stroke: { ...others, ...shape.stroke, width: others.width } }) },
  // Without an end there is nothing to see of it.
  { path: 'stroke.cap', change: (shape) => (hasEnds(shape) ? { ...shape, stroke: { ...shape.stroke!, cap: 'square' } } : undefined) },
  { path: 'stroke.join', change: inStroke((stroke) => ({ ...stroke, join: 'bevel' })) },
  { path: 'stroke.dash.pattern', change: inStroke((stroke) => ({ ...stroke, dash: { ...stroke.dash, pattern: [3, 2.5] } })) },
  { path: 'stroke.dash.offset', change: inStroke((stroke) => stroke.dash && { ...stroke, dash: { ...stroke.dash, offset: 1.5 } }) },
  { path: 'stroke.dash.fits', change: inStroke((stroke) => stroke.dash && { ...stroke, dash: { ...stroke.dash, fits: true } }) },
  { path: 'stroke.art.name', hidden: true, change: inArt((art) => ({ ...art, name: 'Bars' })) },
  { path: 'stroke.art.parts.color', change: inArt((art) => ({ ...art, parts: art.parts.map((part) => ({ ...part, color: '#103050' })) })) },
  { path: 'stroke.art.parts.contours', change: inStroke((stroke) => ({ ...stroke, art: { ...(stroke.art ?? drawing), parts: [{ color: '#c02080', contours: [bar(0, -0.3, 1, 0.5)] }] } })) },
  { path: 'stroke.art.length', change: inArt((art) => ({ ...art, length: 2.5 })) },
  { path: 'stroke.art.repeats.gap', change: inArt((art) => ({ ...art, repeats: { gap: 1 } })) },
  { path: 'stroke.art.tinted', change: inArt(({ tinted, ...art }) => (tinted ? art : { ...art, tinted: true })) }
];

/** Strokes of a brush are painted by its engine, and lie on layers of their own; `lineStrokes` and `stroke-layers` have their checks. */
export const paintedByBrushes = 'stroke.brush.';

type Kind = VectorShape['geometry']['kind'];
type OfKind<K extends Kind> = Extract<VectorShape['geometry'], { kind: K }>;
type Stroke = NonNullable<VectorShape['stroke']>;
type Change = ShapeProperty['change'];

function inKind<K extends Kind>(kind: K, change: (geometry: OfKind<K>) => OfKind<K> | undefined): Change {
  return (shape) => {
    const geometry = shape.geometry.kind === kind ? change(shape.geometry as OfKind<K>) : undefined;
    return geometry && { ...shape, geometry };
  };
}

function hasEnds({ geometry, stroke }: VectorShape): boolean {
  return !!stroke && (!!stroke.dash || (geometry.kind === 'path' && geometry.subpaths.some(({ closed }) => !closed)));
}

function inWidths(change: (stop: { at: number; left: number; right: number }) => { at: number; left: number; right: number }): Change {
  return inKind('path', (geometry) => (geometry.subpaths.some(({ widths }) => widths)
    ? { ...geometry, subpaths: geometry.subpaths.map((line) => (line.widths ? { ...line, widths: line.widths.map(change) } : line)) } : undefined));
}

function inTypeset(change: (typeset: NonNullable<TextGeometry['typeset']>) => TextGeometry['typeset']): Change {
  return inKind('text', (geometry) => geometry.typeset && { ...geometry, typeset: change(geometry.typeset) });
}

function inTextLine(change: (line: NonNullable<TextGeometry['line']>) => TextGeometry['line']): Change {
  return inKind('text', (geometry) => geometry.line && { ...geometry, line: change(geometry.line) });
}

function inStroke(change: (stroke: Stroke) => Stroke | undefined): Change {
  return (shape) => {
    const stroke = shape.stroke && change(shape.stroke);
    return stroke && { ...shape, stroke };
  };
}

function inArt(change: (art: NonNullable<Stroke['art']>) => Stroke['art']): Change {
  return inStroke((stroke) => stroke.art && { ...stroke, art: change(stroke.art) });
}

/** The properties of points. The second of {@link zigzag} is pulled, and the third is a bend. */
function ofNodes(path: string, within: (change: (nodes: VectorNode[]) => VectorNode[]) => Change): ShapeProperty[] {
  const at = (index: number, patch: (node: VectorNode) => Partial<VectorNode>) => within((nodes) => nodes.map((node, own) => (own === index ? { ...node, ...patch(node) } : node)));
  return [
    { path: `${path}.x`, change: at(3, ({ x }) => ({ x: x + 12 })) },
    { path: `${path}.y`, change: at(3, ({ y }) => ({ y: y + 12 })) },
    { path: `${path}.in.x`, change: at(1, ({ in: into }) => ({ in: { x: into!.x - 9, y: into!.y } })) },
    { path: `${path}.in.y`, change: at(1, ({ in: into }) => ({ in: { x: into!.x, y: into!.y + 9 } })) },
    { path: `${path}.out.x`, change: at(1, ({ out }) => ({ out: { x: out!.x + 9, y: out!.y } })) },
    { path: `${path}.out.y`, change: at(1, ({ out }) => ({ out: { x: out!.x, y: out!.y - 9 } })) },
    // It says how the point goes on when it is changed.
    { path: `${path}.smooth`, hidden: true, change: at(1, () => ({ smooth: true })) },
    { path: `${path}.corner.radius`, change: at(2, ({ corner }) => ({ corner: { ...corner!, radius: 14 } })) },
    { path: `${path}.corner.kind`, change: at(2, ({ corner }) => ({ corner: { ...corner!, kind: 'cut' } })) }
  ];
}

/** The properties of a paint; `path` itself is another plain color. */
function ofPaint(path: string, within: (change: (paint: Paint) => Paint | undefined) => Change): ShapeProperty[] {
  const shaded = (change: (gradient: Gradient) => Gradient | undefined) => within((paint) => (typeof paint === 'object' ? change(paint) : undefined));
  return [
    { path, change: within(() => others.color) },
    { path: `${path}.kind`, change: within((paint) => (typeof paint === 'object' ? { ...paint, kind: paint.kind === 'linear' ? 'radial' : 'linear' } : gradient)) },
    { path: `${path}.stops.at`, change: shaded((paint) => ({ ...paint, stops: paint.stops.map((stop) => ({ ...stop, at: stop.at * 0.8 })) })) },
    { path: `${path}.stops.color`, change: shaded((paint) => ({ ...paint, stops: paint.stops.map((stop, index) => (index ? { ...stop, color: '#f0f040' } : stop)) })) },
    { path: `${path}.stops.alpha`, change: shaded((paint) => ({ ...paint, stops: paint.stops.map((stop, index) => (index ? { ...stop, alpha: 0.2 } : stop)) })) },
    { path: `${path}.matrix`, change: shaded((paint) => ({ ...paint, matrix: [60, 30, -20, 50, 50, 50] })) },
    { path: `${path}.focus.x`, change: shaded((paint) => (paint.kind === 'radial' ? { ...paint, focus: { x: 0.6, y: paint.focus?.y ?? 0 } } : undefined)) },
    { path: `${path}.focus.y`, change: shaded((paint) => (paint.kind === 'radial' ? { ...paint, focus: { x: paint.focus?.x ?? 0, y: 0.6 } } : undefined)) }
  ];
}

/** A box as a contour of `LineArt`. */
function bar(left: number, top: number, right: number, bottom: number): number[] {
  const corners = [[right, top], [right, bottom], [left, bottom], [left, top]] as const;
  let from: readonly [number, number] = [left, top];
  return [left, top, ...corners.flatMap((to) => {
    const side = [...from, ...to, ...to];
    from = to;
    return side;
  })];
}

/** What is read here of a Zod schema. */
type Schema = { def: { type: string; shape?: Record<string, Schema>; innerType?: Schema; element?: Schema; options?: Schema[]; discriminator?: string; values?: unknown[] } };

function pathsOf({ def }: Schema, path: string): string[] {
  switch (def.type) {
    case 'optional':
    case 'nullable':
      return pathsOf(def.innerType!, path);
    case 'array':
      return pathsOf(def.element!, path);
    case 'object':
      return Object.entries(def.shape!).flatMap(([key, value]) => pathsOf(value, path ? `${path}.${key}` : key));
    case 'union':
      return [...new Set(def.options!.flatMap((option) => {
        const { [def.discriminator!]: kind, ...rest } = option.def.shape ?? {};
        return kind ? pathsOf({ def: { ...option.def, shape: rest } }, `${path}.${String(kind.def.values![0])}`) : pathsOf(option, path);
      }))];
    default:
      return [path];
  }
}
