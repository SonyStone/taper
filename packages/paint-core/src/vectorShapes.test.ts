import { describe, expect, it } from 'vitest';
import { defaultBrush } from './brush';
import { brushImage, imageBytes } from './brushImages';
import { defaultCamera } from './camera';
import { createDocument, drawsShapes } from './document';
import { readPaintFile, writePaintFile } from './paintFile';
import { decodeDocument, encodeDocument, savedTiles, snapshotDocument } from './storage';
import { TILE_BYTES } from './tilePixels';
import { documentHash } from './tileHash';
import {
  filledParts, geometryBox, invertMatrix, moveShapeBy, multiplyMatrix, placedOutline, placeShape, shapeAt, shapeBounds,
  transformShape, vectorShapeSchema, vectorShapesSchema, type ShapeMatrix, type TextGeometry, type VectorShape
} from './vectorShapes';
import { pathData, shapeTiles } from './vectorTiles';

const { color: _color, size: _size, ...brushSettings } = defaultBrush();
const still: ShapeMatrix = [1, 0, 0, 1, 0, 0];

describe('shapes', () => {
  it('measures outlines where they lie, curves by their farthest points and lines with half their width', () => {
    expect(shapeBounds(rect({ matrix: [1, 0, 0, 1, 5, 7] }))).toEqual({ left: 5, top: 7, right: 45, bottom: 27 });
    // Turned by a quarter around the origin: (x, y) goes to (−y, x).
    expect(shapeBounds(rect({ matrix: [0, 1, -1, 0, 0, 0], stroke: { color: '#000000', width: 4 } }))).toEqual({
      left: -22, top: -2, right: 2, bottom: 42
    });
    const circle = shapeBounds({ id: 'c', geometry: { kind: 'ellipse', width: 40, height: 40 }, matrix: [Math.SQRT1_2, Math.SQRT1_2, -Math.SQRT1_2, Math.SQRT1_2, 0, 0] });
    expect(circle.right - circle.left).toBeCloseTo(40, 1);
    // The control points of a curve pull it, but it does not reach them.
    expect(geometryBox(arch)).toEqual({ left: 0, top: -30, right: 40, bottom: 0 });
    expect(pathData({ geometry: arch, matrix: still })).toBe('M0 0C0 -40 40 -40 40 0');
  });

  it('has a line as wide as its stops say, on the sides they say, wherever the shape is placed', () => {
    const line = (matrix: ShapeMatrix): VectorShape => ({
      id: 'l', matrix, stroke: { color: '#000000', width: 10, cap: 'butt' },
      geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 100, y: 0 }], widths: [{ at: 0, left: 0, right: 0 }, { at: 1, left: 4, right: 0 }] }] }
    });
    const under = (shape: VectorShape, x: number, y: number) => !!shapeAt([shape], { x, y }, 0);
    expect([under(line(still), 90, -15), under(line(still), 90, 4), under(line(still), 10, -4)]).toEqual([true, false, false]);
    expect(shapeBounds(line(still))).toMatchObject({ top: expect.closeTo(-20), right: 105 });
    // Upside down its left is still its left.
    expect([under(line([1, 0, 0, -1, 0, 0]), 90, 15), under(line([1, 0, 0, -1, 0, 0]), 90, -4)]).toEqual([true, false]);
    // Its widths go along when it gets longer.
    expect(under(placeShape(line(still), [3, 0, 0, 3, 0, 0]), 290, -15)).toBe(true);
    const subpaths = (widths: { at: number; left: number; right: number }[]) =>
      ({ ...line(still), geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 9, y: 0 }], widths }] } });
    expect([[1.5], [0.5, 0.5], [0.2, 0.7]].map((places) => vectorShapeSchema.safeParse(subpaths(places.map((at) => ({ at, left: 1, right: 1 })))).success))
      .toEqual([false, false, true]);
  });

  it('leaves room for pointed joins and square ends', () => {
    const line = (stroke: Partial<VectorShape['stroke']>) => shapeBounds(rect({ stroke: { color: '#000000', width: 4, ...stroke } }));
    expect(line({})).toMatchObject({ left: -2, right: 42 });
    expect(line({ join: 'miter' })).toMatchObject({ left: -8, right: 48 });
    expect(line({ cap: 'square' }).left).toBeCloseTo(-2 * Math.SQRT2);
  });

  it('finds the topmost shape under a point: in its fill, or near its line where it is hollow', () => {
    const under = rect({ id: 'under' });
    const ring = rect({ id: 'ring', fill: undefined, stroke: { color: '#000000', width: 2 } });
    expect(shapeAt([under, ring], { x: 20, y: 10 }, 0)?.id).toBe('under');
    expect(shapeAt([under, ring], { x: 20, y: 1 }, 0)?.id).toBe('ring');
    expect(shapeAt([under, ring], { x: 20, y: 5 }, 4)?.id).toBe('ring');
    expect(shapeAt([under, ring], { x: 20, y: 30 }, 4)).toBeUndefined();
    const curve: VectorShape = { id: 'curve', geometry: arch, matrix: still, stroke: { color: '#000000', width: 2 } };
    expect(shapeAt([curve], { x: 20, y: -30 }, 1)?.id).toBe('curve');
    expect(shapeAt([curve], { x: 20, y: -15 }, 1)).toBeUndefined();
    // The corner of an ellipse's box is not the ellipse.
    expect(shapeAt([{ id: 'e', geometry: { kind: 'ellipse', width: 40, height: 20 }, matrix: still, fill: '#ff0000' }], { x: 2, y: 2 }, 0)).toBeUndefined();
  });

  it('takes a scale into the outline and its line, and a turn into the placement', () => {
    const shape = rect({ geometry: { kind: 'rect', width: 40, height: 20, radius: 4 }, stroke: { color: '#000000', width: 3 } });
    // Three times wider, twice higher, then a quarter turn.
    const placed = transformShape(shape, [0, 3, -2, 0, 100, 50]);
    expect(placed.geometry).toEqual({ kind: 'rect', width: 120, height: 40, radius: expect.closeTo(4 * Math.sqrt(6)) });
    expect(placed.stroke!.width).toBeCloseTo(3 * Math.sqrt(6));
    expect(placed.matrix.map((value) => value + 0)).toEqual([0, 1, -1, 0, 100, 50]);
    // The same corners, whichever holds the scale.
    const corner = placedOutline({ ...shape, geometry: { kind: 'rect', width: 40, height: 20 }, matrix: [0, 3, -2, 0, 100, 50] })[0]!.curves[1]![2];
    expect(placedOutline({ ...placed, geometry: { kind: 'rect', width: 120, height: 40 } })[0]!.curves[1]![2]).toEqual(corner);

    const path = transformShape({ id: 'p', geometry: arch, matrix: still, fill: '#ffffff' }, [2, 0, 0, 2, 1, 0]);
    expect(shapeBounds(path)).toEqual({ left: 1, top: -60, right: 81, bottom: 0 });
    expect(shapeBounds(moveShapeBy(path, 9, 5))).toEqual({ left: 10, top: -55, right: 90, bottom: 5 });

    // A point the line goes through unbent stays one.
    const smooth: VectorShape = { id: 's', matrix: still, geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 1, y: 2, out: { x: 3, y: 4 }, smooth: true }] }] } };
    expect(transformShape(vectorShapeSchema.parse(smooth), [2, 0, 0, 2, 0, 0]).geometry).toEqual({
      kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 2, y: 4, out: { x: 6, y: 8 }, smooth: true }] }]
    });

    const matrix: ShapeMatrix = [2, 1, -1, 3, 7, 9];
    expect(multiplyMatrix(matrix, invertMatrix(matrix)!).map((value) => Math.round(value * 1e9) / 1e9 + 0)).toEqual(still);
    expect(invertMatrix([1, 2, 2, 4, 0, 0])).toBeUndefined();
  });

  it('keeps text its letters, places and scales them with it, and takes hold of it between them', () => {
    const shape = text({ matrix: [1, 0, 0, 1, 100, 50] });
    // Two letters, each a triangle of an em on its baseline, which lies an em down.
    expect(shapeBounds(shape)).toEqual({ left: 100, top: 50, right: 130, bottom: 60 });
    expect(geometryBox(shape.geometry)).toEqual({ left: 0, top: 0, right: 40, bottom: 12 });
    expect(shapeAt([shape], { x: 115, y: 55 }, 0)?.id).toBe('text');
    expect(shapeAt([shape], { x: 145, y: 55 }, 0)).toBeUndefined();

    // Twice as large and, on its side, half as wide again.
    const larger = transformShape(shape, [0, 3, -2, 0, 0, 0]);
    expect(larger.geometry).toMatchObject({ size: 20, width: 80, height: 24, letters: [[0, 0, 1], [0, 2, 1]] });
    expect(larger.matrix.map((value) => value + 0)).toEqual([0, 1.5, -1, 0, -100, 300]);
    expect(shapeBounds(larger)).toEqual({ left: -120, top: 300, right: -100, bottom: 390 });

    const empty = text({ geometry: { ...written, text: ' ', outlines: [], letters: [] }, matrix: [1, 0, 0, 1, 7, 9] });
    expect(shapeBounds(empty)).toEqual({ left: 7, top: 9, right: 7, bottom: 9 });
    expect(vectorShapesSchema.safeParse([shape]).success).toBe(true);
    expect(vectorShapesSchema.safeParse([text({ geometry: { ...written, letters: [[1, 0, 0]] } })]).success).toBe(false);
  });

  it('names the tiles it paints in, and refuses two shapes of one id', () => {
    expect(shapeTiles(rect({ matrix: [1, 0, 0, 1, 230, -10] }))).toEqual(['0,-1', '1,-1', '0,0', '1,0']);
    expect(vectorShapesSchema.safeParse([rect({}), rect({})]).success).toBe(false);
  });
});

