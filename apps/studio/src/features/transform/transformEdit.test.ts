import type { DocumentEditContext } from '@taperpaint/core/composition/documentEdit';
import type { DocumentNode, Layer } from '@taperpaint/core/document';
import { coverageReader, coverageTile, maskCoverageAt, newMask, type LayerMask } from '@taperpaint/core/layerMask';
import {
  coverageAt,
  emptySelection,
  featherSelection,
  invertSelection,
  polygonSelection,
  selectionBounds,
  type SelectionMask
} from '@taperpaint/core/selectionMask';
import { TILE_BYTES, packTile, unpackTile, type TileData } from '@taperpaint/core/tilePixels';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { expect, it, vi } from 'vitest';
import { applyAffine, boxAffine, identity, invertAffine, multiplyAffine, type Affine } from '@taperpaint/core/resample/affine';
import { fromAffine, rectToQuad } from '@taperpaint/core/resample/projective';
import { transformEdit, type TransformCommand } from './transformEdit';
import { warpFromMatrix, warpNumbers } from '@taperpaint/core/resample/warp';

it('lifts the pixels as floating pixels and moves them without changing the document', async () => {
  const { run, floating } = setup(square(10, 20, 4, 6, [0, 0, 255, 255]));
  const begun = await run({ phase: 'begin' });
  expect(begun).toEqual({ changes: [], reply: { bounds: { left: 10, top: 20, right: 14, bottom: 26 } } });
  expect(floating.show).toHaveBeenCalledWith(
    expect.objectContaining({
      layerId: 'layer',
      bounds: { left: 10, top: 20, right: 14, bottom: 26 },
      matrix: fromAffine(identity),
      interpolation: 'smooth'
    })
  );
  expect(floating.show.mock.calls[0]![0].tiles?.get('0,0')).toHaveLength(TILE_BYTES);

  const moved = await run({ phase: 'update', interpolation: 'pixels', matrix: [1, 0, 100, 0, 1, 0, 0, 0, 1] });
  expect(moved).toEqual({ changes: [] });
  expect(floating.move).toHaveBeenLastCalledWith([1, 0, 100, 0, 1, 0, 0, 0, 1], 'pixels', undefined);
  await expect(run({ phase: 'update', interpolation: 'smooth', matrix: [0, 0, 0, 0, 1, 0, 0, 0, 1] })).rejects.toThrow(
    'too thin'
  );

  expect(await run({ phase: 'cancel' })).toEqual({ changes: [] });
  expect(floating.clear).toHaveBeenCalledOnce();
  await expect(run({ phase: 'update', interpolation: 'smooth', matrix: [...fromAffine(identity)] })).rejects.toThrow(
    'Start a transform first'
  );
});

it('lifts and moves only occupied tiles across a million-pixel gap, even across the origin', async () => {
  const far = 1_048_576;
  const tiles = new Map([...square(0, 0, 4, 3), ...square(far, far, 2, 2)]);
  tiles.set('10,10', new Uint8Array(TILE_BYTES));
  const { run, floating } = setup(tiles);
  expect(await run({ phase: 'begin' })).toMatchObject({
    reply: { bounds: { left: 0, top: 0, right: far + 2, bottom: far + 2 } }
  });
  expect(floating.show.mock.calls[0]![0].tiles?.size).toBe(2);
  await run({ phase: 'update', interpolation: 'smooth', matrix: [1, 0, -256, 0, 1, 256, 0, 0, 1] });
  const moved = await run({ phase: 'end' });
  expect(moved.changes).toHaveLength(4);
  expect(moved.changes.find(({ key }) => key === '-1,1')!.after).toBe(tiles.get('0,0'));
  expect(pixel(moved, far - 256, far + 256)[3]).toBe(255);
  expect(alphaCount(moved)).toBe(16);
});

it('copies packed tile rows across both axes, preserving bytes at the origin and in overlapping tiles', async () => {
  const color = [0, 50, 100, 128];
  const tiles = square(0, 0, 520, 9, color);
  for (const [key, tile] of tiles) {
    tiles.set(key, packTile(tile));
  }
  const { run, floating } = setup(tiles);
  await run({ phase: 'begin' });
  expect(floating.show.mock.calls[0]![0].tiles?.get('0,0')).toBe(tiles.get('0,0'));
  await run({ phase: 'update', interpolation: 'smooth', matrix: [1, 0, -3, 0, 1, -4, 0, 0, 1] });
  const moved = await run({ phase: 'end' });
  expect(alphaCount(moved)).toBe(520 * 9);
  expect(pixel(moved, -3, -4)).toEqual(color);
  expect(pixel(moved, 255, 0)).toEqual(color);
  expect(pixel(moved, 516, 4)).toEqual(color);
  expect(pixel(moved, 517, 4)[3]).toBe(0);
});

it('resamples sparse pixels and the wider selection across tile seams', async () => {
  const far = 1_048_576;
  const tiles = new Map([...square(250, 4, 12, 8), ...square(far, far, 2, 2)]);
  const coverage = new Uint8Array(256 * 256).fill(255);
  const mask = { outside: 0 as const, tiles: new Map([...tiles.keys(), '5000,5000'].map((key) => [key, coverage])) };
  const { run } = setup(tiles, mask);
  await run({ phase: 'begin' });
  await run({ phase: 'update', interpolation: 'smooth', matrix: [1, 0, 0.5, 0, 1, 1, 0, 0, 1] });
  const moved = await run({ phase: 'end' });
  expect(pixel(moved, 256, 8)[3]).toBe(255);
  expect(pixel(moved, far + 1, far + 1)[3]).toBe(255);
  expect(coverageAt(moved.selection!, 5000 * 256 + 10, 5000 * 256 + 10)).toBe(255);
  expect(moved.selection!.tiles.size).toBeLessThan(18);
});

