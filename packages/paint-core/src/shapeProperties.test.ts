import { expect, it } from 'vitest';
import { changedShapes, lookOf, tried, paintedByBrushes, schemaPaths, shapeExamples, shapeProperties } from '../tests/fixtures/shapeProperties';
import { defaultCamera } from './camera';
import { createDocument } from './document';
import { formatOf, namedVersion } from './drawingFormat';
import { readPaintFile, writePaintFile } from './paintFile';
import { toPsdText } from './psdText';
import { applyMatrix, type ShapeMatrix } from './shapeMatrix';
import { decodeDocument, encodeDocument, snapshotDocument } from './storage';
import { shapeContours } from './vectorContours';
import { shapeBounds, transformShape, vectorShapeSchema, type VectorShape } from './vectorShapes';

const changes = changedShapes();
/** Those that change what a view shows. */
const shown = changes.filter(({ before, after }) => lookOf(before) !== lookOf(after));

it('has an example of everything a shape can have', () => {
  const named = shapeProperties.map(({ path }) => path);
  // A new property goes into `shapeProperties`, and the checks that use the list then say who has to know it.
  expect(schemaPaths().filter((path) => !path.startsWith(paintedByBrushes)).sort()).toEqual([...new Set(named)].sort());
  for (const [name, shape] of Object.entries(shapeExamples)) {
    expect(vectorShapeSchema.parse(shape), name).toEqual(shape);
  }

  for (const { base, path, after } of changes) {
    expect(vectorShapeSchema.parse(after), `${path} of ${base}`).toEqual(after);
  }
});

it('shows each property in the view, but for those that only tell of the shape', () => {
  const paths = new Set(shown.map(({ path }) => path));
  expect(shapeProperties.filter(({ path, hidden = false }) => paths.has(path) === hidden).map(({ path }) => path)).toEqual([]);
});

it('shows it with soft edges and see-through as well', () => {
  for (const look of [{ soft: 4 }, { opacity: 0.5 }]) {
    const own = Object.keys(look)[0]!;
    expect(shown.filter(({ path, before, after }) => path !== own && lookOf({ ...before, ...look }) === lookOf({ ...after, ...look })).map(named)).toEqual([]);
  }
});

it('counts on room for all that is painted', () => {
  // Straight sides stand for curves in both.
  const near = 0.15;
  const outside = [...Object.entries(shapeExamples).map(([base, after]) => ({ base, path: '', after })), ...changes].filter(({ after }) => {
    const { left, top, right, bottom } = shapeBounds(after);
    return pointsOf(after).some(({ x, y }) => x < left - near || x > right + near || y < top - near || y > bottom + near);
  });
  expect(outside.map(named)).toEqual([]);
});

it.each<[string, ShapeMatrix]>([['turns and grows', [1.2, 1.6, -1.6, 1.2, 20, -10]], ['is mirrored', [-1, 0, 0, 1, 300, 0]]])('looks the same as it %s', (_how, matrix) => {
  const growth = Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]));
  const strays = changes.filter(({ after }) => {
    const moved = shapeContours(transformShape(after, matrix), 0.05 * growth);
    const wanted = shapeContours(after, 0.05);
    const parts = ({ fills, line }: typeof wanted) => [...fills, ...(line ? [line] : [])].map(({ contours }) => contours.flat());
    return parts(wanted).length !== parts(moved).length || parts(wanted).some((points, part) => {
      const [here, there] = [boxOf(points.map((point) => applyMatrix(matrix, point))), boxOf(parts(moved)[part]!)];
      return here.some((side, index) => Math.abs(side - there[index]!) > 0.15 * growth);
    });
  });
  expect(strays.map(named)).toEqual([]);
});

it('keeps each property in storage and in files', async () => {
  const shapes = changes.map(({ after }, index) => ({ ...after, id: String(index) }));
  const document = createDocument();
  document.changeLayer({ type: 'add' });
  const [layer] = document.layers;
  const saved = snapshotDocument([{ ...layer!, shapes }], layer!.id, defaultCamera());
  for (const { nodes } of [decodeDocument(encodeDocument(saved)), await readPaintFile(await writePaintFile(saved, async (data) => data as Uint8Array))]) {
    expect(nodes[0]).toMatchObject({ shapes });
  }
});

