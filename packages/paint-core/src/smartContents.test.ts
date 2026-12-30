import { expect, it } from 'vitest';
import { defaultCamera, worldToScreen, type Camera } from './camera';
import { createDocument, type Layer } from './document';
import { readPaintFile, writePaintFile } from './paintFile';
import { applyProjective } from './resample/projective';
import { snapshot } from './runtime/drawingState';
import { cameraAround, cameraWithin, liesOn, sizedAs, type SmartContents, type SmartObject } from './smartObject';
import { restoreDocument, snapshotDocument } from './storage';
import { TILE_BYTES, type TileData } from './tilePixels';
import type { VectorShape } from './vectorShapes';

const read = async (tile: TileData) => tile as Uint8Array;

it('shows the contents where the camera on the drawing shows the object, moved, turned, mirrored and scaled alike', () => {
  const view = { width: 900, height: 700 };
  const camera: Camera = { x: 120, y: -40, zoom: 1.7, angle: 0.4, mirrored: true };
  for (const [turn, scale, flip] of [[0, 1, 1], [0.7, 0.3, 1], [-2, 4, -1]] as const) {
    const [cos, sin] = [Math.cos(turn) * scale, Math.sin(turn) * scale];
    const matrix = [cos * flip, -sin, 55, sin * flip, cos, 20, 0, 0, 1] as const;
    const within = cameraWithin(camera, { matrix })!;
    for (const point of [{ x: 0, y: 0 }, { x: 300, y: 10 }, { x: -20, y: 400 }]) {
      const there = worldToScreen(applyProjective(matrix, point), camera, view);
      const here = worldToScreen(point, within, view);
      expect(here.x).toBeCloseTo(there.x, 6);
      expect(here.y).toBeCloseTo(there.y, 6);
    }

    const back = cameraAround(within, { matrix })!;
    expect(back.mirrored).toBe(camera.mirrored);
    expect([back.x, back.y, back.zoom, Math.cos(back.angle), Math.sin(back.angle)].map((value) => value.toFixed(6)))
      .toEqual([camera.x, camera.y, camera.zoom, Math.cos(camera.angle), Math.sin(camera.angle)].map((value) => value.toFixed(6)));
  }

  expect(cameraWithin(camera, { matrix: [2, 0, 0, 0, 1, 0, 0, 0, 1] })).toBeUndefined();
  expect(cameraWithin(camera, { matrix: [1, 0.5, 0, 0, 1, 0, 0, 0, 1] })).toBeUndefined();
  expect(cameraWithin(camera, { matrix: [1, 0, 0, 0, 1, 0, 0.001, 0, 1] })).toBeUndefined();
});

it('keeps the place of an object for a picture of another size, and knows what lies on it', () => {
  const small = sizedAs(object, { width: 100, height: 50 });
  expect(applyProjective(small.matrix, { x: 100, y: 50 })).toEqual(applyProjective(object.matrix, { x: 400, y: 300 }));
  expect(liesOn(object, { x: 11, y: 21 })).toBe(true);
  expect(liesOn(object, { x: 9, y: 21 })).toBe(false);
  expect(liesOn(small, { x: 209, y: 169 })).toBe(true);
  expect(liesOn(small, { x: 211, y: 169 })).toBe(false);
});

it('is about the open contents, with a history of their own, and is as it was once they are left', () => {
  const document = placed();
  const before = document.state();
  document.enter('photo', contents(), defaultCamera());
  expect(document.state()).toMatchObject({ activeId: 'paint', canUndo: false, contents: { layerId: 'photo', name: 'Photo', inPlace: true, depth: 1 } });
  expect(document.contentsChanged).toBe(false);
  expect(document.around!.layers.map(({ id }) => id)).toEqual(['below']);
  expect(document.whole.nodes.map(({ id }) => id)).toEqual(['below', 'photo']);
  document.commit([{ layerId: 'paint', key: '0,0', before: pixels(1), after: pixels(5) }]);
  expect(document.contentsChanged).toBe(true);
  document.undo();
  expect(document.contentsChanged).toBe(false);
  document.setLinearBlending(!document.linearBlending());
  expect(document.contentsChanged).toBe(true);
  document.redo();

  const { contents: made, undo } = document.leave();
  expect(made.nodes).toHaveLength(1);
  expect(document.state()).toMatchObject({ activeId: before.activeId, canUndo: before.canUndo, nodes: before.nodes });
  expect(document.state().contents).toBeUndefined();
  // As when the drawing cannot hold them.
  undo();
  expect(document.state()).toMatchObject({ canUndo: true, contents: { layerId: 'photo' } });
  document.leave();
  expect(() => document.enter('below', contents(), defaultCamera())).toThrow('This layer is no smart object.');
  expect(() => document.leave()).toThrow('No contents are open.');
});

