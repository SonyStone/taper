import type { Point, ViewSize } from '../camera';
import { bitmapTiles, placeImage } from '../imageTiles';
import { decodePicture, pictureFile } from '../smartObject';
import { defineDocumentEdit } from './documentEdit';

/**
 * Places a decodable image, or a Photoshop document, as a new layer above the active one, centered on `center` in document pixels and scaled
 * down to fit `fit`, as one undoable change named `name`. The layer is a smart object: the drawing keeps the file, so
 * that the layer can be made larger again.
 */
export const placeImageEdit = defineDocumentEdit({
  id: 'place-image',
  parse: (input: unknown): PlaceImageCommand => {
    const command = input as Partial<PlaceImageCommand> | undefined;
    if (!(command?.file instanceof Blob) || typeof command.name !== 'string' || !command.center || !command.fit) {
      throw new Error('Place an image file.');
    }

    return command as PlaceImageCommand;
  },
  async run({ allocateId = () => crypto.randomUUID() }, command) {
    const bitmap = await decodePicture(command.file).catch(() => {
      throw new Error('This file is not an image Paint can read.');
    });
    const { width, height } = bitmap;
    const place = placeImage(width, height, command.center, command.fit);
    const tiles = await bitmapTiles(bitmap, place);
    bitmap.close();
    if (!tiles.size) throw new Error('The image is fully transparent.');
    const [file, picture] = await pictureFile(command.file, command.name);
    const id = allocateId();
    return {
      changes: Array.from(tiles, ([key, after]) => ({ layerId: id, key, before: undefined, after })),
      pictures: new Map([[file, picture]]),
      layer: {
        id, name: command.name, visible: true, opacity: 1, blend: 'normal',
        smartObject: {
          file, width, height,
          matrix: [place.width / width, 0, place.left, 0, place.height / height, place.top, 0, 0, 1]
        }
      }
    };
  }
});

/** An image file to place, with the layer name and where it goes in document pixels. */
export type PlaceImageCommand = { file: Blob; name: string; center: Point; fit: ViewSize };