it('has builds that would lose a property refuse the drawing', () => {
  // Anything new needs a name in `drawingParts`.
  const [layer] = createDocument().layers;
  const unnamed = changes.filter(({ path }) => !inNumberedFormats.has(path))
    .filter(({ after }) => formatOf({ nodes: [{ ...layer!, shapes: [after] }] }).version !== namedVersion);
  expect(unnamed.map(named)).toEqual([]);
});

it('gives Photoshop text only where a type layer looks like it', async () => {
  // The colors of letters come from the spans of the text, which say the same. The caller looks at the opacity.
  expect(await tried(toPsdText, ({ path }) => path !== 'opacity' && !path.startsWith('geometry.text.tints.'))).toEqual({
    lost: [], says: [], refuses: Object.keys(shapeExamples).filter((name) => name !== 'text' && name !== 'lined text')
  });
});

function named({ base, path }: { base: string; path: string }) {
  return `${path} of ${base}`;
}

function pointsOf(shape: VectorShape) {
  const { fills, line } = shapeContours(shape, 0.05);
  return [...fills, ...(line ? [line] : [])].flatMap(({ contours }) => contours.flat());
}

function boxOf(points: readonly { x: number; y: number }[]) {
  const [xs, ys] = [points.map(({ x }) => x), points.map(({ y }) => y)];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** What builds before `needs` know, which formats with numbers told them of. Nothing is ever added here. */
const inNumberedFormats: ReadonlySet<string> = new Set(`
  id geometry.rect.width geometry.rect.height geometry.rect.radius geometry.ellipse.width geometry.ellipse.height geometry.path.subpaths.closed
  geometry.path.subpaths.nodes.x geometry.path.subpaths.nodes.y geometry.path.subpaths.nodes.in.x geometry.path.subpaths.nodes.in.y
  geometry.path.subpaths.nodes.out.x geometry.path.subpaths.nodes.out.y geometry.path.subpaths.nodes.smooth geometry.path.subpaths.nodes.corner.radius
  geometry.path.subpaths.nodes.corner.kind geometry.path.subpaths.widths.at geometry.path.subpaths.widths.left geometry.path.subpaths.widths.right
  geometry.text.text geometry.text.font geometry.text.size geometry.text.lineHeight geometry.text.align geometry.text.bold geometry.text.weight
  geometry.text.italic geometry.text.underline geometry.text.strike geometry.text.tracking geometry.text.spans.start geometry.text.spans.end
  geometry.text.spans.font geometry.text.spans.size geometry.text.spans.weight geometry.text.spans.italic geometry.text.spans.underline
  geometry.text.spans.strike geometry.text.spans.tracking geometry.text.spans.fill geometry.text.wraps geometry.text.width geometry.text.height
  geometry.text.line.closed geometry.text.line.nodes.x geometry.text.line.nodes.y geometry.text.line.nodes.in.x geometry.text.line.nodes.in.y
  geometry.text.line.nodes.out.x geometry.text.line.nodes.out.y geometry.text.line.nodes.smooth geometry.text.line.nodes.corner.radius
  geometry.text.line.nodes.corner.kind geometry.text.line.at geometry.text.line.flipped geometry.text.line.lift geometry.text.outlines
  geometry.text.letters geometry.text.tints.from geometry.text.tints.to geometry.text.tints.fill geometry.text.typeset.baseline
  geometry.text.typeset.rise geometry.text.typeset.faces.end geometry.text.typeset.faces.postScript geometry.text.typeset.faces.slanted matrix fill
  fill.kind fill.stops.at fill.stops.color fill.stops.alpha fill.matrix fill.focus.x fill.focus.y stroke.color stroke.color.kind stroke.color.stops.at
  stroke.color.stops.color stroke.color.stops.alpha stroke.color.matrix stroke.color.focus.x stroke.color.focus.y stroke.width stroke.cap stroke.join
  stroke.dash.pattern stroke.dash.offset stroke.dash.fits stroke.art.name stroke.art.parts.color stroke.art.parts.contours stroke.art.length
  stroke.art.repeats.gap stroke.art.tinted opacity soft
`.trim().split(/\s+/));