it('leaves the stored contents alone while a copy of them is painted on', () => {
  const document = placed();
  const stored = contents();
  document.enter('photo', stored, defaultCamera());
  document.commit([{ layerId: 'paint', key: '0,0', before: pixels(1), after: pixels(5) }]);
  expect((stored.nodes[0] as { tiles: Map<string, Uint8Array> }).tiles.get('0,0')![0]).toBe(1);
});

it('changes several smart objects in one step, and keeps the contents their pictures were made of', () => {
  const document = placed();
  document.changeLayer({ type: 'duplicate', id: 'photo' });
  const ids = document.nodes.flatMap((node) => (node.kind !== 'group' && node.smartObject ? [node.id] : []));
  document.keepPictures(new Map([['next', { ...picture, contents: contents() }]]));
  document.commit(
    ids.map((layerId) => ({ layerId, key: '0,0', before: pixels(2), after: pixels(7) })), undefined,
    ids.map((layerId) => ({ layerId, smartObject: { ...object, file: 'next' } }))
  );
  const files = () => document.nodes.flatMap((node) => (node.kind !== 'group' && node.smartObject ? [node.smartObject.file] : []));
  expect(files()).toEqual(['next', 'next']);
  expect([...document.neededPictures().keys()].sort()).toEqual(['file', 'next']);
  expect([...document.snapshots()]).toContainEqual(pixels(1));
  document.undo();
  expect(files()).toEqual(['file', 'file']);
});

it('saves what is open and what pictures are made of, in storage and as a Paint file', async () => {
  const document = placed();
  document.keepPictures(new Map([['inner', { ...picture, contents: { ...contents(), name: 'Inner' } }]]));
  const inside = contents();
  const nested = { ...info('deep', 'Deep'), tiles: new Map([['0,0', pixels(3)]]), smartObject: { ...object, file: 'inner' } };
  document.enter('photo', { ...inside, nodes: [...inside.nodes, nested] }, { ...defaultCamera(), x: 12 });
  document.commit([{ layerId: 'paint', key: '0,0', before: pixels(1), after: pixels(5) }]);
  const saved = snapshot({ document, view: { camera: { ...defaultCamera(), x: 34 } } });
  expect(saved.version).toBe(23);
  const portable = await writePaintFile(saved, read);
  for (const drawing of [restoreDocument(structuredClone(saved)), await readPaintFile(portable, async (tile) => tile)]) {
    expect(drawing.camera.x).toBe(34);
    expect(drawing.nodes.map(({ id }) => id)).toEqual(['below', 'photo']);
    expect(drawing.pictures!.get('inner')!.contents).toEqual({ ...contents(), name: 'Inner' });
    const [open] = drawing.opened!;
    expect(open).toMatchObject({ layerId: 'photo', changed: true, camera: { x: 12 }, contents: { name: 'Photo', width: 400, height: 300, activeId: 'paint' } });
    const [paint, deep] = open!.contents.nodes as unknown as { id: string; tiles: Map<string, TileData>; smartObject?: SmartObject }[];
    expect(await read(paint!.tiles.get('0,0')!)).toEqual(pixels(5));
    expect(deep!.smartObject!.file).toBe('inner');
  }
});

