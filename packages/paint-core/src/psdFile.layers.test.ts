import * as codec from '@taperpaint/psd';
import { psdPicture, readPsdLayers } from '@taperpaint/psd';
import { openPsd } from '@taperpaint/psd/viewer';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { defaultCamera } from './camera';
import { createDocument, type DocumentNode, type Layer, type LayerGroup } from './document';
import { frameContents, type LayerFrame } from './frame';
import { composeStack, quantized, tileSources } from './layerStack';
import { shownLayers } from './layerTree';
import { readPaintFile, writePaintFile } from './paintFile';
import { artboardNodes, hasArtboards, readPsdFile, writePsdFile } from './psdFile';
import { cornersOf, pictureFile, smartObjectFiles } from './smartObject';
import { restoreDocument, snapshotDocument } from './storage';
import { TILE_BYTES, type TileData } from './tilePixels';
import type { VectorShape } from './vectorShapes';

/** The licensed corpus always runs. Include additional local PSD fixtures when present. */
const samples = Object.fromEntries(
  ['../../../tests/fixtures/psd/', '../../psd/test/examples/', '../../psd/test/editor/'].flatMap((directory, index) => {
    const url = new URL(directory, import.meta.url);
    if (index > 0 && !existsSync(url)) {
      return [];
    }

    const files = readdirSync(url).filter((name) => name.endsWith('.psd'));
    return files.map((name) => [name, new Uint8Array(readFileSync(new URL(name, url)))] as const);
  })
);
vi.mock('@taperpaint/psd', async (original) => ({ ...(await original<typeof codec>()) }));

const read = async (data: TileData) => data as Uint8Array;
const view = { width: 100, height: 100 };
const open = (name: string) => readPsdFile(new Blob([samples[name] as Uint8Array<ArrayBuffer>]), view);
const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
type Drawing = Awaited<ReturnType<typeof readPsdFile>>;

