import { openPsd } from '@taperpaint/psd/viewer';
import { describe, expect, it } from 'vitest';
import { defaultCamera } from './camera';
import { createDocument, planes, TILE_BYTES, type DocumentNode, type Layer, type LayerFrame, type LayerGroup } from './document';
import { createEffectCoverage } from './effectCoverage';
import { enclosingFrame, frameClip, frameContents, MAX_FRAMES } from './frame';
import type { LayerEffect } from './layerEffects';
import { layersAt } from './layersAt';
import { newMask, packMaskTile, MASK_TILE_PIXELS } from './layerMask';
import { composeStack, quantized, tileSources } from './layerStack';
import { MAX_FOLDER_DEPTH, paintedLayers, shownLayers } from './layerTree';
import { paintedArea } from './runtime/drawingPicture';
import { readPaintFile, writePaintFile } from './paintFile';
import { inspectPixel } from './pixelProvenance';
import { readPsdFile, writePsdFile } from './psdFile';
import { shiftTiles } from './shiftTiles';
import { decodeDocument, encodeDocument, restoreDocument, snapshotDocument } from './storage';
import { documentHash } from './tileHash';
import { pixelAt, type TileData } from './tilePixels';

type Doc = ReturnType<typeof createDocument>;
const read = async (data: TileData) => data as Uint8Array;
const rect = { left: 10, top: 20, width: 100, height: 50 };
const red = [255, 0, 0, 255];
const blue = [0, 0, 255, 255];

/** A blue layer at the root under a clipping frame with a red layer, both painted over tiles 0,0 and -1,0. */
function framed(frame: Partial<LayerFrame> = {}) {
  const doc = createDocument();
  const loose = doc.activeId;
  fill(doc, loose, blue);
  doc.changeLayer({ type: 'add-frame', frame: { ...rect, clips: true, ...frame } });
  const inner = doc.activeId;
  fill(doc, inner, red);
  return { doc, loose, inner, frame: doc.node(inner)!.parentId! };
}

function fill(doc: Doc, layerId: string, color: number[]) {
  const pixels = new Uint8Array(TILE_BYTES);
  for (let index = 0; index < TILE_BYTES; index += 4) pixels.set(color, index);
  const { tiles } = doc.node(layerId) as Layer;
  doc.commit(['0,0', '-1,0'].map((key) => ({ layerId, key, before: tiles.get(key), after: pixels.slice() })));
}

/** The pixel the drawing shows at `x`, `y`, premultiplied RGBA. */
async function shown(doc: Pick<Doc, 'nodes' | 'effectCoverage'>, x: number, y: number) {
  const [tx, ty] = [Math.floor(x / 256), Math.floor(y / 256)];
  const sources = tileSources(`${tx},${ty}`, read);
  const layers = shownLayers(doc.nodes, doc.effectCoverage);
  const image = quantized(await composeStack(layers, TILE_BYTES / 4, sources.read, false, undefined, sources.readMask));
  const at = ((y - ty * 256) * 256 + x - tx * 256) * 4;
  return [...image.subarray(at, at + 4)];
}

const frameOf = (doc: Doc, id: string) => (doc.node(id) as LayerGroup).frame!;