it('keeps the unbounded part of an inverted selection implicit on a large transform', async () => {
  const hole = polygonSelection([
    { x: 1, y: 1 },
    { x: 3, y: 1 },
    { x: 3, y: 3 },
    { x: 1, y: 3 }
  ]);
  const { run } = setup(new Map([...square(0, 0, 5, 5), ...square(10000, 20000, 5, 5)]), invertSelection(hole));
  await run({ phase: 'begin' });
  await run({ phase: 'update', interpolation: 'pixels', matrix: [2, 0, 10, 0, 2, 10, 0, 0, 1] });
  const moved = await run({ phase: 'end' });
  expect(pixel(moved, 1, 1)[3]).toBe(255);
  expect(pixel(moved, 12, 12)[3]).toBe(0);
  expect(coverageAt(moved.selection!, 12, 12)).toBe(0);
  expect(coverageAt(moved.selection!, 20000, 20000)).toBe(255);
  expect(moved.selection!.tiles.size).toBe(1);
});

it('offers large smooth warps to the GPU and draws the same mesh on CPU if it declines', async () => {
  const { run, floating } = setup(square(0, 0, 4096, 2));
  const resampleTiles = vi.fn<NonNullable<DocumentEditContext['floating']['resampleTiles']>>().mockResolvedValue(false);
  Object.assign(floating, { resampleTiles });

  const bounds = { left: 0, top: 0, right: 4096, bottom: 2 };
  const warp = warpFromMatrix(bounds, fromAffine([1, 0, 0, 1, 0, 8]));
  await run({ phase: 'begin' });
  await run({ phase: 'update', matrix: [...fromAffine(identity)], interpolation: 'smooth', warp });
  const moved = await run({ phase: 'end' });

  expect(resampleTiles).toHaveBeenCalledOnce();
  expect(resampleTiles.mock.calls[0]![1]).toEqual({ bounds, triangles: expect.any(Float64Array) });
  expect(pixel(moved, 2048, 0)[3]).toBe(0);
  expect(pixel(moved, 2048, 8)[3]).toBe(255);
});

it.each(['Warp', 'scale'])(
  'reuses the pending %s calculation only after confirmation and never edits the source',
  async (mode) => {
    const { run, floating, tiles } = setup(square(0, 0, 4096, 2));
    const matrix = fromAffine(mode === 'Warp' ? identity : [1.25, 0, 0, 1.25, 0, 0]);
    const warp = mode === 'Warp' ? warpFromMatrix({ left: 0, top: 0, right: 4096, bottom: 2 }, matrix) : undefined;
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const resampleTiles = vi.fn<NonNullable<DocumentEditContext['floating']['resampleTiles']>>(
      async (_, __, targets, write) => {
        started.resolve();
        await finish.promise;
        const result = new Uint8Array(TILE_BYTES).fill(96);
        for (const key of targets.keys()) {
          write(key, result);
        }
        return true;
      }
    );
    Object.assign(floating, { resampleTiles });
    floating.move.mockReturnValue(() => true);
    await run({ phase: 'begin' });
    const preview = await run({ phase: 'update', matrix: [...matrix], warp, interpolation: 'smooth' });
    await started.promise;
    expect(preview.changes).toHaveLength(0);
    expect(tiles.get('0,0')![3]).toBe(255);
    const committed = run({ phase: 'end' });
    finish.resolve();
    expect(pixel(await committed, 0, 0)).toEqual([96, 96, 96, 96]);
    expect(resampleTiles).toHaveBeenCalledOnce();
  }
);

it.each([7, 256])('prepares a %i pixel move without filtering and commits it once', async (dx) => {
  const { run, floating, tiles } = setup(square(0, 0, 4096, 2));
  const prepared = Promise.withResolvers<void>();
  const resampleTiles = vi.fn();
  const prepareOverview = vi.fn<NonNullable<DocumentEditContext['floating']['prepareOverview']>>(async () => {
    prepared.resolve();
    return undefined;
  });
  Object.assign(floating, { resampleTiles, prepareOverview });
  floating.move.mockReturnValue(() => true);
  await run({ phase: 'begin' });
  await run({ phase: 'update', matrix: [1, 0, dx, 0, 1, 0, 0, 0, 1], interpolation: 'smooth' });
  await prepared.promise;
  const result = await run({ phase: 'end' });
  expect(prepareOverview).toHaveBeenCalledOnce();
  expect(resampleTiles).not.toHaveBeenCalled();
  expect(pixel(result, dx, 0)[3]).toBe(255);
  expect(pixel(result, dx - 1, 0)[3]).toBe(0);
  if (dx === 256) {
    expect(prepareOverview.mock.calls[0]![3]!('1,0')).toBe(tiles.get('0,0'));
    expect(result.changes.find(({ key }) => key === '1,0')!.after).toBe(tiles.get('0,0'));
  }
});

it('drops a prepared transform when reset, even if its last readback arrives later', async () => {
  const { run, floating } = setup(square(0, 0, 4096, 2));
  floating.move.mockReturnValue(() => true);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const resampleTiles = vi.fn<NonNullable<DocumentEditContext['floating']['resampleTiles']>>(
    async (_, __, ___, write) => {
      started.resolve();
      await release.promise;
      write('0,0', new Uint8Array(TILE_BYTES).fill(128));
      return true;
    }
  );
  Object.assign(floating, { resampleTiles });
  await run({ phase: 'begin' });
  await run({ phase: 'update', interpolation: 'smooth', matrix: [-1, 0, 4096, 0, 1, 0, 0, 0, 1] });
  await started.promise;
  await run({ phase: 'update', interpolation: 'smooth', matrix: [...fromAffine(identity)] });
  release.resolve();
  expect(await run({ phase: 'end' })).toMatchObject({ changes: [], noopReason: expect.any(String) });
  expect(resampleTiles).toHaveBeenCalledOnce();
});

