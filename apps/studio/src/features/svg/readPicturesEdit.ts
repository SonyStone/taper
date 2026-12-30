import { TILE_SIZE } from '@taperpaint/core/brush';
import { defineDocumentEdit, type DocumentEditContext } from '@taperpaint/core/composition/documentEdit';
import type { LayerMask } from '@taperpaint/core/document';
import { effectiveCoverage } from '@taperpaint/core/layerMask';
import type { CompositeGroup } from '@taperpaint/core/layerTree';
import { tileCoordinates } from '@taperpaint/core/tilePixels';
import { z } from 'zod';

/**
 * Replies with {@link ReadPictures}: smart objects by the ids of their layers and masks by their own, as files that every
 * browser shows. One that is missing, damaged or too large is left out. Changes nothing. Runs in the drawing engine's realm.
 */
export const readPicturesEdit = defineDocumentEdit({
  id: 'read-pictures',
  parse: (input: unknown) => z.object({ pictures: z.array(z.string()), masks: z.array(z.string()) }).parse(input),
  async run(context, wanted) {
    const { layers, openPicture } = context;
    const pictures = new Map<string, Blob>();
    const masks = new Map<string, MaskPicture>();
    for (const { id, smartObject, mask, group } of layers) {
      const bitmap = smartObject && wanted.pictures.includes(id) ? await openPicture?.(smartObject).catch(() => undefined) : undefined;
      if (bitmap) {
        pictures.set(id, await fileOf(bitmap));
        bitmap.close();
      }

      const around = [mask];
      for (let at: CompositeGroup | undefined = group; at; at = at.parent) {
        around.push(at.mask);
      }

      for (const mask of around) {
        if (mask && wanted.masks.includes(mask.id) && !masks.has(mask.id)) {
          const picture = await pictureOf(context, mask).catch(() => undefined);
          if (picture) {
            masks.set(mask.id, picture);
          }
        }
      }
    }

    return { changes: [], reply: { pictures, masks } satisfies ReadPictures };
  }
});

export type ReadPictures = { pictures: ReadonlyMap<string, Blob>; masks: ReadonlyMap<string, MaskPicture> };

/** A mask as a picture in gray, from (`left`, `top`) of the drawing on: white shows all, and `outside`, up to 1, everywhere else. */
type MaskPicture = { file: Blob; left: number; top: number; width: number; height: number; outside: number };

async function fileOf(bitmap: ImageBitmap): Promise<Blob> {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  let clear = false;
  for (let index = 3; index < data.length && !clear; index += 4) {
    clear = data[index]! < 255;
  }

  // Photographs take many times the room as PNG files.
  return canvas.convertToBlob(clear ? { type: 'image/png' } : { type: 'image/jpeg', quality: 0.92 });
}

async function pictureOf({ readCoverage }: DocumentEditContext, mask: LayerMask): Promise<MaskPicture> {
  const places = [...mask.tiles.keys()].map(tileCoordinates);
  const [columns, rows] = [places.map(([x]) => x), places.map(([, y]) => y)];
  const [column, row] = places.length ? [Math.min(...columns), Math.min(...rows)] : [0, 0];
  const [width, height] = places.length ? [(Math.max(...columns) - column + 1) * TILE_SIZE, (Math.max(...rows) - row + 1) * TILE_SIZE] : [1, 1];
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d')!;
  const outside = effectiveCoverage(mask.outside, mask.inverted);
  context.fillStyle = `rgb(${outside} ${outside} ${outside})`;
  context.fillRect(0, 0, width, height);
  for (const key of mask.tiles.keys()) {
    const coverage = await readCoverage(mask, key);
    const pixels = new ImageData(TILE_SIZE, TILE_SIZE);
    coverage.forEach((stored, index) => {
      const value = effectiveCoverage(stored, mask.inverted);
      pixels.data.set([value, value, value, 255], index * 4);
    });
    const [x, y] = tileCoordinates(key);
    context.putImageData(pixels, (x - column) * TILE_SIZE, (y - row) * TILE_SIZE);
  }

  return { file: await canvas.convertToBlob({ type: 'image/png' }), left: column * TILE_SIZE, top: row * TILE_SIZE, width, height, outside: outside / 255 };
}