describe('a frame', () => {
  it('is a folder with an empty layer to paint on, added as one undo step', () => {
    const { doc, frame, inner } = framed();
    expect(doc.node(frame)).toMatchObject({ kind: 'group', name: 'Frame 1', blend: 'normal', frame: { ...rect, clips: true } });
    expect(enclosingFrame(doc.nodes, inner)?.id).toBe(frame);
    doc.undo();
    doc.undo();
    expect(doc.nodes.map(({ name }) => name)).toEqual(['Layer 1']);
    doc.redo();
    expect(frameOf(doc, frame)).toEqual({ ...rect, clips: true });
  });

  it('shows its layers only within its rectangle, to the pixel, and keeps what it hides', async () => {
    const { doc, frame, inner } = framed();
    expect(await Promise.all([[10, 20], [109, 69], [9, 20], [10, 19], [110, 69], [109, 70], [-1, 30]].map(([x, y]) => shown(doc, x!, y!))))
      .toEqual([red, red, blue, blue, blue, blue, blue]);
    expect((doc.node(inner) as Layer).tiles.size).toBe(2);

    doc.changeLayer({ type: 'update', id: frame, patch: { frame: { ...rect, left: -5, width: 20, clips: true } } });
    expect(await Promise.all([[-5, 30], [14, 30], [15, 30], [-6, 30]].map(([x, y]) => shown(doc, x!, y!)))).toEqual([red, red, blue, blue]);
  });

  it('lets the drawing out of the rectangle when it does not clip', async () => {
    const { doc, frame } = framed({ clips: false });
    expect(await shown(doc, 200, 200)).toEqual(red);
    doc.changeLayer({ type: 'update', id: frame, patch: { frame: { ...rect, clips: true } } });
    expect(await shown(doc, 200, 200)).toEqual(blue);
    doc.undo();
    expect(await shown(doc, 200, 200)).toEqual(red);
  });

  it('clips together with a mask, a clipping layer, a Pass Through fade and effects', async () => {
    const { doc, frame, inner } = framed();
    doc.changeLayer({ type: 'add-mask', id: frame });
    const { mask } = doc.node(frame)!;
    const half = new Uint8Array(MASK_TILE_PIXELS).fill(255);
    for (let y = 0; y < 256; y++) half.fill(0, y * 256, y * 256 + 50);
    doc.commit([{ layerId: mask!.id, key: '0,0', before: undefined, after: packMaskTile(half) }]);
    const across = () => Promise.all([5, 49, 50, 109, 110].map((x) => shown(doc, x, 30)));
    expect(await across()).toEqual([blue, blue, red, red, blue]);
    doc.changeLayer({ type: 'update', id: frame, patch: { blend: 'pass-through' } });
    expect(await across()).toEqual([blue, blue, red, red, blue]);

    doc.changeLayer({ type: 'add', place: { parentId: null, anchorId: frame, side: 'above' }, patch: { clipping: true } });
    const green = [0, 255, 0, 255];
    fill(doc, doc.activeId, green);
    expect(await across()).toEqual([blue, blue, green, green, blue]);
    doc.changeLayer({ type: 'update', id: frame, patch: { blend: 'normal' } });
    expect(await across()).toEqual([blue, blue, green, green, blue]);

    doc.changeLayer({ type: 'delete', ids: [doc.activeId] });
    const overlay: LayerEffect = { kind: 'colorOverlay', blend: 'normal', opacity: 1, color: [0, 255, 0] };
    doc.changeLayer({ type: 'update', id: frame, patch: { effects: [overlay] } });
    doc.setEffectCoverage((await createEffectCoverage(read).update(doc.nodes, false)).coverage);
    expect(await across()).toEqual([blue, blue, green, green, blue]);
    expect(await layersAt(doc.nodes, { left: 60, top: 30, width: 1, height: 1 }, read)).toContain(inner);
    expect(await layersAt(doc.nodes, { left: 120, top: 30, width: 1, height: 1 }, read)).not.toContain(inner);
  });

  it('explains a pixel it hides, and is part of the hash', async () => {
    const { doc, frame } = framed();
    const facts = { nodes: doc.nodes, linearBlending: false, halfRounding: 'nearest-even', revision: 0, documentHash: '', transient: null };
    expect((await inspectPixel(facts as never, { x: 60, y: 30 }, read)).finalRgba).toEqual(red);
    expect((await inspectPixel(facts as never, { x: 200, y: 30 }, read)).finalRgba).toEqual(blue);
    const hash = () => documentHash({ nodes: doc.nodes, linearBlending: false, activeId: frame, maskTarget: false });
    const before = hash();
    doc.changeLayer({ type: 'update', id: frame, patch: { frame: { ...rect, clips: false } } });
    expect(hash()).not.toBe(before);
  });
});