it.each(['move', 'cancel', 'renderer loss'])('discards a pending Warp on %s', async (action) => {
  const { run, floating } = setup(square(0, 0, 4096, 2));
  const matrix = fromAffine(identity);
  const warp = warpFromMatrix({ left: 0, top: 0, right: 4096, bottom: 2 }, matrix);
  let current = true;
  floating.move.mockReturnValue(() => current);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const resampleTiles = vi.fn<NonNullable<DocumentEditContext['floating']['resampleTiles']>>().mockResolvedValue(false);
  resampleTiles.mockImplementationOnce(async (_, __, ___, write) => {
    started.resolve();
    await release.promise;
    write('0,0', new Uint8Array(TILE_BYTES).fill(96));
    return true;
  });
  Object.assign(floating, { resampleTiles });
  await run({ phase: 'begin' });
  await run({ phase: 'update', matrix: [...matrix], warp, interpolation: 'smooth' });
  await started.promise;
  if (action === 'move') {
    await run({ phase: 'update', matrix: [1, 0, 0, 0, 1, 10, 0, 0, 1], interpolation: 'smooth' });
  }
  if (action === 'renderer loss') {
    current = false;
  }
  const done = run({ phase: action === 'cancel' ? 'cancel' : 'end' });
  release.resolve();
  const result = await done;
  if (action === 'cancel') {
    expect(result.changes).toHaveLength(0);
  } else {
    expect(pixel(result, 0, action === 'move' ? 10 : 0)[3]).toBe(255);
  }
  expect(resampleTiles).toHaveBeenCalledTimes(action === 'renderer loss' ? 2 : 1);
});

it('skips empty space even when a single warp mesh cell spans many tiles', async () => {
  const far = 1_048_576;
  const { run } = setup(new Map([...square(0, 0, 4, 4), ...square(far, far, 4, 4)]));
  await run({ phase: 'begin' });
  const warp = warpFromMatrix({ left: 0, top: 0, right: far + 4, bottom: far + 4 }, fromAffine([1, 0, 0, 1, 5, 4]));
  await run({ phase: 'update', interpolation: 'pixels', matrix: [...fromAffine(identity)], warp });
  const moved = await run({ phase: 'end' });
  expect(alphaCount(moved)).toBe(32);
  expect(pixel(moved, far + 5, far + 4)[3]).toBe(255);
});

it('rejects runaway enlargement before allocating output tiles', async () => {
  const { run } = setup(square(0, 0, 4, 4));
  await run({ phase: 'begin' });
  await run({ phase: 'update', interpolation: 'smooth', matrix: [1e10, 0, 0, 0, 1e10, 0, 0, 0, 1] });
  await expect(run({ phase: 'end' })).rejects.toThrow('too many tiles');
});

it('draws the latest transform into the layer when it ends', async () => {
  const blue = square(10, 20, 4, 6, [0, 0, 255, 255]);
  const { run, floating } = setup(blue);
  const finish = async (matrix?: Affine, interpolation: 'smooth' | 'pixels' = 'smooth') => {
    await run({ phase: 'begin' });
    if (matrix) {
      await run({ phase: 'update', interpolation, matrix: [...fromAffine(matrix)] });
    }

    return run({ phase: 'end' });
  };

  // Ending without a change, or back where it began, leaves the layer and its history alone.
  expect(await finish()).toEqual({ changes: [], noopReason: 'The transform did not move any pixels.' });
  expect(await finish(identity)).toEqual({ changes: [], noopReason: 'The transform did not move any pixels.' });
  expect(floating.clear).toHaveBeenCalledTimes(2);

  const moved = await finish([1, 0, 0, 1, 100, 0]);
  expect(pixel(moved, 10, 20)).toEqual([0, 0, 0, 0]);
  expect(pixel(moved, 110, 20)).toEqual([0, 0, 255, 255]);
  expect(alphaCount(moved)).toBe(24);
  // `before` is the layer as the transform began.
  expect(moved.changes.every((change) => change.before === blue.get(change.key))).toBe(true);

  expect(alphaCount(await finish([2, 0, 0, 2, -10, -20]))).toBe(8 * 12);

  // Pixel art keeps hard edges: scaled by 1.5 with the nearest pixel, every pixel is either the color or empty.
  expect([...alphas(await finish([1.5, 0, 0, 1.5, -5, -10], 'pixels'))].sort()).toEqual([0, 255]);
  expect(alphas(await finish([1.5, 0, 0, 1.5, -5, -10], 'smooth')).size).toBeGreaterThan(2);
});

it('enlarges bicubically without halos around the pixels', async () => {
  const { run } = setup(square(10, 10, 4, 4, [255, 0, 0, 255]));
  await run({ phase: 'begin' });
  await run({ phase: 'update', interpolation: 'smooth', matrix: [3, 0, -20, 0, 3, -20, 0, 0, 1] });
  const ended = await run({ phase: 'end' });
  const tile = unpackTile(ended.changes.find((change) => change.key === '0,0')!.after!);
  for (let index = 0; index < tile.length; index += 4) {
    expect(tile[index]!).toBeLessThanOrEqual(tile[index + 3]!);
  }

  // The enlarged square spans 10–22 px; its middle is solid and nothing spills past a pixel beyond it.
  expect(pixel(ended, 16, 16)).toEqual([255, 0, 0, 255]);
  expect(pixel(ended, 24, 16)).toEqual([0, 0, 0, 0]);
});

