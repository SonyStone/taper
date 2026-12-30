import { psdLinkedFile, psdPicture } from '@taperpaint/psd';
import { cutBytes, joinBytes } from './bytePieces';
import { screenToWorld, type Camera, type Point } from './camera';
import type { DocumentNode, PsdSource } from './document';
import { applyProjective, invertProjective, multiplyProjective } from './resample/projective';
import { TILE_BYTES, type TileData } from './tilePixels';

/** A file as it was brought into the drawing, in the pieces of `cutBytes`, which are stored and saved like tiles. */
export type PictureFile = {
  name: string;
  type: string;
  length: number;
  pieces: readonly TileData[];
  /** The layers the picture was made of here; the file is what they look like together. */
  contents?: SmartContents;
};

/** What a smart object holds as a drawing of its own, whose canvas has its top-left corner at the origin. */
export type SmartContents = {
  name: string;
  width: number;
  height: number;
  /** The layer tree in canonical order; see `layerTree`. */
  nodes: readonly DocumentNode[];
  activeId: string;
  linearBlending: boolean;
  /** The Photoshop document the nodes' `psd` refers to. */
  psdSource?: PsdSource;
};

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
    return decodePicture(new Blob([file as Uint8Array<ArrayBuffer>], { type }));
  }
}

/** The picture in `file`: that of a Photoshop document is its flattened image. Throws for a file that is no picture. */
export async function decodePicture(file: Blob): Promise<ImageBitmap> {
  if (startsWith(new Uint8Array(await file.slice(0, 4).arrayBuffer()), photoshopSignature)) {
    const { width, height, pixels } = await psdPicture(new Uint8Array(await file.arrayBuffer()));
    return createImageBitmap(new ImageData(new Uint8ClampedArray(pixels), width, height));
  }

  return createImageBitmap(file);
}

/** `object` where it is, for a picture `width` by `height`: its file may have other pixels than the object says. */
export function sizedAs(object: SmartObject, { width, height }: { width: number; height: number }): SmartObject {
  return width === object.width && height === object.height
    ? object
    : { ...object, width, height, matrix: multiplyProjective(object.matrix, [object.width / width, 0, 0, 0, object.height / height, 0, 0, 0, 1]) };
}

/**
 * The camera that shows the contents of a smart object where `camera` shows the object itself, or undefined for an object
 * that is stretched, skewed or in perspective, which no camera does.
 */
export function cameraWithin(camera: Camera, { matrix }: Pick<SmartObject, 'matrix'>): Camera | undefined {
  return isEven(matrix) ? followed(camera, invertProjective(matrix)!) : undefined;
}

/** The camera on the drawing that shows a smart object where `camera` shows its contents; the inverse of {@link cameraWithin}. */
export function cameraAround(camera: Camera, { matrix }: Pick<SmartObject, 'matrix'>): Camera | undefined {
  return isEven(matrix) ? followed(camera, matrix) : undefined;
}

/** Whether `matrix` only moves, turns, mirrors and scales alike in all directions. */
function isEven([a, b, , d, e, , g, h, i]: SmartObject['matrix']) {
  const size = Math.hypot(a, d);
  const rounding = size * 1e-4;
  return Math.abs(g / i) < 1e-9 && Math.abs(h / i) < 1e-9 && size > 0 &&
    Math.abs(size - Math.hypot(b, e)) < rounding && Math.abs(a * b + d * e) < rounding * size;
}

/** `camera` after what it looks at went through `matrix`, which is even: it shows the same. */
function followed(camera: Camera, matrix: SmartObject['matrix']): Camera {
  const { x, y } = applyProjective(matrix, camera);
  // Where a step to the right and one down on the screen lead, seen from there.
  const view = { width: 0, height: 0 };
  const origin = applyProjective(matrix, screenToWorld({ x: 0, y: 0 }, camera, view));
  const right = applyProjective(matrix, screenToWorld({ x: 1, y: 0 }, camera, view));
  const down = applyProjective(matrix, screenToWorld({ x: 0, y: 1 }, camera, view));
  const across = { x: right.x - origin.x, y: right.y - origin.y };
  const along = { x: down.x - origin.x, y: down.y - origin.y };
  return {
    x, y,
    zoom: 1 / Math.hypot(along.x, along.y),
    angle: Math.atan2(-across.y, along.y),
    mirrored: across.x * along.y - across.y * along.x < 0
  };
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

/** Whether `point` of the drawing lies on the picture. */
export function liesOn({ width, height, matrix }: Pick<SmartObject, 'width' | 'height' | 'matrix'>, point: Point) {
  const inverse = invertProjective(matrix);
  const { x, y } = inverse ? applyProjective(inverse, point) : { x: -1, y: -1 };
  return x >= 0 && y >= 0 && x <= width && y <= height;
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