it('saves text on a line beside a smart object with layers, and in it', async () => {
  const text: VectorShape = {
    id: 'text', matrix: [1, 0, 0, 1, 0, 0], fill: '#ff0000',
    geometry: {
      kind: 'text', text: 'A', font: 'sans', size: 10, lineHeight: 1.2, align: 'left', width: 10, height: 12,
      outlines: [[[0, 0, 0.5, -1, 1, 0]]], letters: [[0, 0, 1, 0.5]], typeset: { baseline: 1, rise: 0.7, faces: [{ end: 1, postScript: 'Test' }] },
      line: { closed: false, nodes: [{ x: 0, y: 0 }, { x: 40, y: 30 }], at: 0.5 }
    }
  };
  const written = (id: string) => ({ ...info(id, id), shapes: [text], tiles: new Map() });
  const { nodes, pictures } = placed();
  const inside = contents();
  const made = new Map([...pictures, ['file', { ...picture, contents: { ...inside, nodes: [...inside.nodes, written('inside')] } }]]);
  const save = (files: typeof made) => snapshotDocument([...nodes, written('beside')], 'photo', defaultCamera(), {}, true, undefined, false, undefined, undefined, files);
  expect(save(new Map(pictures)).version).toBe(22);
  const saved = save(made);
  // A build that knows only the text would lose the layers.
  expect(saved.version).toBe(23);
  for (const drawing of [restoreDocument(structuredClone(saved)), await readPaintFile(await writePaintFile(saved, read), async (tile) => tile)]) {
    expect(drawing.nodes.at(-1)).toMatchObject({ id: 'beside', shapes: [text] });
    expect(drawing.pictures!.get('file')!.contents!.nodes).toMatchObject([{ id: 'paint' }, { id: 'inside', shapes: [text] }]);
  }
});

it('saves lines made of a drawing beside a smart object with layers, and in it', async () => {
  const line: VectorShape = {
    id: 'line', matrix: [1, 0, 0, 1, 0, 0], geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 40, y: 30 }] }] },
    stroke: { color: '#ff0000', width: 8, art: {
      name: 'Bar', length: 1, repeats: { gap: 0.5 }, tinted: true, parts: [{ color: '#000000', contours: [[0, -0.5, 1, -0.5, 1, 0.5, 0, 0.5]] }]
    } }
  };
  const drawn = (id: string) => ({ ...info(id, id), shapes: [line], tiles: new Map() });
  const { nodes, pictures } = placed();
  const inside = contents();
  const made = new Map([...pictures, ['file', { ...picture, contents: { ...inside, nodes: [...inside.nodes, drawn('inside')] } }]]);
  const save = (nodes: Parameters<typeof snapshotDocument>[0], files: typeof made) =>
    snapshotDocument(nodes, 'photo', defaultCamera(), {}, true, undefined, false, undefined, undefined, files);
  // In one of the two is enough for a build that does not know such lines to lose them.
  expect([save(nodes, made).version, save([...nodes, drawn('beside')], new Map(pictures)).version, save(nodes, new Map(pictures)).version]).toEqual([24, 24, 20]);
  // As is one in contents that are open, which no picture has yet.
  const open = placed();
  open.enter('photo', { ...inside, nodes: [...inside.nodes, drawn('inside')] }, defaultCamera());
  const working = snapshot({ document: open, view: { camera: defaultCamera() } });
  expect(working.version).toBe(24);
  for (const drawing of [restoreDocument(structuredClone(working)), await readPaintFile(await writePaintFile(working, read), async (tile) => tile)]) {
    expect(drawing.opened![0]!.contents.nodes.at(-1)).toMatchObject({ id: 'inside', shapes: [line] });
  }

  const saved = save([...nodes, drawn('beside')], made);
  for (const drawing of [restoreDocument(structuredClone(saved)), await readPaintFile(await writePaintFile(saved, read), async (tile) => tile)]) {
    expect(drawing.nodes.at(-1)).toMatchObject({ id: 'beside', shapes: [line] });
    expect(drawing.pictures!.get('file')!.contents!.nodes).toMatchObject([{ id: 'paint' }, { id: 'inside', shapes: [line] }]);
  }
});