describe('the background of a frame', () => {
  const background: [number, number, number] = [255, 255, 255];
  const white = [255, 255, 255, 255];
  /** The frame with a background and, in place of its paint, a green layer that is empty beside 50. */
  const papered = () => {
    const { doc, frame, inner, loose } = framed();
    doc.changeLayer({ type: 'update', id: frame, patch: { frame: { ...rect, clips: true, background } } });
    const pixels = new Uint8Array(TILE_BYTES);
    for (let index = 0; index < TILE_BYTES; index += 4) {
      if ((index / 4) % 256 >= 50) pixels.set([0, 255, 0, 255], index);
    }

    doc.commit([
      { layerId: inner, key: '0,0', before: (doc.node(inner) as Layer).tiles.get('0,0'), after: pixels },
      { layerId: inner, key: '-1,0', before: (doc.node(inner) as Layer).tiles.get('-1,0'), after: undefined }
    ]);
    return { doc, frame, inner, loose };
  };
  const across = (doc: Doc) => Promise.all([[9, 30], [10, 20], [49, 69], [50, 30], [110, 30], [30, 70]].map(([x, y]) => shown(doc, x!, y!)));
  const green = [0, 255, 0, 255];

  it('shows under its layers to the pixel, over what is below the frame, and is no layer', async () => {
    const { doc, frame, inner } = papered();
    expect(await across(doc)).toEqual([blue, white, white, green, blue, blue]);
    expect(doc.nodes.some((node) => node.name === 'Frame 1' && node.kind !== 'group')).toBe(false);
    expect(paintedLayers(doc.layers).map(({ id }) => id)).toEqual(doc.state().layers.map(({ id }) => id));
    expect(await layersAt(doc.nodes, { left: 20, top: 30, width: 1, height: 1 }, read)).not.toContain(frame);
    const facts = { nodes: doc.nodes, linearBlending: false, halfRounding: 'nearest-even', revision: 0, documentHash: '', transient: null };
    expect((await inspectPixel(facts as never, { x: 20, y: 30 }, read)).finalRgba).toEqual(white);

    // Nor does it go with the last layer, or stay for a hidden frame.
    doc.changeLayer({ type: 'delete', ids: [inner] });
    expect(await across(doc)).toEqual([blue, white, white, white, blue, blue]);
    expect(paintedArea(doc.nodes.filter(({ id }) => id === frame))).toEqual(rect);
    doc.changeLayer({ type: 'update', id: frame, patch: { visible: false } });
    expect(await across(doc)).toEqual([blue, blue, blue, blue, blue, blue]);
    expect(paintedArea(doc.nodes.filter(({ id }) => id === frame))).toBeUndefined();
  });

  it('is not changed by what the frame does to its layers', async () => {
    const { doc, frame } = papered();
    for (const patch of [{ opacity: 0 }, { opacity: 1, blend: 'multiply' }, { blend: 'pass-through' }] as const) {
      doc.changeLayer({ type: 'update', id: frame, patch });
      expect((await across(doc)).slice(0, 3)).toEqual([blue, white, white]);
    }

    doc.changeLayer({ type: 'add-mask', id: frame });
    doc.commit([{ layerId: doc.node(frame)!.mask!.id, key: '0,0', before: undefined, after: packMaskTile(new Uint8Array(MASK_TILE_PIXELS)) }]);
    expect(await across(doc)).toEqual([blue, white, white, white, blue, blue]);
  });

  it('is part of the shape of a folder around the frame, which effects follow', async () => {
    const { doc, frame, inner } = papered();
    doc.changeLayer({ type: 'delete', ids: [inner] });
    doc.changeLayer({ type: 'group', ids: [frame] });
    const folder = doc.node(frame)!.parentId!;
    // Hard, 20 pixels to the right of what casts it.
    const shadow: LayerEffect = {
      kind: 'dropShadow', blend: 'normal', opacity: 1, color: [0, 255, 0], angle: 180, globalLight: false, distance: 20, spread: 0, size: 0,
      noise: 0, smoothContour: false, knockedOut: true
    };
    doc.changeLayer({ type: 'update', id: folder, patch: { effects: [shadow] } });
    doc.setEffectCoverage((await createEffectCoverage(read).update(doc.nodes, false)).coverage);
    expect(await Promise.all([[9, 30], [109, 30], [110, 30], [129, 69], [130, 30]].map(([x, y]) => shown(doc, x!, y!)))).toEqual([blue, white, green, green, blue]);
  });

  it('is kept in every file, which builds before it refuse, and moves with the frame', async () => {
    const { doc, frame } = papered();
    const saved = snapshotDocument(doc.nodes, doc.activeId, defaultCamera(), {}, false);
    expect(saved).toMatchObject({ version: 26, needs: ['a frame with a background'] });
    for (const kept of [restoreDocument(saved), await readPaintFile(await writePaintFile(saved, read), async (tile) => tile)]) {
      expect((kept.nodes.find(({ id }) => id === frame) as LayerGroup).frame).toEqual({ ...rect, clips: true, background });
    }

    doc.moveFrame([{ id: frame, dx: 5, dy: 0 }], new Map());
    expect((await across(doc)).slice(0, 2)).toEqual([blue, blue]);
    expect(await shown(doc, 15, 30)).toEqual(white);
    doc.undo();
    expect(await shown(doc, 10, 30)).toEqual(white);
    expect(() => doc.changeLayer({ type: 'update', id: frame, patch: { frame: { ...rect, clips: false, background, width: 1e6, height: 1e6 } } })).toThrow('too large');
  });
});

