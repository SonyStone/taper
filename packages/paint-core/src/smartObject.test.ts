import { expect, it } from 'vitest';
import { defaultCamera } from './camera';
import { createDocument, type RasterInfo } from './document';
import { readPaintFile, writePaintFile } from './paintFile';
import { cornersOf, embedsInPsd, matrixTo, pictureFile, smartObjectFiles, type SmartObject } from './smartObject';
import { restoreDocument, savedTiles, snapshotDocument } from './storage';
import { TILE_BYTES, type TileData } from './tilePixels';

const read = async (tile: TileData) => tile as Uint8Array;
const matrix = [0.5, 0, 10, 0, 0.5, 20, 0, 0, 1] as const;

it('keeps the pixels of a smart object to its picture, until something else changes them, and undo brings it back', async () => {
  const { document, file } = await placed();
  expect(document.state()).toMatchObject({ activePaintable: false, activeTarget: { type: 'none' } });

  const next: SmartObject = { ...smart(document)!, matrix: [2, 0, 10, 0, 2, 20, 0, 0, 1] };
  const tiles = (value: number) => [{ layerId: 'photo', key: '0,0', before: pixels(1), after: pixels(value) }];
  document.commit(tiles(2), undefined, { layerId: 'photo', smartObject: next });
  expect(smart(document)).toEqual(next);
  document.commit(tiles(3));
  expect(smart(document)).toBeUndefined();
  expect(document.state().activePaintable).toBe(true);
  document.undo();
  document.undo();
  expect(smart(document)).toEqual({ file, width: 400, height: 300, matrix });

  document.changeLayer({ type: 'rasterize', id: 'photo' });
  expect(smart(document)).toBeUndefined();
  // Undo needs the picture still; a drawing that never goes back does not.
  expect([...document.neededPictures().keys()]).toEqual([file]);
  document.replace(document.nodes, 'photo', true, undefined, false, undefined, undefined, undefined, document.pictures);
  expect(document.neededPictures().size).toBe(0);
});

it('moves with its frame, and shares its picture with a copy', async () => {
  const { document, file } = await placed();
  document.changeLayer({ type: 'duplicate', id: 'photo' });
  const smartObjects = document.nodes.flatMap((node) => (node.kind !== 'group' && node.smartObject ? [node.smartObject.file] : []));
  expect(smartObjects).toEqual([file, file]);
  document.changeLayer({ type: 'add-frame', frame: { left: 0, top: 0, width: 400, height: 300, clips: false }, ids: ['photo'] });
  const frame = document.nodes.find(({ kind }) => kind === 'group')!;
  document.moveFrame([{ id: frame.id, dx: 256, dy: 512 }], new Map([['photo', new Map([['1,2', pixels(1)]])]]));
  expect(smart(document)!.matrix).toEqual([0.5, 0, 266, 0, 0.5, 532, 0, 0, 1]);
});

it('is saved with its picture byte for byte, in a version that older builds refuse', async () => {
  const { document, file, bytes } = await placed();
  const saved = snapshotDocument(document.nodes, 'photo', defaultCamera(), {}, true, undefined, false, undefined, undefined, document.neededPictures());
  expect(saved.version).toBe(20);
  // Storage keeps the tiles that these name.
  expect([...savedTiles(saved)]).toHaveLength(1 + Math.ceil(bytes.length / TILE_BYTES));
  const portable = await writePaintFile(saved, read);
  for (const drawing of [restoreDocument(saved), await readPaintFile(portable, async (tile) => tile)]) {
    expect(drawing.nodes).toContainEqual(expect.objectContaining({ id: 'photo', smartObject: { file, width: 400, height: 300, matrix } }));
    const picture = drawing.pictures!.get(file)!;
    expect(picture).toMatchObject({ name: 'Photo.jpg', type: 'image/jpeg' });
    expect(await smartObjectFiles({ pictures: drawing.pictures! }, read).bytes({ file })).toEqual({ name: 'Photo.jpg', type: 'image/jpeg', bytes });
  }

  const cut = saved.pictures!.map((picture) => ({ ...picture, pieces: picture.pieces.slice(1) }));
  expect(() => restoreDocument({ ...saved, pictures: cut })).toThrow('incomplete');
});

it('puts a picture at four corners and finds them again, in perspective as well', () => {
  for (const corners of [
    [10, 20, 210, 20, 210, 120, 10, 120], [210, 20, 10, 20, 10, 120, 210, 120], [50, 0, 100, 50, 50, 100, 0, 50], [0, 10, 100, 0, 100, 80, 0, 60]
  ]) {
    const matrix = matrixTo(400, 200, corners);
    cornersOf({ width: 400, height: 200, matrix }).forEach((value, index) => expect(value).toBeCloseTo(corners[index]!, 9));
  }

  expect(matrixTo(100, 50, [5, 6, 205, 6, 205, 106, 5, 106])).toEqual([2, 0, 5, 0, 2, 6, 0, 0, 1]);
});

it('tells the files that a Photoshop document holds as they are, and one that is missing', async () => {
  const starts = (...bytes: number[]) => embedsInPsd(Uint8Array.from(bytes));
  expect([starts(0x89, 0x50, 0x4e, 0x47), starts(0xff, 0xd8, 0xff), starts(0x38, 0x42, 0x50, 0x53), starts(0x52, 0x49, 0x46, 0x46), starts()]).toEqual([true, true, true, false, false]);
  await expect(smartObjectFiles({ pictures: new Map() }, read).bytes({ file: 'a' })).rejects.toThrow('missing');
  await expect(smartObjectFiles({ pictures: new Map() }, read).bytes({ file: 'a', linked: true })).rejects.toThrow('missing');
});

/** A drawing with a smart object, `photo`, whose file takes more than one piece. */
async function placed() {
  const bytes = Uint8Array.from({ length: TILE_BYTES + 1000 }, (_, index) => (index * 7919) >> 3);
  const [file, picture] = await pictureFile(new Blob([bytes], { type: 'image/jpeg' }), 'Photo.jpg');
  const document = createDocument();
  const layer: RasterInfo = { id: 'photo', name: 'Photo', visible: true, opacity: 1, blend: 'normal', smartObject: { file, width: 400, height: 300, matrix } };
  document.keepPictures(new Map([[file, picture]]));
  document.commit([{ layerId: 'photo', key: '0,0', before: undefined, after: pixels(1) }], layer);
  return { document, file, bytes };
}

function smart(document: ReturnType<typeof createDocument>) {
  const node = document.node('photo');
  return node?.kind === 'group' ? undefined : node?.smartObject;
}

function pixels(value: number) {
  return new Uint8Array(TILE_BYTES).fill(value);
}