it('draws a perspective distortion into the quad its corners make', async () => {
  const { run } = setup(square(0, 0, 100, 100, [255, 0, 0, 255]));
  await run({ phase: 'begin' });
  // The top edge narrows to 40 px, centered, like a floor seen from above.
  const quad = [
    { x: 30, y: 0 },
    { x: 70, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 }
  ] as const;
  await run({
    phase: 'update',
    interpolation: 'smooth',
    matrix: [...rectToQuad({ left: 0, top: 0, right: 100, bottom: 100 }, quad)]
  });
  const ended = await run({ phase: 'end' });
  expect(pixel(ended, 50, 2)).toEqual([255, 0, 0, 255]);
  expect(pixel(ended, 10, 2)).toEqual([0, 0, 0, 0]);
  expect(pixel(ended, 2, 97)[3]).toBe(255);
  // A trapezoid of (40 + 100) / 2 × 100 px.
  expect(Math.abs(alphaCount(ended) - 7000)).toBeLessThan(150);
});

it('warps the pixels through the patch, covering each pixel once', async () => {
  const bounds = { left: 0, top: 0, right: 40, bottom: 30 };
  // Half-transparent pixels show a pixel drawn twice, as more opaque.
  const { run, floating } = setup(square(0, 0, 40, 30, [0, 64, 0, 128]));
  const warp = async (points: { x: number; y: number }[]) => {
    await run({ phase: 'begin' });
    await run({ phase: 'update', interpolation: 'pixels', matrix: [...fromAffine(identity)], warp: points });
    return run({ phase: 'end' });
  };

  // A warp that only moves the pixels draws each of them exactly once, with no seams between the mesh's triangles.
  const moved = warpFromMatrix(bounds, fromAffine([1, 0, 0, 1, 100.25, 50]));
  const shifted = await warp(moved);
  expect(floating.move).toHaveBeenLastCalledWith(fromAffine(identity), 'pixels', warpNumbers(moved));
  expect(alphaCount(shifted)).toBe(40 * 30);
  expect([...alphas(shifted)].sort()).toEqual([0, 128]);
  expect(pixel(shifted, 120, 65)).toEqual([0, 64, 0, 128]);

  // Pulling the two middle points of the top row up 30 px bows the top edge upward; the corners stay.
  const bowed = warpFromMatrix(bounds, fromAffine(identity)).map((point, index) =>
    index === 1 || index === 2 ? { x: point.x, y: point.y - 30 } : point
  );
  const bent = await warp(bowed);
  expect(pixel(bent, 20, -10)[3]).toBe(128);
  expect(pixel(bent, 1, -10)[3]).toBe(0);
  expect(pixel(bent, 20, 29)[3]).toBe(128);
  // A warp needs (3n + 1)² control points; a 2 × 2 grid of patches has 49.
  await expect(
    (async () =>
      run({ phase: 'update', interpolation: 'smooth', matrix: [...fromAffine(identity)], warp: bowed.slice(1) }))()
  ).rejects.toThrow('control points');
  const grid = warpFromMatrix(bounds, fromAffine(identity), 2);
  expect(grid).toHaveLength(49);
  await run({ phase: 'begin' });
  await expect(
    run({ phase: 'update', interpolation: 'pixels', matrix: [...fromAffine(identity)], warp: grid })
  ).resolves.toEqual({ changes: [] });
  await run({ phase: 'cancel' });
});

it('builds box transforms about a pivot and inverts them', () => {
  const matrix = boxAffine({
    pivot: { x: 10, y: 10 },
    scale: { x: -2, y: 1 },
    angle: Math.PI / 2,
    offset: { x: 5, y: 0 }
  });
  const pivot = applyAffine(matrix, { x: 10, y: 10 });
  expect(pivot.x).toBeCloseTo(15);
  expect(pivot.y).toBeCloseTo(10);
  const back = multiplyAffine(invertAffine(matrix)!, matrix);
  back.forEach((value, index) => expect(value).toBeCloseTo(identity[index]!));
  expect(invertAffine([0, 0, 0, 1, 0, 0])).toBeUndefined();
});

it('moves a linked mask with its layer, showing the pixels through it meanwhile', async () => {
  for (const { outside, inverted } of [
    { outside: 255, inverted: false }, { outside: 0, inverted: true }, { outside: 0, inverted: false }, { outside: 100, inverted: false }
  ]) {
    // Hidden left of 12, shown right of it, over the square's room and beyond: into the next tile, where no paint is.
    const mask = maskOf((x, y) => (y < 100 && x < 300 ? (x >= 12) !== inverted : undefined), { outside, inverted });
    const { run, floating } = setup(square(10, 20, 4, 6, [0, 0, 255, 255]), emptySelection, { mask });
    await run({ phase: 'begin' });
    const shown = floating.show.mock.calls[0]![0];
    expect(shown).toMatchObject({ masked: true, bounds: { left: 10, top: 20, right: 14, bottom: 26 } });
    const floats = unpackTile(shown.tiles!.get('0,0')!);
    expect([11, 12].map((x) => floats[(20 * 256 + x) * 4 + 3])).toEqual([0, 255]);

    await run({ phase: 'update', interpolation: 'smooth', matrix: [1, 0, 100, 0, 1, 7, 0, 0, 1] });
    const ended = await run({ phase: 'end' });
    // The pixels under the mask came along whole, and so did the coverage where there is no paint.
    expect(pixel(ended, 110, 27)).toEqual([0, 0, 255, 255]);
    expect([111, 112, 399].map((x) => coverage(ended, mask, x, 27))).toEqual([0, 255, 255].map((value) => (inverted ? 255 - value : value)));
    expect([99, 400].map((x) => coverage(ended, mask, x, 27))).toEqual([outside, outside]);
    expect(coverage(ended, mask, 12, 3)).toBe(outside);
  }
});