describe('Photoshop documents as drawings', () => {
  it('stores each layer before the next is read, for their pixels together may be more than there is memory for', async () => {
    const steps: string[] = [];
    const { openPsdLayers } = codec;
    const opened = vi.spyOn(codec, 'openPsdLayers').mockImplementation(async (bytes) => {
      const reading = await openPsdLayers(bytes);
      return { ...reading, contents: (index) => (steps.push(`read ${reading.outline.nodes[index]!.name}`), reading.contents(index)) };
    });
    const file = new Blob([samples['adjustment-stack.psd'] as Uint8Array<ArrayBuffer>]);
    const { layers } = await readPsdFile(file, view, async (pixels) => (steps.push('store'), pixels));
    opened.mockRestore();

    const course = steps.filter((step, index) => step !== 'store' || steps[index - 1] !== 'store');
    expect(course.slice(0, -1)).toEqual(layers.flatMap(({ name, tiles }) => [`read ${name}`, ...(tiles.size ? ['store'] : [])]));
  });

  it('says that a document is too large, and opens the next one', async () => {
    const bytes = samples['adjustment-stack.psd']!.slice();
    const numbers = new DataView(bytes.buffer);
    // The bounds of the first layer record, after the color mode data, the resources and the count of layers.
    const resources = 30 + numbers.getUint32(26);
    const record = resources + 4 + numbers.getUint32(resources) + 4 + 4 + 2;
    numbers.setInt32(record + 8, 60_000);
    numbers.setInt32(record + 12, 60_000);
    await expect(readPsdFile(new Blob([bytes]), view)).rejects.toThrow('This Photoshop document is too large to open here.');
    expect((await open('adjustment-stack.psd')).layers).toHaveLength(5);
  });

  it('opens a smart object with its picture, and saves it as one wherever it went', async () => {
    const drawing = await open('smart-object.psd');
    const layer = drawing.layers.find(({ smartObject }) => smartObject)!;
    expect(layer).toMatchObject({ name: 'motif', smartObject: { linked: true, width: 128, height: 125 }, psd: { content: 'smart-object' } });
    const corners = [31.921, 8.852, 118.855, 32.146, 96.079, 117.148, 9.145, 93.854];
    cornersOf(layer.smartObject!).forEach((value, index) => expect(value).toBeCloseTo(corners[index]!, 3));
    const { bytes } = await smartObjectFiles({ pictures: new Map(), psdSource: drawing.psdSource }, read).bytes(layer.smartObject!);
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('8BPS');

    const doc = createDocument();
    doc.replace(drawing.nodes, layer.id, false, undefined, false, undefined, drawing.psdSource);
    const [key, before] = [...layer.tiles][0]!;
    const painted = [{ layerId: layer.id, key, before, after: new Uint8Array(TILE_BYTES).fill(255) }];
    const next = { ...layer.smartObject!, matrix: [1, 0, 0, 0, 1, 3, 0.001, 0, 1] as const };
    doc.commit(painted, undefined, { layerId: layer.id, smartObject: next });
    const portable = await writePaintFile(snapshotDocument(doc.nodes, layer.id, defaultCamera(), {}, false, undefined, false, doc.psdSource), read);
    const kept = await readPaintFile(portable, async (tile) => tile);
    expect(kept.nodes).toContainEqual(expect.objectContaining({ id: layer.id, smartObject: next }));

    const saved = (nodes: readonly DocumentNode[]) => writePsdFile(nodes, read, undefined, false, undefined, { source: drawing.psdSource });
    const again = (await readPsdFile(await saved(doc.nodes), view)).layers.find(({ name }) => name === 'motif')!;
    expect(again.smartObject).toMatchObject({ file: next.file, linked: true });
    cornersOf(again.smartObject!).forEach((value, index) => expect(value).toBeCloseTo(cornersOf(next)[index]!, 6));

    // Turned into pixels it is none any more, also where they still look as Photoshop drew them.
    doc.undo();
    doc.changeLayer({ type: 'rasterize', id: layer.id });
    const plain = (await readPsdFile(await saved(doc.nodes), view)).layers.find(({ name }) => name === 'motif')!;
    expect(plain).not.toHaveProperty('smartObject');
    expect(plain.psd).not.toHaveProperty('content');
  });

  it.each(['deleted', 'turned into pixels', 'given another picture'])('leaves the file of a smart object out that was %s, which Photoshop would not open', async (how) => {
    const drawing = await open('smart-object.psd');
    const layer = drawing.layers.find(({ smartObject }) => smartObject)!;
    const { file } = layer.smartObject!;
    const doc = createDocument();
    doc.replace(drawing.nodes, layer.id, false, undefined, false, undefined, drawing.psdSource);
    const png = new Blob([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], { type: 'image/png' });
    const [other, picture] = await pictureFile(png, 'Other.png');
    if (how === 'given another picture') {
      const { linked: _linked, ...place } = layer.smartObject!;
      const [key, before] = [...layer.tiles][0]!;
      const drawn = [{ layerId: layer.id, key, before, after: new Uint8Array(TILE_BYTES).fill(255) }];
      doc.commit(drawn, undefined, { layerId: layer.id, smartObject: { ...place, file: other } });
    } else {
      doc.changeLayer(how === 'deleted' ? { type: 'delete', id: layer.id } : { type: 'rasterize', id: layer.id });
    }

    const save = (nodes: readonly DocumentNode[], pictures = new Map([[other, picture]])) =>
      writePsdFile(nodes, read, undefined, false, undefined, { source: drawing.psdSource, pictures });
    const files = async (blob: Blob) => smartObjectFiles({ pictures: new Map(), psdSource: (await readPsdFile(blob, view)).psdSource }, read);
    await expect((await files(await save(doc.nodes))).bytes({ file, linked: true })).rejects.toThrow('missing');
    expect((await (await files(await save(drawing.nodes))).bytes({ file, linked: true })).name).toBe('motif.psb');
  });

  it('keeps smart objects of both kinds and text on a line in one drawing', async () => {
    const drawing = await open('smart-object.psd');
    const linked = drawing.layers.find(({ smartObject }) => smartObject)!;
    const bytes = Uint8Array.from({ length: 5000 }, (_, index) => index % 251);
    const [file, picture] = await pictureFile(new Blob([bytes], { type: 'image/png' }), 'Photo');
    const own = { id: 'own', name: 'own', visible: true, opacity: 1, blend: 'normal', tiles: new Map() } as const;
    const placed: Layer = { ...own, smartObject: { file, width: 40, height: 20, matrix: [2, 0, 300, 0, 2, 200, 0, 0, 1] } };
    const text: VectorShape = {
      id: 'text', matrix: [1, 0, 0, 1, 0, 0], fill: '#ff0000',
      geometry: {
        kind: 'text', text: 'A', font: 'sans', size: 10, lineHeight: 1.2, align: 'left', width: 10, height: 12,
        outlines: [[[0, 0, 0.5, -1, 1, 0]]], letters: [[0, 0, 1, 0.5]], typeset: { baseline: 1, rise: 0.7, faces: [{ end: 1, postScript: 'Test' }] },
        line: { closed: false, nodes: [{ x: 0, y: 0 }, { x: 40, y: 30 }], at: 0.5 }
      }
    };
    const nodes = [...drawing.nodes, placed, { ...own, id: 'text', shapes: [text] }];
    const saved = snapshotDocument(nodes, 'text', defaultCamera(), {}, false, undefined, false, drawing.psdSource, undefined, new Map([[file, picture]]));
    expect(saved.version).toBe(22);
    for (const kept of [restoreDocument(saved), await readPaintFile(await writePaintFile(saved, read), async (tile) => tile)]) {
      const node = (id: string) => kept.nodes.find((one) => one.id === id);
      expect([node(linked.id), node('own'), node('text')]).toMatchObject([{ smartObject: linked.smartObject }, { smartObject: placed.smartObject }, { shapes: [text] }]);
      const files = smartObjectFiles({ pictures: kept.pictures!, psdSource: kept.psdSource }, read);
      expect((await files.bytes(placed.smartObject!)).bytes).toEqual(bytes);
      expect(String.fromCharCode(...(await files.bytes(linked.smartObject!)).bytes.subarray(0, 4))).toBe('8BPS');
    }
  });

  it('saves a placed picture as a smart object with its file, relative to the canvas', async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, ...Array.from({ length: 5000 }, (_, index) => index % 251)]);
    const [file, picture] = await pictureFile(new Blob([png], { type: 'image/png' }), 'Photo');
    const smartObject = { file, width: 40, height: 20, matrix: [2, 0, 300, 0, 2, 200, 0, 0, 1] as const };
    const layer = (id: string): Layer => ({
      id, name: id, visible: true, opacity: 1, blend: 'normal', smartObject, tiles: new Map([['1,0', new Uint8Array(TILE_BYTES).fill(255)]])
    });
    const pictures = new Map([[file, picture]]);
    const region = { left: 256, top: 0, width: 256, height: 256 };
    const blob = await writePsdFile([layer('a'), layer('b')], read, region, false, undefined, { pictures });
    const { layers, psdSource } = await readPsdFile(blob, view);
    expect(layers.map(({ smartObject }) => smartObject && cornersOf(smartObject))).toEqual(Array(2).fill([44, 200, 124, 200, 124, 240, 44, 240]));
    expect(new Set(layers.map(({ smartObject }) => smartObject!.file)).size).toBe(1);
    expect(await smartObjectFiles({ pictures: new Map(), psdSource }, read).bytes(layers[0]!.smartObject!)).toMatchObject({ name: 'Photo.png', bytes: png });
    await expect(writePsdFile([layer('a')], read, region)).rejects.toThrow('missing');
  });

  it.each(Object.keys(samples))('%s keeps its look in Photoshop through an untouched save', async (name) => {
    const drawing = await open(name);
    const artboards = hasArtboards(drawing.nodes);
    const saved = await bytesOf(
      await writePsdFile(artboards ? drawing.nodes : inCanvas(drawing.nodes), read, undefined, false, undefined, { source: drawing.psdSource, artboards })
    );
    const reopened = await readPsdFile(new Blob([saved]), view);
    const facts = (nodes: ReturnType<typeof outline>) =>
      drawing.psdSource ? nodes : nodes.map((node) => ({ ...node, psd: undefined }));
    expect(facts(outline(reopened))).toEqual(facts(outline(drawing)));
    if (drawing.psdSource && !name.includes('16')) {
      // Translucent colors are stored premultiplied, which can move them by a level.
      expect(farthest(await rendered(saved), await rendered(samples[name]!))).toBeLessThanOrEqual(2);
    }
  });

  const comparisons = [
    'pass-through-groups.psd',
    'groups.psd',
    'masks.psd',
    'adjustment-stack.psd',
    'flat-rgb8.psd',
    'layer-comps.psd'
  ];
  for (const name of comparisons) {
    it.skipIf(!samples[name])(`${name} shows on the canvas as Photoshop shows it`, async () => {
      const drawing = await open(name);
      const { width, height } = drawing.psdSource!;
      const expected = await rendered(samples[name]!);
      const layers = shownLayers(drawing.nodes);
      let beyond = 0;
      for (let ty = 0; ty * 256 < height; ty++) {
        for (let tx = 0; tx * 256 < width; tx++) {
          const { read: pixels, readMask } = tileSources(`${tx},${ty}`, read);
          const tile = quantized(await composeStack(layers, TILE_BYTES / 4, pixels, false, undefined, readMask));
          for (let y = 0; y < Math.min(256, height - ty * 256); y++) {
            for (let x = 0; x < Math.min(256, width - tx * 256); x++) {
              const at = ((ty * 256 + y) * width + tx * 256 + x) * 4;
              const alpha = expected[at + 3]!;
              for (let channel = 0; channel < 4; channel++) {
                const value = channel === 3 ? alpha : (expected[at + channel]! * alpha) / 255;
                beyond += Number(Math.abs(tile[(y * 256 + x) * 4 + channel]! - value) > 3);
              }
            }
          }
        }
      }

      expect(beyond / (width * height * 4)).toBeLessThan(0.01);
    });
  }

  it('keeps the Photoshop document inside a Paint file', async () => {
    const drawing = await open('type-with-layer-styles.psd');
    const saved = snapshotDocument(
      drawing.nodes,
      drawing.activeId,
      defaultCamera(),
      {},
      false,
      undefined,
      false,
      drawing.psdSource
    );
    const reopened = await readPaintFile(await writePaintFile(saved, read));
    expect(saved.version).toBe(8);
    expect(reopened.psdSource).toEqual(drawing.psdSource);
    expect(outline(reopened)).toEqual(outline(drawing));

    const adjusted = await open('adjustment-stack.psd');
    const file = await writePaintFile(snapshotDocument(adjusted.nodes, adjusted.activeId, defaultCamera()), read);
    const tables = (nodes: Drawing['nodes']) => nodes.map((node) => (node as Layer).adjustment);
    expect(tables((await readPaintFile(file)).nodes)).toEqual(tables(adjusted.nodes));
  });

  it('makes text ordinary pixels once it is painted on, until that is undone', async () => {
    const drawing = await open('type-with-layer-styles.psd');
    const doc = createDocument();
    doc.replace(drawing.nodes, drawing.activeId, false, undefined, false, undefined, drawing.psdSource);
    const text = doc.nodes.find((node) => node.psd?.content === 'text') as Layer;
    const [key, before] = [...text.tiles][0]!;
    doc.commit([{ layerId: text.id, key, before, after: new Uint8Array(TILE_BYTES).fill(255) }]);
    expect(doc.node(text.id)!.psd).toEqual({ ...text.psd, content: undefined, text: undefined });

    const contents = async () => {
      const file = await writePsdFile(inCanvas(doc.nodes), read, undefined, false, undefined, { source: doc.psdSource });
      return (await readPsdFile(file, view)).nodes.map(({ psd }) => [psd?.content, psd?.effects]);
    };
    const origin = drawing.nodes.map(({ psd }) => [psd?.content, psd?.effects]);
    const index = drawing.nodes.findIndex(({ id }) => id === text.id);
    expect(await contents()).toEqual(origin.map((entry, at) => (at === index ? [undefined, entry[1]] : entry)));
    doc.undo();
    expect(await contents()).toEqual(origin);
  });

  it('keeps text that went elsewhere with its pixels, and in a frame that moved, as text', async () => {
    const drawing = await open('type-with-layer-styles.psd');
    const doc = createDocument();
    doc.replace(drawing.nodes, drawing.activeId, false, undefined, false, undefined, drawing.psdSource);
    const layer = doc.nodes.find((node) => node.psd?.content === 'text') as Layer;
    const { text } = layer.psd!;
    expect(text).toMatchObject({ text: 'STYLED', transform: [1, 0, 0, 1, 16, 72] });
    const moved = { ...text!, transform: [1, 0, 0, 1, 116, 52] as [number, number, number, number, number, number] };
    const [key, before] = [...layer.tiles][0]!;
    // What the transform tool commits: the pixels where they went, and the text with them.
    doc.commit([{ layerId: layer.id, key, before, after: new Uint8Array(TILE_BYTES).fill(255) }], undefined, { layerId: layer.id, text: moved });
    const frame = doc.nodes.find((node) => node.kind === 'group' && node.frame)!;
    doc.moveFrame([{ id: frame.id, dx: 500, dy: 0 }], new Map());
    expect(doc.node(layer.id)!.psd).toMatchObject({ content: 'text', placed: true, text: { transform: [1, 0, 0, 1, 616, 52] } });

    const { left, top, width, height } = (doc.node(frame.id) as { frame: LayerFrame }).frame;
    const file = await writePsdFile(frameContents(doc.nodes, frame.id), read, { left, top, width, height }, false, undefined, {
      source: doc.psdSource, corner: { left, top }
    });
    const saved = (await readPsdFile(file, view)).nodes.flatMap(({ psd }) => (psd?.text ? [psd.text] : []));
    expect(saved).toEqual([moved]);
  });

  it('writes frames as artboards of one document, each where it lies, with all that its layers have', async () => {
    const doc = createDocument();
    const red = new Uint8Array(TILE_BYTES).map((_, index) => (index % 4 === 0 || index % 4 === 3 ? 255 : 0));
    for (const [name, left] of [['One', 0], ['Two', 600]] as const) {
      doc.changeLayer({ type: 'add-frame', name, frame: { left, top: 20, width: 200, height: 100, clips: true } });
      doc.commit([{ layerId: doc.activeId, key: `${Math.floor(left / 256)},0`, before: undefined, after: red }]);
    }

    const frames = doc.nodes.flatMap((node) => (node.kind === 'group' ? [node] : []));
    doc.changeLayer({ type: 'delete', id: doc.nodes.find(({ name }) => name === 'Layer 1')!.id });
    const nodes = artboardNodes(doc.nodes);
    const canvas = { left: 0, top: 20, width: 800, height: 100 };
    const write = async (artboards: boolean) => bytesOf(await writePsdFile(nodes, read, canvas, false, undefined, { keepsOutside: true, artboards }));
    const boards = await readPsdLayers(await write(true));
    expect([boards.width, boards.height]).toEqual([800, 100]);
    expect(boards.nodes.map(({ name, artboard, mask }) => [name, artboard, !!mask])).toEqual([
      ['Layer 2', undefined, false], ['One', { left: 0, top: 0, width: 200, height: 100 }, false],
      ['Layer 3', undefined, false], ['Two', { left: 600, top: 0, width: 200, height: 100 }, false]
    ]);
    // Paint outside of the artboard is there, and only hidden.
    expect(boards.nodes[0]).toMatchObject({ top: -20, height: 256, width: 256 });
    // Photoshop reads an artboard as fully opaque, so what a frame has of that goes into a folder in it.
    const faded = artboardNodes(doc.nodes.map((node) => (node === frames[0] ? { ...node, opacity: 0.5 } : node)));
    const file = await writePsdFile(faded, read, canvas, false, undefined, { keepsOutside: true, artboards: true });
    expect((await readPsdLayers(await bytesOf(file))).nodes.map(({ name, parent, artboard, opacity }) => [name, parent, !!artboard, Math.round(opacity * 100)])).toEqual([
      ['Layer 2', 1, false, 100], ['One', 2, false, 50], ['One', undefined, true, 100], ['Layer 3', 4, false, 100], ['Two', undefined, true, 100]
    ]);
    // As folders they need masks for that.
    expect((await readPsdLayers(await write(false))).nodes.filter(({ group }) => group).map(({ artboard, mask }) => [artboard, !!mask])).toEqual([[undefined, true], [undefined, true]]);
    // The file opens as the frames it was made of, on its canvas.
    const again = await readPsdFile(new Blob([(await write(true)) as Uint8Array<ArrayBuffer>]), view);
    expect(again.nodes.map(({ name, parentId, ...node }) => [name, again.nodes.find(({ id }) => id === parentId)?.name, 'frame' in node ? node.frame : undefined])).toEqual([
      ['Layer 2', 'One', undefined], ['One', undefined, { left: 0, top: 0, width: 200, height: 100, clips: true, psdCorner: { left: 0, top: 0 }, artboard: true }],
      ['Layer 3', 'Two', undefined], ['Two', undefined, { left: 600, top: 0, width: 200, height: 100, clips: true, psdCorner: { left: 0, top: 0 }, artboard: true }]
    ]);
  });

  it('saves the artboards of an opened document as they are now, with their backgrounds', async () => {
    const drawing = await open('artboards.psd');
    const doc = createDocument();
    doc.replace(drawing.nodes, drawing.activeId, false, undefined, false, undefined, drawing.psdSource);
    const board = (name: string) => doc.nodes.find((node) => node.name === name && node.kind === 'group' && node.frame)!;
    expect(drawing.canvas).toEqual({ width: 900, height: 500 });
    // It looks as Photoshop saved it, white where nothing is painted.
    const background = [255, 255, 255];
    expect([board('One'), board('Two')].map((node) => [node.psd?.hidden, node.kind === 'group' && node.frame?.background])).toEqual([[undefined, background], [undefined, background]]);
    expect(drawing.psdOpened.notShown).toBe(0);
    const canvas = { left: 0, top: 0, ...drawing.canvas };
    const unchanged = await writePsdFile(artboardNodes(doc.nodes), read, canvas, false, undefined, { source: doc.psdSource, keepsOutside: true, artboards: true });
    const [before, after] = [await psdPicture(samples['artboards.psd']!), await psdPicture(await bytesOf(unchanged))];
    expect(after.pixels.length).toBe(before.pixels.length);
    expect(after.pixels.every((value, index) => Math.abs(value - before.pixels[index]!) <= 1)).toBe(true);
    // They are frames of a drawing that was saved in between.
    const portable = await writePaintFile(snapshotDocument(doc.nodes, drawing.activeId, defaultCamera(), {}, false, undefined, false, doc.psdSource), read);
    expect((await readPaintFile(portable, async (tile) => tile)).nodes.filter(({ kind }) => kind === 'group')).toEqual(doc.nodes.filter(({ kind }) => kind === 'group'));

    doc.moveFrame([{ id: board('Two').id, dx: 100, dy: 50 }], new Map());
    doc.changeLayer({ type: 'update', id: board('One').id, patch: { opacity: 0.5 } });
    const [one, blue] = [board('One') as LayerGroup, [20, 120, 220] as [number, number, number]];
    doc.changeLayer({ type: 'update', id: one.id, patch: { frame: { ...one.frame!, background: blue } } });
    const saved = await writePsdFile(artboardNodes(doc.nodes), read, { left: 0, top: 0, width: 1000, height: 550 }, false, undefined, {
      source: doc.psdSource, keepsOutside: true, artboards: true
    });
    const boards = (await readPsdLayers(await bytesOf(saved))).nodes.flatMap(({ name, artboard, opacity }) => (artboard ? [[name, artboard, opacity]] : []));
    expect(boards).toEqual([
      ['One', { left: 0, top: 0, width: 400, height: 300, background: blue }, 1], ['Two', { left: 600, top: 50, width: 400, height: 500, background }, 1]
    ]);
  });

  it('does not paint on an adjustment, but on its mask', async () => {
    const drawing = await open('adjustment-stack.psd');
    const doc = createDocument();
    doc.replace(drawing.nodes, drawing.activeId, false);
    const { id } = doc.nodes.find((node) => node.psd?.content === 'adjustment')!;
    doc.changeLayer({ type: 'delete-mask', id });
    doc.changeLayer({ type: 'select', id });
    expect([doc.activeTarget.type, doc.activeLayer, doc.state().activePaintable]).toEqual(['none', undefined, false]);
    doc.changeLayer({ type: 'add-mask', id });
    expect([doc.activeTarget.type, doc.state().activePaintable]).toEqual(['mask', true]);
    // The state names it an adjustment without sending its table.
    expect(doc.state().nodes.find((node) => node.id === id)).toMatchObject({ isAdjustment: true });
  });
});

