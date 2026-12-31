import { TILE_SIZE } from '@taperpaint/core/brush';
import type { DocumentEditContext } from '@taperpaint/core/composition/documentEdit';
import type { DocumentNode } from '@taperpaint/core/document';
import { coverageReader, newMask, packMaskTile } from '@taperpaint/core/layerMask';
import { expect, it, vi } from 'vitest';
import { layersInBoxEdit } from './layersInBoxEdit';

/** A tile with paint in the pixels at `places` of it. */
const tile = (...places: [x: number, y: number][]) => {
  const pixels = new Uint8Array(TILE_SIZE * TILE_SIZE * 4);
  places.forEach(([x, y]) => { pixels[(y * TILE_SIZE + x) * 4 + 3] = 255; });
  return pixels;
};
const layer = (id: string, tiles: [string, Uint8Array][], more: object = {}) =>
  ({ id, name: id, visible: true, opacity: 1, blend: 'normal', tiles: new Map(tiles), ...more }) as DocumentNode;
const readTile = vi.fn(async (pixels: unknown) => pixels as Uint8Array);
const found = async (nodes: DocumentNode[], box: [x: number, y: number][]) => {
  readTile.mockClear();
  const context = { nodes, readTile, readCoverage: coverageReader((data) => data as Uint8Array) } as unknown as DocumentEditContext;
  return (await layersInBoxEdit.run(context, { box: box.map(([x, y]) => ({ x, y })) })).reply;
};

it('finds the layers with paint in the box to the pixel, and no others', async () => {
  const mask = { ...newMask('mask'), tiles: new Map([['0,0', packMaskTile(new Uint8Array(TILE_SIZE ** 2).map((_, index) => (index % TILE_SIZE < 50 ? 0 : 255)))]]) };
  const nodes = [
    layer('in', [['0,0', tile([40, 40])]]), layer('beside', [['0,0', tile([61, 40])]]), layer('far', [['9,9', tile([40, 40])]]),
    layer('masked', [['0,0', tile([40, 40])]], { mask }), layer('shows', [['0,0', tile([55, 40])]], { mask }),
    layer('hidden', [['0,0', tile([40, 40])]], { visible: false }), layer('vector', [['0,0', tile([40, 40])]], { shapes: [] }),
    layer('inside', [['0,0', tile([40, 40])]], { parentId: 'folder' }), { id: 'folder', kind: 'group', visible: false, opacity: 1, blend: 'normal' } as DocumentNode
  ];
  expect(await found(nodes, [[30, 30], [60, 30], [60, 60], [30, 60]])).toEqual(['in', 'shows']);
  // The corners may go around either way, as in a mirrored view.
  expect(await found(nodes, [[30, 30], [30, 60], [60, 60], [60, 30]])).toEqual(['in', 'shows']);
  expect(await found(nodes, [[30, 30], [30, 30], [30, 30], [30, 30]])).toEqual([]);
});

it('takes a turned box as it lies, and one tile that is all in it for the whole layer', async () => {
  const corner = layer('corner', [['0,0', tile([12, 12])]]);
  expect(await found([corner], [[50, 0], [100, 50], [50, 100], [0, 50]])).toEqual([]);
  expect(await found([layer('middle', [['0,0', tile([50, 50])]])], [[50, 0], [100, 50], [50, 100], [0, 50]])).toEqual(['middle']);
  const large = layer('large', Array.from({ length: 40 }, (_, index) => [`${index},0`, tile([200, 200])]));
  expect(await found([large], [[-10, -10], [2000, -10], [2000, 300], [-10, 300]])).toEqual(['large']);
  expect(readTile).toHaveBeenCalledTimes(1);
});