describe('the tree around frames', () => {
  it('puts new layers into the active frame, and the wrapped ones in their order', () => {
    const { doc, frame, loose, inner } = framed();
    doc.changeLayer({ type: 'add' });
    const added = doc.activeId;
    expect(doc.node(added)!.parentId).toBe(frame);
    doc.changeLayer({ type: 'select', id: frame });
    doc.commit([{ layerId: 'new', key: '0,0', before: undefined, after: new Uint8Array(TILE_BYTES).fill(9) }], {
      id: 'new', name: 'Placed', visible: true, opacity: 1, blend: 'normal'
    });
    expect(frameContents(doc.nodes, frame).map(({ id, parentId }) => [id, parentId])).toEqual([
      [inner, undefined], [added, undefined], ['new', undefined]
    ]);
    doc.changeLayer({ type: 'select', id: loose });
    doc.changeLayer({ type: 'add' });
    expect(doc.node(doc.activeId)!.parentId).toBeUndefined();

    doc.changeLayer({ type: 'add-frame', name: 'Both', frame: { ...rect, clips: false }, ids: [doc.activeId, loose] });
    const both = enclosingFrame(doc.nodes, loose)!;
    expect(both.name).toBe('Both');
    expect(frameContents(doc.nodes, both.id)[0]!.id).toBe(loose);
  });

  it('takes a layer out of the frame it was in when that is wrapped', () => {
    const { doc, frame, inner } = framed();
    doc.changeLayer({ type: 'add-frame', frame: { ...rect, clips: true }, ids: [inner] });
    expect(doc.node(inner)!.parentId).not.toBe(frame);
    expect(doc.nodes.filter(({ parentId }) => parentId === undefined)).toHaveLength(3);
  });

  it('refuses a frame inside a frame, on a layer or too large to clip, changing nothing', () => {
    const { doc, frame, inner } = framed();
    doc.changeLayer({ type: 'add-frame', frame: { ...rect, clips: true } });
    const second = doc.node(doc.activeId)!.parentId!;
    const before = [doc.nodes, doc.activeId];
    expect(() => doc.changeLayer({ type: 'relocate', id: second, parentId: frame, side: 'above' })).toThrow('inside another frame');
    expect(() => doc.changeLayer({ type: 'group', ids: [inner] })).not.toThrow();
    doc.undo();
    const huge = { ...rect, width: 1e6, height: 1e6 };
    expect(() => doc.changeLayer({ type: 'add-frame', frame: { ...huge, clips: true } })).toThrow('too large');
    expect(() => doc.changeLayer({ type: 'update', id: inner, patch: { frame: { ...rect, clips: true } } })).toThrow('Only a folder');
    expect(doc.nodes.map(({ id }) => id)).toEqual((before[0] as DocumentNode[]).map(({ id }) => id));
    doc.changeLayer({ type: 'add-frame', frame: { ...huge, clips: false } });
    expect(frameClip(frameOf(doc, doc.node(doc.activeId)!.parentId!))).toBeUndefined();
  });

  it('counts frames apart from folders, in number and in depth', () => {
    const { doc, frame } = framed();
    let parentId = frame;
    for (let depth = 0; depth < MAX_FOLDER_DEPTH; depth++) {
      doc.changeLayer({ type: 'add-group', place: { parentId, side: 'above' } });
      parentId = doc.activeId;
    }
    doc.changeLayer({ type: 'add', place: { parentId, side: 'above' } });
    expect(() => doc.changeLayer({ type: 'group', ids: [doc.activeId] })).toThrow('nested at most');
    for (let count = 1; count < MAX_FRAMES; count++) doc.changeLayer({ type: 'add-frame', frame: { ...rect, clips: false } });
    expect(() => doc.changeLayer({ type: 'add-frame', frame: { ...rect, clips: false } })).toThrow(`at most ${MAX_FRAMES} frames`);
  });

  it('gives its layers back when it is taken apart', async () => {
    const { doc, frame, inner } = framed();
    doc.changeLayer({ type: 'ungroup', id: frame });
    expect(doc.node(inner)!.parentId).toBeUndefined();
    expect(await shown(doc, 200, 200)).toEqual(red);
  });
});