it('asks for a build that knows soft edges wherever in the drawing they are', async () => {
  const soft: VectorShape = { id: 'soft', matrix: [1, 0, 0, 1, 0, 0], geometry: { kind: 'rect', width: 40, height: 40 }, fill: '#ff0000', soft: 4 };
  const own = contents();
  const within: SmartContents = { ...own, nodes: [...own.nodes, { ...info('soft', 'Soft'), shapes: [soft], tiles: new Map() }] };
  const { nodes } = placed();
  const saved = snapshotDocument(nodes, 'photo', defaultCamera(), {}, true, undefined, false, undefined, undefined, new Map([['file', { ...picture, contents: within }]]));
  expect(saved.version).toBe(25);
  const open = snapshotDocument(nodes, 'photo', defaultCamera(), {}, true, undefined, false, undefined, undefined, new Map([['file', picture]]), [{ open: { layerId: 'photo', camera: defaultCamera(), name: 'Photo', width: 400, height: 300 }, contents: within }]);
  expect(open.version).toBe(25);
  const drawing = await readPaintFile(await writePaintFile(saved, read), async (tile) => tile);
  expect(drawing.pictures!.get('file')!.contents!.nodes.at(-1)).toMatchObject({ shapes: [soft] });

  // Together with a line made of a drawing, which may have soft edges itself.
  const art = { length: 1, tinted: true as const, parts: [{ color: '#000000', contours: [[0, -0.5, 1, -0.5, 1, 0.5, 0, 0.5]] }] };
  const line: VectorShape = {
    id: 'line', matrix: [1, 0, 0, 1, 0, 0], geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 40, y: 30 }] }] }, stroke: { color: '#ff0000', width: 8, art }
  };
  for (const shapes of [[line, soft], [{ ...line, soft: 2 }]]) {
    const both = snapshotDocument([...nodes, { ...info('both', 'Both'), shapes, tiles: new Map() }], 'photo', defaultCamera());
    expect(both.version).toBe(25);
    for (const drawing of [restoreDocument(structuredClone(both)), await readPaintFile(await writePaintFile(both, read), async (tile) => tile)]) {
      expect(drawing.nodes.at(-1)).toMatchObject({ id: 'both', shapes });
    }
  }
});

it('goes on with the history of every level in the next engine', () => {
  const document = placed();
  document.commit([{ layerId: 'below', key: '0,0', before: pixels(4), after: pixels(6) }]);
  document.enter('photo', contents(), defaultCamera());
  document.commit([{ layerId: 'paint', key: '0,0', before: pixels(1), after: pixels(5) }]);
  const history = document.history();
  const saved = restoreDocument(structuredClone(snapshot({ document, view: { camera: defaultCamera() } })));

  const next = createDocument();
  next.replace(saved.nodes, saved.activeId, true, undefined, false, undefined, undefined, undefined, saved.pictures);
  expect(() => next.restoreHistory(history)).toThrow('This history belongs to another drawing.');
  const [open] = saved.opened!;
  next.enter(open!.layerId, open!.contents, open!.camera, open!.changed);
  next.restoreHistory(history);
  expect(next.undo()).toBeTruthy();
  expect(next.state().canUndo).toBe(false);
  next.leave();
  expect(next.state().canUndo).toBe(true);
});

const object: SmartObject = { file: 'file', width: 400, height: 300, matrix: [0.5, 0, 10, 0, 0.5, 20, 0, 0, 1] };
const picture = { name: 'Photo.png', type: 'image/png', length: 3, pieces: [pixels(9)] };

/** A drawing with a layer of paint and a smart object above it. */
function placed() {
  const document = createDocument();
  document.replace([
    { ...info('below', 'Below'), tiles: new Map([['0,0', pixels(4)]]) },
    { ...info('photo', 'Photo'), smartObject: object, tiles: new Map([['0,0', pixels(2)]]) }
  ], 'photo', true, undefined, false, undefined, undefined, undefined, new Map([['file', picture]]));
  return document;
}

function contents(): SmartContents {
  return {
    name: 'Photo', width: 400, height: 300, activeId: 'paint', linearBlending: true,
    nodes: [{ ...info('paint', 'Paint'), tiles: new Map([['0,0', pixels(1)]]) }]
  };
}

function info(id: string, name: string): Omit<Layer, 'tiles'> {
  return { id, name, visible: true, opacity: 1, blend: 'normal' };
}

function pixels(value: number) {
  return new Uint8Array(TILE_BYTES).fill(value);
}