it('takes up whole layers without reading them, and puts all of them down in one step', async () => {
  const nodes = [
    { id: 'stays', name: 'Stays', visible: true, opacity: 1, blend: 'normal', tiles: square(0, 0, 9, 9) },
    { id: 'low', name: 'Low', visible: true, opacity: 1, blend: 'normal', tiles: square(10, 20, 4, 6, [0, 0, 255, 255]), mask: maskOf((x, y) => (x < 12 && y < 100 ? false : undefined), { outside: 255, inverted: false }) },
    { id: 'shapes', name: 'Shapes', visible: true, opacity: 1, blend: 'normal', tiles: square(0, 0, 2, 2), shapes: [{ id: 'round', geometry: { kind: 'ellipse', width: 2, height: 2 }, matrix: [1, 0, 0, 1, 1, 1], fill: '#102030' }], parentId: 'folder' },
    { id: 'folder', name: 'Folder', kind: 'group', visible: true, opacity: 1, blend: 'pass-through' }
  ] as DocumentNode[];
  const half = polygonSelection([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 90 }]);
  const { run, floating, carried, readTile } = setup(new Map(), half, {}, false, nodes);
  expect(await run({ phase: 'begin', layers: ['low', 'folder'] })).toEqual({ changes: [], reply: { bounds: { left: 0, top: 0, right: 256, bottom: 256 } } });
  expect(carried.show).toHaveBeenCalledExactlyOnceWith(['low', 'folder']);
  await run({ phase: 'update', interpolation: 'smooth', matrix: [1, 0, 300, 0, 1, -7, 0, 0, 1] });
  expect(carried.move).toHaveBeenLastCalledWith({ x: 300, y: -7 });
  for (const unused of [readTile, floating.show, floating.move]) {
    expect(unused).not.toHaveBeenCalled();
  }

  await expect(run({ phase: 'update', interpolation: 'smooth', matrix: [1, 0, 0.5, 0, 1, 0, 0, 0, 1] })).rejects.toThrow('whole pixels');

  const { changes, content, selection } = await run({ phase: 'end' });
  expect(carried.clear).toHaveBeenCalledOnce();
  expect(new Set(changes.map(({ layerId }) => layerId))).toEqual(new Set(['low', 'm', 'shapes']));
  expect(pixel({ changes: changes.filter(({ layerId }) => layerId === 'low') }, 310, 13)).toEqual([0, 0, 255, 255]);
  expect(content).toEqual([{ layerId: 'shapes', shapes: [expect.objectContaining({ id: 'round', matrix: [1, 0, 0, 1, 301, -6] })] }]);
  // What is selected is of the canvas, and stays when whole layers go.
  expect(selection).toBeUndefined();

  await run({ phase: 'begin', layers: ['low'] });
  expect(await run({ phase: 'end' })).toEqual({ changes: [], noopReason: expect.any(String) });
  await run({ phase: 'begin', layers: ['low'] });
  await run({ phase: 'update', interpolation: 'smooth', matrix: [1, 0, 3, 0, 1, 0, 0, 0, 1] });
  expect(await run({ phase: 'cancel' })).toEqual({ changes: [] });
  await expect(run({ phase: 'begin', layers: ['none'] })).rejects.toThrow('was deleted');
});

it('moves some shapes of a layer along with whole layers, showing them on the way', async () => {
  const stroke = (id: string, x: number) => ({ id, geometry: { kind: 'path', subpaths: [] }, matrix: [1, 0, 0, 1, x, 10] }) as unknown as VectorShape;
  const shapes = [stroke('goes', 10), stroke('stays', 60)];
  const vector: Layer = { id: 'strokes', name: 'Strokes', visible: true, opacity: 1, blend: 'normal', tiles: square(0, 0, 2, 2), shapes, strokes: true };
  const nodes: Layer[] = [{ id: 'low', name: 'Low', visible: true, opacity: 1, blend: 'normal', tiles: square(0, 0, 2, 2) }, vector];
  const { run, preview, carried, strokes } = setup(new Map(), emptySelection, {}, false, nodes);
  await run({ phase: 'begin', layers: ['low'], shapes: { layerId: 'strokes', ids: ['goes'] } });
  await run({ phase: 'update', interpolation: 'smooth', matrix: [1, 0, 5, 0, 1, 7, 0, 0, 1] });
  const moved = [expect.objectContaining({ id: 'goes', matrix: [1, 0, 0, 1, 15, 17] }), shapes[1]];
  expect(strokes.sketchStrokes).toHaveBeenLastCalledWith(vector, moved);
  expect(preview.show).toHaveBeenLastCalledWith([{ layerId: 'strokes', key: '0,0', pixels: expect.anything() }]);
  const { changes, content } = await run({ phase: 'end' });
  expect([preview.clear, carried.clear].map((clear) => clear.mock.calls.length)).toEqual([1, 1]);
  expect(strokes.placeStrokes).toHaveBeenCalledExactlyOnceWith(vector, moved, new Set(['goes']), [1, 0, 0, 1, 5, 7]);
  expect(content).toEqual([{ layerId: 'strokes', shapes: moved }]);
  expect(new Set(changes.map(({ layerId }) => layerId))).toEqual(new Set(['low', 'strokes']));
});

