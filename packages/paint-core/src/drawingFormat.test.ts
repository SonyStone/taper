import { expect, it } from 'vitest';
import { defaultCamera } from './camera';
import { createDocument } from './document';
import { checkFormat, formatOf, namedVersion, type DrawingPart } from './drawingFormat';
import { readPaintFile, writePaintFile } from './paintFile';
import { decodeDocument, encodeDocument, restoreDocument, snapshotDocument } from './storage';

/** Two features that were made side by side: neither has a number to compete for. */
const parts: readonly DrawingPart[] = [
  { since: 25, node: ({ name }) => name === 'Old' },
  { since: 'glowing edges', node: ({ name }) => name.includes('Glow') },
  { since: 'mirrored folders', node: ({ name }) => name.includes('Mirror') }
];
const [layer] = createDocument().layers;
const named = (...names: string[]) => ({ nodes: names.map((name, index) => ({ ...layer!, id: `${index}`, name })) });

it('names what a drawing needs from version 26 on, and leaves the version of any other as it was', () => {
  expect(formatOf(named('Plain'), parts)).toEqual({ version: 4 });
  expect(formatOf(named('Old', 'Plain'), parts)).toEqual({ version: 25 });
  expect(formatOf(named('Mirror', 'Old', 'Glow'), parts)).toEqual({ version: namedVersion, needs: ['glowing edges', 'mirrored folders'] });
  const inside = { name: 'File', type: 'image/png', length: 1, pieces: [], contents: { name: 'File', width: 1, height: 1, activeId: '0', linearBlending: true, ...named('Glow') } };
  expect(formatOf({ ...named('Plain'), pictures: new Map([['file', inside]]) }, parts).needs).toEqual(['glowing edges']);
});

it('opens a drawing that needs only what this build knows', () => {
  expect(() => checkFormat({ version: namedVersion, needs: ['mirrored folders'] }, parts)).not.toThrow();
  const saved = { ...snapshotDocument([layer!], layer!.id, defaultCamera()), version: namedVersion, needs: [] };
  expect(restoreDocument(saved).nodes).toHaveLength(1);
});

it('says what a drawing of a newer build has, or that the build is newer, whatever the drawing is saved as', async () => {
  const saved = snapshotDocument([layer!], layer!.id, defaultCamera());
  const read = async (pixels: unknown) => pixels as Uint8Array;
  const glowing = { ...saved, version: namedVersion, needs: ['glowing edges'] };
  expect(() => restoreDocument(glowing)).toThrow('This drawing has glowing edges, which this version of Taper cannot show yet.');
  expect(() => decodeDocument(encodeDocument(glowing))).toThrow('glowing edges');
  await expect(writePaintFile(glowing, read).then((file) => readPaintFile(file))).rejects.toThrow('glowing edges');

  const newer = await writePaintFile({ ...saved, version: namedVersion + 1 }, read);
  await expect(readPaintFile(newer)).rejects.toThrow('This drawing was saved by a newer version of Taper.');

  // It may keep its layers in another way.
  const bytes = new Uint8Array(await (await writePaintFile({ ...glowing, layers: [] }, read)).arrayBuffer());
  const at = String.fromCharCode(...bytes).indexOf('"layers":[]');
  bytes.set(new TextEncoder().encode('"layers":{}'), at);
  await expect(readPaintFile(new Blob([bytes]))).rejects.toThrow('glowing edges');
});

it.each([[4, 'PAINT5\r\n'], [8, 'PAINT9\r\n'], [9, 'PAINT10\n'], [25, 'PAINT26\n'], [26, 'PAINT27\n']])('starts files of version %i as builds before and after it do', async (version, start) => {
  const saved = { ...snapshotDocument([layer!], layer!.id, defaultCamera()), version };
  const file = await writePaintFile(saved, async (pixels) => pixels as Uint8Array);
  expect(await file.slice(0, 8).text()).toBe(start);
  expect((await readPaintFile(file)).nodes).toHaveLength(1);
});