describe('moving a frame', () => {
  /** A plane of `width` × `height` pixels of `bytes` bytes from the origin whose values tell the pixels apart. */
  const value = (x: number, y: number) => ((x * 7 + y * 13) % 254) + 1;

  it.each([[0, 0], [256, -512], [1, 0], [0, -1], [-300, 77], [255, 257]])('shifts pixels and coverage by %i, %i', async (dx, dy) => {
    const rgba = new Uint8Array(TILE_BYTES);
    const coverage = new Uint8Array(MASK_TILE_PIXELS);
    for (let y = 0; y < 256; y++) {
      for (let x = 0; x < 256; x++) {
        rgba.fill(value(x, y), (y * 256 + x) * 4, (y * 256 + x) * 4 + 4);
        coverage[y * 256 + x] = value(x, y);
      }
    }

    const stage = async (pixels: Uint8Array) => pixels;
    // Two tiles side by side, so that a new tile is made of both.
    const pixels = await shiftTiles(new Map([['0,0', rgba], ['1,0', rgba]]), { dx, dy }, read, stage);
    const mask = await shiftTiles(new Map([['0,0', packMaskTile(coverage)]]), { dx, dy, outside: 9 }, read, stage);
    const at = (tiles: Map<string, TileData>, x: number, y: number) => {
      const tile = tiles.get(`${Math.floor(x / 256)},${Math.floor(y / 256)}`) as Uint8Array | undefined;
      const index = (y & 255) * 256 + (x & 255);
      return tile && { tile, index };
    };
    for (const [x, y] of [[0, 0], [255, 0], [0, 255], [255, 255], [100, 30]] as const) {
      const moved = at(pixels, x + dx, y + dy)!;
      expect(pixelAt(moved.tile, moved.index)[0]).toBe(value(x, y));
      const next = at(pixels, x + 256 + dx, y + dy)!;
      expect(pixelAt(next.tile, next.index)[3]).toBe(value(x, y));
      const covered = at(mask, x + dx, y + dy)!;
      expect(covered.tile[8 + covered.index]).toBe(value(x, y));
    }

    const above = at(pixels, dx, dy - 1);
    expect(above ? pixelAt(above.tile, above.index)[3] : 0).toBe(0);
    const beside = at(mask, dx - 1, dy);
    expect(beside ? beside.tile[8 + beside.index] : 9).toBe(9);
  });

  it('takes the layers and masks in it along as one undo step, and leaves the rest', async () => {
    const { doc, frame, inner } = framed();
    doc.changeLayer({ type: 'add-mask', id: inner });
    const moved = new Map<string, Map<string, TileData>>();
    for (const [id, tiles] of planes([doc.node(inner)!, doc.node(frame)!])) {
      moved.set(id, await shiftTiles(tiles, { dx: 30, dy: 200 }, read, async (pixels) => pixels));
    }
    doc.moveFrame([{ id: frame, dx: 30, dy: 200 }], moved);
    expect(frameOf(doc, frame)).toEqual({ ...rect, left: 40, top: 220, clips: true });
    expect(await Promise.all([[40, 220], [139, 269], [39, 220], [10, 20]].map(([x, y]) => shown(doc, x!, y!)))).toEqual([red, red, blue, blue]);
    doc.undo();
    expect(frameOf(doc, frame)).toEqual({ ...rect, clips: true });
    expect(await shown(doc, 10, 20)).toEqual(red);
    expect([...(doc.node(inner) as Layer).tiles.keys()].sort()).toEqual(['-1,0', '0,0']);
  });
});