describe('vector layers', () => {
  it('keep their shapes through undo, copies and files, and lose them to other pixels', async () => {
    const document = createDocument();
    const shapes = [rect({})];
    document.commit([change('vector', 1)], layer('vector', shapes));
    expect(document.node('vector')).toMatchObject({ shapes });
    expect(document.activeId).toBe('vector');
    // Nothing paints on it but its shapes.
    expect(document.activeTarget).toEqual({ type: 'none' });
    expect(document.state().activePaintable).toBe(false);

    const moved = [moveShapeBy(shapes[0]!, 5, 0)];
    const before = documentHash(hashed(document));
    document.commit([change('vector', 2, 1)], undefined, { layerId: 'vector', shapes: moved });
    expect(document.node('vector')).toMatchObject({ shapes: moved });
    expect(documentHash(hashed(document))).not.toBe(before);
    document.undo();
    expect(document.node('vector')).toMatchObject({ shapes });
    document.redo();

    // Shapes that paint nothing new are a change all the same.
    document.commit([], undefined, { layerId: 'vector', shapes: [] });
    expect(document.node('vector')).toMatchObject({ shapes: [] });
    document.undo();

    document.changeLayer({ type: 'duplicate', id: 'vector' });
    expect(document.nodes.filter((node) => node.kind !== 'group' && node.shapes)).toHaveLength(2);
    document.undo();

    const saved = snapshotDocument(document.nodes, document.activeId, defaultCamera());
    expect(saved.version).toBe(9);
    expect(decodeDocument(encodeDocument(saved)).nodes.find(({ id }) => id === 'vector')).toMatchObject({ shapes: moved });
    const file = await readPaintFile(await writePaintFile(saved, async (data) => data as Uint8Array));
    expect(file.nodes.find(({ id }) => id === 'vector')).toMatchObject({ shapes: moved });

    document.changeLayer({ type: 'rasterize', id: 'vector' });
    expect(document.node('vector')).not.toHaveProperty('shapes');
    expect(document.activeTarget).toEqual({ type: 'pixels' });
    document.undo();
    document.commit([change('vector', 3, 2)]);
    expect(document.node('vector')).not.toHaveProperty('shapes');
  });

  it.each([
    ['text', written, 10],
    ['another font', { ...written, font: 'Roboto' }, 11],
    ['another weight', { ...written, weight: 900 }, 11],
    ['a word of its own', { ...written, spans: [{ start: 1, end: 2, fill: '#0000ff' }], tints: [{ from: 1, to: 2, fill: '#0000ff' }] }, 12],
    ['spaced letters', { ...written, tracking: 0.1 }, 13],
    ['an opacity', { ...written, opacity: 0.5 }, 14],
    ['a changing width', { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 9, y: 0 }], widths: [{ at: 0.5, left: 0, right: 2 }] }] }, 15],
    ['a round corner', { kind: 'path', subpaths: [{ closed: true, nodes: [{ x: 0, y: 0, corner: { radius: 3, kind: 'cut' } }, { x: 9, y: 0 }, { x: 9, y: 9 }] }] }, 14],
    ['a gradient', { ...written, fill: { kind: 'linear', matrix: [9, 0, 0, 9, 0, 0], stops: [{ at: 0, color: '#ff0000' }, { at: 1, color: '#0000ff', alpha: 0.5 }] } }, 17],
    ['a dashed line', { ...written, stroke: { color: '#ff0000', width: 2, dash: { pattern: [3, 2], offset: 1, fits: true } } }, 19],
    ['text on a line', { ...written, typeset: { baseline: 1, rise: 0.7, faces: [{ end: 2, postScript: 'Test' }] }, line: { closed: false, nodes: [{ x: 0, y: 0 }, { x: 9, y: 0 }], at: 0.5, flipped: true, lift: 2 } }, 22],
    ['soft edges', { ...written, soft: 2.5 }, 25]
  ])('are saved in a format of their own once there is %s, which builds without it refuse', async (_what, geometry, version) => {
    const document = createDocument();
    document.commit([change('vector', 1)], layer('vector', [rect({}), { ...text({}), ...splitPaint(geometry) }]));
    const saved = snapshotDocument(document.nodes, document.activeId, defaultCamera());
    expect(saved.version).toBe(version);
    const file = await writePaintFile(saved, async (data) => data as Uint8Array);
    expect((await readPaintFile(file)).nodes.find(({ id }) => id === 'vector')).toMatchObject({ shapes: [{}, splitPaint(geometry)] });
  });

  it('that brushes paint are saved with the images of the brushes in use, in a format which builds without them refuse', async () => {
    const document = createDocument();
    document.changeLayer({ type: 'add', patch: { strokes: true } });
    expect(document.layers.at(-1)).toMatchObject({ name: 'Strokes 2', shapes: [], strokes: true });
    expect(drawsShapes(document.layers.at(-1)!)).toBe(false);
    expect(document.state().activePaintable).toBe(true);
    const line: VectorShape = {
      id: 'line', matrix: still, geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 9, y: 0 }] }] },
      stroke: { color: '#204060', width: 9, brush: { settings: brushSettings, images: ['tip'], seed: 3, painted: { left: 0, top: 1, right: 2, bottom: 3 } } }
    };
    const coverage = Uint8Array.from({ length: 600 * 500 }, (_, index) => index % 251);
    document.keepBrushImages(new Map(['tip', 'unused'].map((id) => [id, brushImage({ width: 600, height: 500, pixels: coverage })])));
    const id = document.activeId;
    document.commit([change(id, 1)], undefined, { layerId: id, shapes: [line] });
    expect(document.layers.at(-1)).toMatchObject({ shapes: [line], strokes: true });

    const saved = snapshotDocument(document.nodes, id, defaultCamera(), {}, true, undefined, false, undefined, document.neededBrushImages());
    expect([saved.version, saved.brushImages?.map((image) => image.id)]).toEqual([18, ['tip']]);
    expect([...savedTiles(saved)]).toHaveLength(3);
    for (const { nodes, brushImages } of [decodeDocument(encodeDocument(saved)), await readPaintFile(await writePaintFile(saved, async (data) => data as Uint8Array))]) {
      expect(nodes.at(-1)).toMatchObject({ shapes: [line], strokes: true });
      expect(await imageBytes(brushImages!.get('tip')!, async (data) => data as Uint8Array)).toEqual(coverage);
    }

    // Painted over by something else, or turned into pixels, it is a layer of those.
    document.changeLayer({ type: 'rasterize', id });
    expect(document.layers.at(-1)).not.toHaveProperty('strokes');
    // Undo brings the strokes back, and their images are kept for that.
    expect([...document.neededBrushImages().keys()]).toEqual(['tip']);
    document.undo();
    expect(document.layers.at(-1)).toMatchObject({ shapes: [line], strokes: true });
    document.replace(document.nodes.slice(0, 1), document.nodes[0]!.id, true, undefined, false, {}, undefined, document.brushImages);
    expect(document.neededBrushImages().size).toBe(0);
  });

  it('show their curves or their pixels, with smooth edges or hard ones, as one step that files keep', async () => {
    const document = createDocument();
    const shapes = [rect({})];
    document.commit([change('vector', 1)], layer('vector', shapes));
    const shown = () => document.layers.find(({ id }) => id === 'vector')!;
    expect([drawsShapes(shown()), snapshotDocument(document.nodes, document.activeId, defaultCamera()).version]).toEqual([true, 9]);
    const before = documentHash(hashed(document));

    document.commit([change('vector', 2, 1)], undefined, { layerId: 'vector', shapes, look: { pixels: true, hard: true } });
    expect([drawsShapes(shown()), shown().shapeLook]).toEqual([false, { pixels: true, hard: true }]);
    expect(documentHash(hashed(document))).not.toBe(before);
    // Other changes of the shapes leave it.
    document.commit([], undefined, { layerId: 'vector', shapes: [] });
    expect(shown().shapeLook).toEqual({ pixels: true, hard: true });
    const saved = snapshotDocument(document.nodes, document.activeId, defaultCamera());
    expect(saved.version).toBe(16);
    const file = await writePaintFile(saved, async (data) => data as Uint8Array);
    for (const { nodes } of [decodeDocument(encodeDocument(saved)), await readPaintFile(file)]) {
      expect(nodes.find(({ id }) => id === 'vector')).toMatchObject({ shapeLook: { pixels: true, hard: true } });
    }

    document.undo();
    document.undo();
    expect(shown()).not.toHaveProperty('shapeLook');
    document.redo();
    document.commit([], undefined, { layerId: 'vector', shapes, look: {} });
    expect(shown()).not.toHaveProperty('shapeLook');
    document.undo();
    document.changeLayer({ type: 'rasterize', id: 'vector' });
    expect(shown()).not.toHaveProperty('shapeLook');
  });

  it('fill the letters of a text in their own colors, and scale their sizes along', () => {
    const geometry: TextGeometry = {
      ...written, text: 'AAA', letters: [[0, 0, 1], [0, 2, 1], [0, 4, 1]],
      spans: [{ start: 1, end: 2, size: 30, fill: '#0000ff' }, { start: 2, end: 3, fill: null }],
      tints: [{ from: 1, to: 2, fill: '#0000ff' }, { from: 2, to: 3, fill: null }]
    };
    const parts = (shape: VectorShape) => filledParts(shape).map(({ fill, part }) =>
      [fill, part.geometry.kind === 'text' && part.geometry.letters.map(([, x]) => x)]);
    expect(parts(text({ geometry }))).toEqual([['#ff0000', [0]], ['#0000ff', [2]]]);
    const { fill: _, ...hollow } = text({ geometry });
    expect(parts(hollow)).toEqual([['#0000ff', [2]]]);
    expect(placeShape(text({ geometry }), [2, 0, 0, 2, 0, 0]).geometry).toMatchObject({ size: 20, spans: [{ size: 60 }, {}] });
    expect(vectorShapeSchema.safeParse(text({ geometry })).success).toBe(true);
    for (const spans of [[{ start: 0, end: 4 }], [{ start: 1, end: 1 }], [{ start: 1, end: 3 }, { start: 2, end: 3 }]]) {
      expect(vectorShapeSchema.safeParse(text({ geometry: { ...geometry, spans } })).success).toBe(false);
    }
  });

  it('go along with the frame they are in', () => {
    const document = createDocument();
    document.commit([change('vector', 1)], layer('vector', [rect({})]));
    document.changeLayer({ type: 'add-frame', frame: { left: 0, top: 0, width: 100, height: 100, clips: false }, ids: ['vector'] });
    const frame = document.nodes.find(({ kind }) => kind === 'group')!;
    document.moveFrame([{ id: frame.id, dx: 256, dy: 0 }], new Map([['vector', new Map([['1,0', pixels(1)]])]]));
    expect(document.node('vector')).toMatchObject({ shapes: [{ matrix: [1, 0, 0, 1, 256, 0] }] });
  });
});