it('turns, scales and bends a linked mask as it does the pixels', async () => {
  const pixels = () => square(100, 100, 80, 80, [0, 0, 255, 255]);
  const turned: TransformCommand = { phase: 'update', interpolation: 'smooth', matrix: [0, -2, 600, 2, 0, -100, 0, 0, 1] };
  for (const outside of [0, 60, 255]) {
    const mask = maskOf((x, y) => (x >= 90 && x < 190 && y >= 90 && y < 190 ? x >= 140 : undefined), { outside });
    const { run } = setup(pixels(), emptySelection, { mask });
    await run({ phase: 'begin' });
    await run(turned);
    const ended = await run({ phase: 'end' });
    // (x, y) went to (600 − 2y, 2x − 100): the hidden left half lies on top.
    expect([pixel(ended, 320, 120)[3], pixel(ended, 320, 240)[3]]).toEqual([255, 255]);
    expect([120, 170, 190, 240].map((y) => coverage(ended, mask, 320, y))).toEqual([0, 0, 255, 255]);
    expect(coverage(ended, mask, 320, 40)).toBe(outside);
    expect(coverage(ended, mask, 150, 150)).toBe(outside);

    const bent = setup(pixels(), emptySelection, { mask });
    await bent.run({ phase: 'begin' });
    const bounds = { left: 100, top: 100, right: 180, bottom: 180 };
    const warp = warpFromMatrix(bounds, turned.phase === 'update' ? turned.matrix : fromAffine(identity));
    await bent.run({ ...turned, matrix: fromAffine(identity), warp } as TransformCommand);
    const warped = await bent.run({ phase: 'end' });
    // Up to the very edge of the pixels, the mask is what it was over them.
    expect([102, 170, 190, 257].map((y) => coverage(warped, mask, 320, y))).toEqual([0, 0, 255, 255]);
    expect(coverage(warped, mask, 320, 40)).toBe(outside);
  }
});

it('takes a linked mask along whichever of the two is painted on, but not with selected pixels', async () => {
  const mask = maskOf((x) => x >= 12, { outside: 255 });
  const onMask = setup(square(10, 20, 4, 6), emptySelection, { mask }, true);
  await onMask.run({ phase: 'begin' });
  await onMask.run({ phase: 'update', interpolation: 'smooth', matrix: [1, 0, 256, 0, 1, 0, 0, 0, 1] });
  const ended = await onMask.run({ phase: 'end' });
  // A move by whole tiles keeps the tiles the drawing already has.
  expect(ended.changes).toContainEqual({ layerId: 'm', key: '1,0', before: undefined, after: mask.tiles.get('0,0') });

  const half = polygonSelection([{ x: 10, y: 20 }, { x: 12, y: 20 }, { x: 12, y: 26 }, { x: 10, y: 26 }]);
  const selected = setup(square(10, 20, 4, 6), half, { mask });
  await selected.run({ phase: 'begin' });
  expect(selected.floating.show.mock.calls[0]![0]).not.toHaveProperty('masked');
  await selected.run({ phase: 'update', interpolation: 'smooth', matrix: [1, 0, 100, 0, 1, 0, 0, 0, 1] });
  expect(new Set((await selected.run({ phase: 'end' })).changes.map(({ layerId }) => layerId))).toEqual(new Set(['layer']));
  await expect(setup(square(10, 20, 4, 6), half, { mask }, true).run({ phase: 'begin' })).rejects.toThrow('Selected parts');

  // One that is not linked stays, and has nothing to move with.
  const loose = { mask: { ...mask, linked: false } };
  await expect(setup(square(10, 20, 4, 6), emptySelection, loose, true).run({ phase: 'begin' })).rejects.toThrow('not linked');
  const alone = setup(square(10, 20, 4, 6), emptySelection, loose);
  await alone.run({ phase: 'begin' });
  await alone.run({ phase: 'update', interpolation: 'smooth', matrix: [1, 0, 100, 0, 1, 0, 0, 0, 1] });
  expect(new Set((await alone.run({ phase: 'end' })).changes.map(({ layerId }) => layerId))).toEqual(new Set(['layer']));

  // One that is switched off goes along without showing.
  const off = setup(square(10, 20, 4, 6), emptySelection, { mask: { ...mask, enabled: false } });
  await off.run({ phase: 'begin' });
  expect(off.floating.show.mock.calls[0]![0]).not.toHaveProperty('masked');
  await off.run({ phase: 'update', interpolation: 'smooth', matrix: [1, 0, 100, 0, 1, 0, 0, 0, 1] });
  expect((await off.run({ phase: 'end' })).changes.some(({ layerId }) => layerId === 'm')).toBe(true);
});

it('stamps a copy as the linked mask shows it, on a layer without one', async () => {
  const mask = maskOf((x) => x >= 12, { outside: 255 });
  const { run } = setup(square(10, 20, 4, 6), emptySelection, { mask });
  await run({ phase: 'begin' });
  await run({ phase: 'stamp' });
  await run({ phase: 'update', interpolation: 'smooth', matrix: [1, 0, 100, 0, 1, 0, 0, 0, 1] });
  const copy = await run({ phase: 'end' });
  expect(copy.layer).not.toHaveProperty('mask');
  expect(copy.changes.map(({ layerId }) => layerId)).toEqual(['copy-1']);
  expect([110, 111, 112, 113].map((x) => pixel(copy, x, 20)[3])).toEqual([0, 0, 255, 255]);
});