describe('several frames at once', () => {
  it('move with what is in them, hide or show what is outside, and come apart, each as one undo step', async () => {
    const { doc, frame, inner } = framed();
    const other = { left: 300, top: 0, width: 50, height: 40, clips: false };
    doc.changeLayer({ type: 'add-frame', frame: other, name: 'Other' });
    const second = doc.nodes.find(({ name }) => name === 'Other')!.id;
    const within = doc.activeId;
    fill(doc, within, blue);
    const frames = () => [frame, second].map((id) => frameOf(doc, id));
    const before = frames();
    const moved = new Map<string, Map<string, TileData>>();
    for (const [id, tiles] of planes([doc.node(inner)!, doc.node(within)!])) {
      moved.set(id, await shiftTiles(tiles, { dx: 256, dy: 0 }, read, async (pixels) => pixels));
    }

    const tilesOf = (id: string) => [...(doc.node(id) as Layer).tiles.keys()].sort();
    const [inside, beside] = [tilesOf(inner), tilesOf(within)];
    doc.moveFrame([{ id: frame, dx: 256, dy: 0 }, { id: second, dx: 256, dy: 0 }], moved);
    expect(frames()).toEqual(before.map((rect) => ({ ...rect!, left: rect!.left + 256 })));
    const right = (keys: string[]) => keys.map((key) => key.replace(/^-?\d+/, (column) => `${Number(column) + 1}`)).sort();
    expect([tilesOf(inner), tilesOf(within)]).toEqual([right(inside), right(beside)]);
    doc.undo();
    expect([frames(), tilesOf(inner), tilesOf(within)]).toEqual([before, inside, beside]);

    doc.changeLayer({ type: 'clip-frames', ids: [frame, second], clips: true });
    expect(frames().map((rect) => rect!.clips)).toEqual([true, true]);
    doc.undo();
    expect(frames()).toEqual(before);

    doc.changeLayer({ type: 'ungroup', ids: [frame, second] });
    expect(doc.nodes.some((node) => node.kind === 'group')).toBe(false);
    expect([inner, within].map((id) => doc.node(id)?.parentId)).toEqual([undefined, undefined]);
    doc.undo();
    expect(frames()).toEqual(before);
    expect(() => doc.moveFrame([{ id: frame, dx: 1, dy: 0 }, { id: inner, dx: 1, dy: 0 }], new Map())).toThrow('Only a frame');
    expect(frames()).toEqual(before);
  });
});

describe('frames that go to places of their own', () => {
  it('move each its own way as one undo step', async () => {
    const { doc, frame, inner } = framed();
    doc.changeLayer({ type: 'add-frame', frame: { left: 300, top: 0, width: 50, height: 40, clips: false }, name: 'Other' });
    const second = doc.nodes.find(({ name }) => name === 'Other')!.id;
    fill(doc, doc.activeId, blue);
    const within = doc.activeId;
    const before = [frame, second].map((id) => frameOf(doc, id)!);
    const moved = new Map<string, Map<string, TileData>>();
    for (const [id, dx] of [[inner, 256], [within, -512]] as const) {
      moved.set(id, await shiftTiles((doc.node(id) as Layer).tiles, { dx, dy: 0 }, read, async (pixels) => pixels));
    }

    doc.moveFrame([{ id: frame, dx: 256, dy: 0 }, { id: second, dx: -512, dy: 0 }], moved);
    expect([frame, second].map((id) => frameOf(doc, id)!.left)).toEqual([before[0]!.left + 256, before[1]!.left - 512]);
    expect(await shown(doc, before[0]!.left + 256, before[0]!.top)).toEqual(red);
    doc.undo();
    expect([frame, second].map((id) => frameOf(doc, id))).toEqual(before);
  });
});