/** The layers and folders of an opened document, without the frame that is its canvas. */
const inCanvas = (nodes: Drawing['nodes'] | readonly DocumentNode[]) => frameContents<DocumentNode>(nodes, nodes.at(-1)!.id);

/** What identifies the nodes of a drawing, whatever their IDs. */
function outline({ nodes }: { nodes: Drawing['nodes'] }) {
  return nodes.map(({ id: _id, parentId, mask, ...node }) => ({
    ...node,
    ...('tiles' in node ? { tiles: [...node.tiles.keys()] } : {}),
    psd: node.psd && { ...node.psd, record: undefined },
    parent: nodes.findIndex((other) => other.id === parentId),
    mask: mask && { ...mask, id: undefined }
  }));
}

/** The document's layers as Photoshop composites them, straight RGBA. */
async function rendered(bytes: Uint8Array): Promise<Uint8Array> {
  const opened = await openPsd(bytes);
  if (!opened.ok) {
    throw new Error(opened.error.message);
  }

  const { width, height } = opened.value.info;
  const result = opened.value.renderRegion(
    { left: 0, top: 0, width, height },
    {
      linearBlending: false,
      approximate: true,
      textGamma: 1.45,
      vectorPaths: false,
      typeLayers: false,
      smartObjects: null
    }
  );
  if (!result.ok) {
    throw new Error(result.error.message);
  }

  const pixels = result.value.pixels.slice();
  opened.value.close();
  return pixels;
}

/** The largest difference of two straight images, colors weighted by their alpha. */
function farthest(a: Uint8Array, b: Uint8Array) {
  let most = 0;
  for (let index = 0; index < a.length; index++) {
    const weight = index % 4 === 3 ? 1 : a[index - (index % 4) + 3]! / 255;
    most = Math.max(most, Math.abs(a[index]! - b[index]!) * weight);
  }

  return most;
}