/** A linked mask of id `m`: fully shown or hidden where `covers` says so, `outside` where it says nothing, in tiles 0 to 1. */
function maskOf(covers: (x: number, y: number) => boolean | undefined, info: Partial<LayerMask>): LayerMask {
  const mask = { ...newMask('m'), ...info };
  for (const column of [0, 1]) {
    const tile = Uint8Array.from({ length: 256 * 256 }, (_, index) => {
      const value = covers(column * 256 + (index & 255), index >> 8);
      return value === undefined ? mask.outside : value ? 255 : 0;
    });
    const packed = coverageTile(tile, mask.outside);
    if (packed) {
      mask.tiles.set(`${column},0`, packed);
    }
  }

  return mask;
}

function setup(
  tiles: Map<string, Uint8Array>,
  selection: SelectionMask = emptySelection,
  extra: Partial<Layer> = {},
  maskTarget = false,
  nodes?: readonly DocumentNode[]
) {
  const layer: Layer = { id: 'layer', name: 'Layer', visible: true, opacity: 1, blend: 'normal', tiles, ...extra };
  let state: unknown;
  let copies = 0;
  const floating = {
    show: vi.fn<DocumentEditContext['floating']['show']>(),
    move: vi.fn<DocumentEditContext['floating']['move']>(),
    clear: vi.fn(async () => {})
  };
  const carried = {
    show: vi.fn<DocumentEditContext['carried']['show']>(),
    move: vi.fn<DocumentEditContext['carried']['move']>(() => () => true),
    clear: vi.fn(async () => {})
  };
  const readTile = vi.fn(async (pixels: TileData) => unpackTile(pixels));
  const preview = { show: vi.fn(), showShapes: vi.fn(), clear: vi.fn() };
  const painted = async (_: unknown, shapes: readonly VectorShape[]) => ({ shapes, tiles: new Map([['0,0', square(1, 1, 2, 2).get('0,0')]]) });
  const strokes = { sketchLines: vi.fn(async () => undefined), sketchStrokes: vi.fn(painted), placeStrokes: vi.fn(painted) };
  const context: DocumentEditContext = {
    ...strokes,
    allocateId: () => `copy-${++copies}`,
    nodes: nodes ?? [layer],
    stageTile: async (pixels) => pixels,
    // The runtime adds a stamped copy's layer before the next command.
    get layers() {
      return [layer, ...(nodes ?? []).filter((node): node is Layer => node.kind !== 'group'), ...Array.from({ length: copies }, (_, index) => ({ ...layer, id: `copy-${index + 1}` }))];
    },
    active: layer,
    ...(maskTarget && layer.mask ? { mask: layer.mask } : {}),
    readTile,
    readCoverage: coverageReader((data) => data as Uint8Array),
    linearBlending: false,
    selection,
    state: { get: () => state, set: (value) => (state = value) },
    floating,
    carried,
    history: [],
    revision: 0,
    preview
  };
  return { tiles, floating, carried, preview, strokes, readTile, run: (command: TransformCommand) => transformEdit.run(context, command) };
}

it('moves the selected part with the selection, fading across a feathered edge, and keeps the selection on cancel', async () => {
  const half = polygonSelection([
    { x: 10, y: 20 },
    { x: 12, y: 20 },
    { x: 12, y: 26 },
    { x: 10, y: 26 }
  ]);
  const { run } = setup(square(10, 20, 4, 6, [0, 0, 255, 255]), half);
  expect(await run({ phase: 'begin' })).toMatchObject({
    reply: { bounds: { left: 10, top: 20, right: 12, bottom: 26 } }
  });
  await run({ phase: 'update', interpolation: 'pixels', matrix: [1, 0, 100, 0, 1, 0, 0, 0, 1] });
  const ended = await run({ phase: 'end' });
  expect(pixel(ended, 10, 20)).toEqual([0, 0, 0, 0]);
  expect(pixel(ended, 12, 20)).toEqual([0, 0, 255, 255]);
  expect(pixel(ended, 110, 20)).toEqual([0, 0, 255, 255]);
  expect(selectionBounds(ended.selection!)).toEqual({ left: 110, top: 20, right: 112, bottom: 26 });

  const again = setup(square(10, 20, 4, 6, [0, 0, 255, 255]), half);
  await again.run({ phase: 'begin' });
  await again.run({ phase: 'update', interpolation: 'pixels', matrix: [1, 0, 100, 0, 1, 0, 0, 0, 1] });
  expect((await again.run({ phase: 'cancel' })).selection).toBeUndefined();

  // A feathered selection takes part of its edge pixels and leaves the rest.
  const soft = featherSelection(
    polygonSelection([
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 40 },
      { x: 0, y: 40 }
    ]),
    6
  );
  const edge = coverageAt(soft, 40, 20);
  const feathered = setup(square(0, 0, 60, 40, [0, 0, 255, 255]), soft);
  await feathered.run({ phase: 'begin' });
  await feathered.run({ phase: 'update', interpolation: 'pixels', matrix: [1, 0, 0, 0, 1, 100, 0, 0, 1] });
  const moved = await feathered.run({ phase: 'end' });
  expect(pixel(moved, 20, 20)).toEqual([0, 0, 0, 0]);
  expect(pixel(moved, 40, 20)[3]).toBe(Math.round((255 * (255 - edge)) / 255));
  expect(pixel(moved, 55, 20)).toEqual([0, 0, 255, 255]);
  expect(coverageAt(moved.selection!, 20, 120)).toBe(255);
});