describe('frames in files', () => {
  it('survive every format, which older builds refuse', async () => {
    const { doc, frame } = framed();
    const saved = snapshotDocument(doc.nodes, doc.activeId, defaultCamera());
    expect(saved.version).toBe(8);
    const file = await writePaintFile(saved, read);
    expect(await file.slice(0, 6).text()).toBe('PAINT9');
    for (const reopened of [restoreDocument(saved), decodeDocument(encodeDocument(saved)), await readPaintFile(file)]) {
      expect((reopened.nodes.find(({ id }) => id === frame) as LayerGroup).frame).toEqual({ ...rect, clips: true });
    }

    doc.changeLayer({ type: 'delete', ids: [frame] });
    expect(snapshotDocument(doc.nodes, doc.activeId, defaultCamera()).version).toBe(4);
  });

  it('open from the data of the former feature as frames that hide nothing', async () => {
    const doc = createDocument();
    fill(doc, doc.activeId, blue);
    const frames = [
      { id: 'a', name: 'Cover', ...rect },
      { id: 'b', name: 'Shot', left: 0.4, top: 0, width: 10.2, height: 5, picture: true }
    ];
    const saved = snapshotDocument(doc.nodes, doc.activeId, defaultCamera(), { frames: { frames, active: 'a' }, other: 1 });
    const opened = restoreDocument(saved);
    expect(opened.features).toEqual({ other: 1 });
    expect(opened.nodes.slice(1)).toMatchObject([
      { id: 'a', name: 'Cover', kind: 'group', frame: { ...rect, clips: false } },
      { id: 'b', name: 'Shot', frame: { left: 0, top: 0, width: 11, height: 5, clips: false, picture: true } }
    ]);
    expect(await shown({ nodes: opened.nodes, effectCoverage: new Map() }, 200, 200)).toEqual(blue);
  });

  it('are the canvas of a Photoshop document, with what lies outside of it, and a mask inside a larger one', async () => {
    const { doc, frame } = framed();
    const canvas = { ...rect };
    const file = await writePsdFile(frameContents(doc.nodes, frame), read, canvas, false, undefined, { keepsOutside: true });
    const opened = await readPsdFile(new File([file], 'Cover.psd'), { width: 100, height: 100 });
    expect(opened.nodes.at(-1)).toMatchObject({ name: 'Cover', frame: { left: 0, top: 0, width: 100, height: 50, clips: true } });
    expect(opened.layers.map(({ name }) => name)).toEqual(['Layer 2']);
    // The painted area reached from -256 to 255, and the canvas starts at 10.
    expect(await shown({ nodes: frameContents(opened.nodes, opened.nodes.at(-1)!.id), effectCoverage: new Map() }, -200, 10)).toEqual(red);
    expect(await merged(file)).toEqual({ size: [100, 50], corner: red });

    const all = await writePsdFile(doc.nodes, read, { left: 0, top: 0, width: 256, height: 256 }, false);
    const whole = await readPsdFile(all, { width: 100, height: 100 });
    const folder = whole.nodes.find(({ name }) => name === 'Frame 1')!;
    expect(folder.mask).toMatchObject({ outside: 0, enabled: true });
    const contents = { nodes: whole.nodes, effectCoverage: new Map() };
    expect(await Promise.all([[10, 20], [109, 69], [110, 69], [9, 20]].map(([x, y]) => shown(contents, x!, y!)))).toEqual([red, red, blue, blue]);
  });

  it('writes a mask of the frame within its rectangle', async () => {
    const { doc, frame } = framed();
    const mask = { ...newMask('m'), outside: 0 };
    const coverage = new Uint8Array(MASK_TILE_PIXELS);
    for (let y = 0; y < 256; y++) coverage.fill(255, y * 256 + 50, y * 256 + 256);
    mask.tiles.set('0,0', packMaskTile(coverage));
    const nodes = doc.nodes.map((node) => (node.id === frame ? { ...node, mask } : node)) as DocumentNode[];
    const file = await writePsdFile(nodes, read, { left: 0, top: 0, width: 256, height: 256 }, false);
    const opened = await readPsdFile(file, { width: 100, height: 100 });
    const contents = { nodes: opened.nodes, effectCoverage: new Map() };
    expect(await Promise.all([49, 50, 109, 110].map((x) => shown(contents, x, 30)))).toEqual([blue, red, red, blue]);
  });
});

/** The flattened picture of a Photoshop file: its size and its first pixel. */
async function merged(file: Blob) {
  const opened = await openPsd(await file.arrayBuffer());
  if (!opened.ok) throw new Error(opened.error.message);
  const picture = opened.value.merged();
  if (!picture.ok) throw new Error(picture.error.message);
  const { width, height } = opened.value.info;
  const corner = [...picture.value.pixels.slice(0, 4)];
  opened.value.close();
  return { size: [width, height], corner };
}