const arch: VectorShape['geometry'] = {
  kind: 'path',
  subpaths: [{ closed: false, nodes: [{ x: 0, y: 0, out: { x: 0, y: -40 } }, { x: 40, y: 0, in: { x: 40, y: -40 } }] }]
};

const written: TextGeometry = {
  kind: 'text', text: 'AA', font: 'sans', size: 10, lineHeight: 1.2, align: 'left', width: 40, height: 12,
  outlines: [[[0, 0, 0.25, -0.5, 0.5, -1, 0.75, -0.5, 1, 0, 0.5, 0, 0, 0]]], letters: [[0, 0, 1], [0, 2, 1]]
};

function text(patch: Partial<VectorShape>): VectorShape {
  return { id: 'text', geometry: written, matrix: still, fill: '#ff0000', ...patch };
}

function rect(patch: Partial<VectorShape>): VectorShape {
  return { id: 'rect', geometry: { kind: 'rect', width: 40, height: 20 }, matrix: still, fill: '#ff0000', ...patch };
}

function layer(id: string, shapes: VectorShape[]) {
  return { id, name: 'Shapes', visible: true, opacity: 1, blend: 'normal' as const, shapes };
}

const tiles = new Map<number, Uint8Array>();
function pixels(value: number) {
  const made = tiles.get(value) ?? new Uint8Array(TILE_BYTES).fill(value);
  tiles.set(value, made);
  return made;
}

function change(layerId: string, value: number, before?: number) {
  return { layerId, key: '0,0', before: before === undefined ? undefined : pixels(before), after: pixels(value) };
}

function hashed(document: ReturnType<typeof createDocument>) {
  return { nodes: document.nodes, linearBlending: true, activeId: document.activeId, maskTarget: false };
}

/** A geometry of the table above, and the opacity of the shape where it names one. */
function splitPaint(row: object) {
  const { opacity, soft, fill, stroke, ...geometry } = row as Pick<VectorShape, 'opacity' | 'soft' | 'fill' | 'stroke'>;
  return { geometry: geometry as VectorShape['geometry'], ...(stroke && { stroke }), ...(soft && { soft }), ...(opacity === undefined ? {} : { opacity }), ...(fill === undefined ? {} : { fill }) };
}