it('stamps the pixels where they are and goes on with a copy for a layer of its own', async () => {
  const blue = [0, 0, 255, 255];
  const effects: NonNullable<Layer['effects']> = [];
  const { run, floating } = setup(square(10, 20, 4, 6, blue), emptySelection, {
    blend: 'multiply',
    opacity: 0.5,
    effects
  });
  await run({ phase: 'begin' });

  // Stamped in place, the layer keeps its pixels and nothing is committed.
  expect(await run({ phase: 'stamp' })).toEqual({ changes: [] });
  expect(floating.show).toHaveBeenLastCalledWith(expect.objectContaining({ layerId: 'layer', copy: true }));

  await run({ phase: 'update', interpolation: 'smooth', matrix: [1, 0, 100, 0, 1, 0, 0, 0, 1] });
  const first = await run({ phase: 'stamp' });
  expect(first.layer).toEqual({ id: 'copy-1', name: 'Layer copy', visible: true, opacity: 0.5, blend: 'multiply', effects });
  expect(first.changes).toEqual([{ layerId: 'copy-1', key: '0,0', before: undefined, after: expect.any(Uint8Array) }]);
  expect(pixel(first, 110, 20)).toEqual(blue);
  expect(pixel(first, 10, 20)[3]).toBe(0);
  expect(floating.show).toHaveBeenLastCalledWith(
    expect.objectContaining({ layerId: 'copy-1', copy: true, matrix: [1, 0, 100, 0, 1, 0, 0, 0, 1] })
  );

  // Another placement counts from where the pixels were lifted, and ends on another layer.
  await run({ phase: 'update', interpolation: 'pixels', matrix: [2, 0, 0, 0, 2, 0, 0, 0, 1] });
  const second = await run({ phase: 'end' });
  expect(second.layer).toMatchObject({ id: 'copy-2' });
  expect(pixel(second, 27, 51)).toEqual(blue);
  expect(alphaCount(second)).toBe(4 * 4 * 6);
});

it('moves the layer’s own pixels with the first stamp, and leaves no double where the last copy was stamped', async () => {
  const { run } = setup(square(10, 20, 4, 6));
  await run({ phase: 'begin' });
  await run({ phase: 'update', interpolation: 'smooth', matrix: [1, 0, 100, 0, 1, 0, 0, 0, 1] });
  const moved = await run({ phase: 'stamp' });
  expect(moved.layer).toBeUndefined();
  expect(pixel(moved, 10, 20)[3]).toBe(0);
  expect(pixel(moved, 110, 20)[3]).toBe(255);
  expect(await run({ phase: 'end' })).toEqual({ changes: [], noopReason: expect.any(String) });
});

it('copies the selected part alone, and takes the selection to the last copy', async () => {
  const half = polygonSelection([
    { x: 10, y: 20 },
    { x: 12, y: 20 },
    { x: 12, y: 26 },
    { x: 10, y: 26 }
  ]);
  const { run } = setup(square(10, 20, 4, 6), half);
  await run({ phase: 'begin' });
  await run({ phase: 'stamp' });
  await run({ phase: 'update', interpolation: 'pixels', matrix: [1, 0, 100, 0, 1, 0, 0, 0, 1] });
  const stamped = await run({ phase: 'stamp' });
  expect(stamped.selection).toBeUndefined();
  expect(alphaCount(stamped)).toBe(2 * 6);
  await run({ phase: 'update', interpolation: 'pixels', matrix: [1, 0, 0, 0, 1, 50, 0, 0, 1] });
  const ended = await run({ phase: 'end' });
  expect(selectionBounds(ended.selection!)).toEqual({ left: 10, top: 70, right: 12, bottom: 76 });
});

/** A rectangle of `rgba` with its top-left corner at (left, top), in tiles. */
function square(left: number, top: number, width: number, height: number, rgba = [0, 0, 0, 255]) {
  const tiles = new Map<string, Uint8Array>();
  for (let y = top; y < top + height; y++) {
    for (let x = left; x < left + width; x++) {
      const key = `${Math.floor(x / 256)},${Math.floor(y / 256)}`;
      const tile = tiles.get(key) ?? new Uint8Array(256 * 256 * 4);
      tiles.set(key, tile);
      tile.set(rgba, ((y & 255) * 256 + (x & 255)) * 4);
    }
  }

  return tiles;
}

type Result = Awaited<ReturnType<typeof transformEdit.run>>;

function pixel(result: Result, x: number, y: number) {
  const change = result.changes.find((candidate) => candidate.layerId !== 'm' && candidate.key === `${Math.floor(x / 256)},${Math.floor(y / 256)}`);
  const tile = change?.after && unpackTile(change.after);
  const index = ((y & 255) * 256 + (x & 255)) * 4;
  return tile ? [...tile.subarray(index, index + 4)] : [0, 0, 0, 0];
}

/** The coverage `mask` stores at a point once `result` is applied. */
function coverage(result: Result, mask: LayerMask, x: number, y: number) {
  const key = `${Math.floor(x / 256)},${Math.floor(y / 256)}`;
  const change = result.changes.find((candidate) => candidate.layerId === mask.id && candidate.key === key);
  const data = change ? change.after : mask.tiles.get(key);
  return maskCoverageAt(data as Uint8Array | undefined, mask.outside, (y & 255) * 256 + (x & 255));
}

/** The distinct alpha values of the changed tiles. */
function alphas(result: Result) {
  return new Set(
    result.changes.flatMap((change) =>
      [...(change.after ? unpackTile(change.after) : [])].filter((_, index) => index % 4 === 3)
    )
  );
}

function alphaCount(result: Result) {
  let count = 0;
  for (const change of result.changes) {
    const tile = change.after && unpackTile(change.after);
    for (let index = 3; tile && index < tile.length; index += 4) {
      count += tile[index]! > 0 ? 1 : 0;
    }
  }

  return count;
}
