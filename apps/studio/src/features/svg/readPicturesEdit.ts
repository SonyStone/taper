import { defineDocumentEdit } from '@taperpaint/core/composition/documentEdit';
import { z } from 'zod';

/**
 * Replies with the pictures of the smart objects `ids`, as files that every browser shows, by the id of their layers. One
 * that is missing or damaged is left out. Changes nothing. Runs in the drawing engine's realm.
 */
export const readPicturesEdit = defineDocumentEdit({
  id: 'read-pictures',
  parse: (input: unknown) => z.object({ ids: z.array(z.string()) }).parse(input),
  async run({ layers, openPicture }, { ids }) {
    const reply = new Map<string, Blob>();
    for (const { id, smartObject } of layers) {
      const bitmap = smartObject && ids.includes(id) ? await openPicture?.(smartObject).catch(() => undefined) : undefined;
      if (bitmap) {
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext('2d', { willReadFrequently: true })!;
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
        const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
        let clear = false;
        for (let index = 3; index < data.length && !clear; index += 4) {
          clear = data[index]! < 255;
        }

        // Photographs take many times the room as PNG files.
        reply.set(id, await canvas.convertToBlob(clear ? { type: 'image/png' } : { type: 'image/jpeg', quality: 0.92 }));
      }
    }

    return { changes: [], reply };
  }
});
