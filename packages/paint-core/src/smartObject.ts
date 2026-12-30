import { psdLinkedFile, psdPicture } from '@taperpaint/psd';
import { cutBytes, joinBytes } from './bytePieces';
import type { PsdSource } from './document';
import { TILE_BYTES, type TileData } from './tilePixels';

/** A file as it was brought into the drawing, in the pieces of `cutBytes`, which are stored and saved like tiles. */
export type PictureFile = { name: string; type: string; length: number; pieces: readonly TileData[] };

/**
 * What makes a layer a smart object: the picture it shows and where that lies. The pixels of the layer are drawn from
 * the file each time it is placed anew, so that no transform costs any of its detail.
 */
export type SmartObject = {
  /** The id of its file; see the document's `pictures`. */
  file: string;
  /** The file is one that the opened Photoshop document has under that id; see `PsdSource`. */
  linked?: true;
  /** The size of the picture in its own pixels, upright as it is shown. */
  width: number;
  height: number;
  /**
   * Where the pixels of the picture go: (x, y) of it lies at ((a x + b y + c) / w, (d x + e y + f) / w) of the drawing,
   * where w = g x + h y + i, as `[a, b, c, d, e, f, g, h, i]`.
   */
  matrix: readonly [number, number, number, number, number, number, number, number, number];
};

/** `file` as a drawing keeps it, with an id that is the same for the same bytes. */
export async function pictureFile(file: Blob, name: string): Promise<[id: string, PictureFile]> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const id = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [id, { name, type: file.type, length: bytes.length, pieces: cutBytes(bytes) }];
}

/**
 * The files smart objects show, wherever the drawing keeps them. `read` gives a stored tile. `bytes` throws for one that
 * is missing; `open` decodes a file, a Photoshop document as its flattened image shows it.
 */
export function smartObjectFiles(
  { pictures, psdSource }: { pictures: ReadonlyMap<string, PictureFile>; psdSource?: PsdSource | undefined },
  read: (tile: TileData) => Promise<Uint8Array>
) {
  let source: Promise<Uint8Array> | undefined;
  return { bytes, open };

  async function bytes({ file, linked }: Pick<SmartObject, 'file' | 'linked'>): Promise<{ name: string; type: string; bytes: Uint8Array }> {
    if (linked) {
      source ??= psdSource && joinBytes(psdSource.pieces, psdSource.length, read);
      const found = source && (await psdLinkedFile(await source, file));
      if (found) {
        return { ...found, type: '' };
      }
    }

    const picture = linked ? undefined : pictures.get(file);
    if (!picture) {
      throw new Error('The picture of this smart object is missing.');
    }

    return { name: picture.name, type: picture.type, bytes: await joinBytes(picture.pieces, picture.length, read) };
  }

  async function open(smartObject: Pick<SmartObject, 'file' | 'linked'>): Promise<ImageBitmap> {
    const { type, bytes: file } = await bytes(smartObject);
    if (startsWith(file, photoshopSignature)) {
      const { width, height, pixels } = await psdPicture(file);
      return createImageBitmap(new ImageData(new Uint8ClampedArray(pixels), width, height));
    }

    return createImageBitmap(new Blob([file as Uint8Array<ArrayBuffer>], { type }));
  }
}

/** Whether Photoshop documents hold a file with these bytes as it is: a PNG, a JPEG or a Photoshop document. */
export function embedsInPsd(bytes: Uint8Array) {
  return [[0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8, 0xff], photoshopSignature].some((signature) => startsWith(bytes, signature));
}

/** `x, y` of the top left, top right, bottom right and bottom left corner of the picture on the drawing. */
export function cornersOf({ width, height, matrix: [a, b, c, d, e, f, g, h, i] }: Pick<SmartObject, 'width' | 'height' | 'matrix'>) {
  return [[0, 0], [width, 0], [width, height], [0, height]].flatMap(([x, y]) => {
    const w = g * x! + h * y! + i;
    return [(a * x! + b * y! + c) / w, (d * x! + e * y! + f) / w];
  }) as [number, number, number, number, number, number, number, number];
}

/** The matrix that puts the corners of a picture `width` by `height` at `corners`, as {@link cornersOf} gives them. */
export function matrixTo(width: number, height: number, corners: readonly number[]): SmartObject['matrix'] {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = corners as ReturnType<typeof cornersOf>;
  const [sx, sy] = [x0 - x1 + x2 - x3, y0 - y1 + y2 - y3];
  let [g, h] = [0, 0];
  // Rounding of the corners of a parallelogram is no perspective.
  if (Math.abs(sx) > 1e-6 || Math.abs(sy) > 1e-6) {
    const [ax, ay, bx, by] = [x1 - x2, y1 - y2, x3 - x2, y3 - y2];
    const scale = ax * by - bx * ay;
    [g, h] = [(sx * by - bx * sy) / scale, (ax * sy - sx * ay) / scale];
  }

  return [
    (x1 - x0 + g * x1) / width, (x3 - x0 + h * x3) / height, x0,
    (y1 - y0 + g * y1) / width, (y3 - y0 + h * y3) / height, y0,
    g / width, h / height, 1
  ];
}

const photoshopSignature = [0x38, 0x42, 0x50, 0x53];

function startsWith(bytes: Uint8Array, signature: readonly number[]) {
  return signature.every((byte, index) => bytes[index] === byte);
}

/** How many pieces a file of `length` bytes is cut into. */
export function pieceCount(length: number) {
  return Math.ceil(length / TILE_BYTES);
}
