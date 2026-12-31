import { TILE_SIZE } from '@taperpaint/core/brush';
import type { Point } from '@taperpaint/core/camera';
import { defineDocumentEdit, type DocumentEditContext } from '@taperpaint/core/composition/documentEdit';
import { nodeShows, type DocumentNode } from '@taperpaint/core/document';
import { effectiveCoverage } from '@taperpaint/core/layerMask';
import { shownMask } from '@taperpaint/core/layerTree';
import { tileCoordinates } from '@taperpaint/core/tilePixels';
import { z } from 'zod';

/**
 * Replies with the ids of the layers of pixels that show paint of their own in a box, bottom to top. The corners of the
 * box go around it: in a turned view it is turned on the drawing. Vector layers are left out, whose shapes are picked by
 * their outlines. Changes nothing. Runs in the drawing engine's realm.
 */
export const layersInBoxEdit = defineDocumentEdit({
  id: 'layers-in-box',
  parse: (input: unknown) => z.object({ box: z.array(z.object({ x: z.number(), y: z.number() })).length(4) }).parse(input),
  async run(context, { box }) {
    const found: string[] = [];
    for (const node of context.nodes) {
      if (node.kind !== 'group' && !node.adjustment && !node.shapes && node.opacity > 0 && nodeShows(context.nodes, node.id) && (await paintsIn(context, node, box))) {
        found.push(node.id);
      }
    }

    return { changes: [], reply: found };
  }
});

/** Whether a pixel of the layer that can be told by eye is in the box. Tiles that are all in it are looked at first. */
async function paintsIn(
  { readTile, readCoverage }: Pick<DocumentEditContext, 'readTile' | 'readCoverage'>, layer: Exclude<DocumentNode, { kind: 'group' }>, box: readonly Point[]
) {
  const mask = shownMask(layer);
  const tiles = [...layer.tiles].flatMap(([key, tile]) => {
    const [x, y] = tileCoordinates(key).map((place) => place * TILE_SIZE) as [number, number];
    const corners = [{ x, y }, { x: x + TILE_SIZE, y }, { x: x + TILE_SIZE, y: y + TILE_SIZE }, { x, y: y + TILE_SIZE }];
    return apart(corners, box) || apart(box, corners) ? [] : [{ key, tile, x, y, whole: corners.every((corner) => inside(box, corner)) }];
  });
  for (const { key, tile, x, y, whole } of tiles.sort((a, b) => Number(b.whole) - Number(a.whole))) {
    const pixels = await readTile(tile);
    const coverage = mask && (await readCoverage(mask, key));
    for (let index = 0; index < TILE_SIZE * TILE_SIZE; index++) {
      const alpha = pixels[index * 4 + 3]! * (coverage ? effectiveCoverage(coverage[index]!, mask!.inverted) / 255 : 1);
      if (alpha >= noticeable && (whole || inside(box, { x: x + (index % TILE_SIZE) + 0.5, y: y + Math.floor(index / TILE_SIZE) + 0.5 }))) {
        return true;
      }
    }
  }

  return false;
}

/** The least alpha that counts as paint; as `layersAt` has it for a press. */
const noticeable = 0.05 * 255;

/** Whether a side of `box` has all of `points` beyond it. */
function apart(points: readonly Point[], box: readonly Point[]) {
  return box.some((_, side) => points.every((point) => beside(box, side, point) <= 0));
}

function inside(box: readonly Point[], point: Point) {
  return box.every((_, side) => beside(box, side, point) >= 0);
}

/** How far `point` is within a side of `box`, times the length of that; below nothing beyond it. */
function beside(box: readonly Point[], side: number, point: Point) {
  const [a, b, c] = [box[side]!, box[(side + 1) % box.length]!, box[(side + 2) % box.length]!];
  const across = (p: Point) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  return across(point) * Math.sign(across(c));
}
