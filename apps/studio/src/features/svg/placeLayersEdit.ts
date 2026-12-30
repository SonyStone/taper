import { TILE_SIZE } from '@taperpaint/core/brush';
import { defineDocumentEdit, type DocumentEditResult } from '@taperpaint/core/composition/documentEdit';
import type { LayerInfo, TileChange } from '@taperpaint/core/document';
import { layerFrameSchema } from '@taperpaint/core/frame';
import { imageTiles } from '@taperpaint/core/imageTiles';
import { pictureFile, type PictureFile } from '@taperpaint/core/smartObject';
import { applyMatrix, vectorShapesSchema, type ShapeMatrix, type VectorShape } from '@taperpaint/core/vectorShapes';
import { redrawnTiles } from '@taperpaint/core/vectorTiles';
import { z } from 'zod';

/**
 * Puts layers that a file was read as above the active one, with the folders they are in, as one undo step. Pictures
 * become smart objects. Runs in the drawing engine's realm.
 */
export const placeLayersEdit = defineDocumentEdit({
  id: 'place-layers',
  parse: (input: unknown) => placedLayerSchema.parse(input),
  async run({ allocateId = () => crypto.randomUUID() }, layer): Promise<DocumentEditResult> {
    const changes: TileChange[] = [];
    const pictures = new Map<string, PictureFile>();
    const layers: LayerInfo[] = [];
    await add(layer, undefined);
    if (!changes.length) {
      throw new Error('This file has nothing to show.');
    }

    return { changes, layers, pictures };

    async function add(placed: PlacedLayer, parentId: string | undefined): Promise<void> {
      const id = allocateId();
      const { name, opacity = 1, blend = 'normal' } = placed;
      const mask = placed.mask && { id: allocateId(), outside: 0, enabled: true, linked: true, inverted: false };
      const info = { id, name: name.slice(0, 200), visible: true, opacity, blend, ...(parentId !== undefined && { parentId }), ...(mask && { mask }) };
      if (mask) {
        for (const [key, after] of maskTiles(placed.mask!)) {
          changes.push({ layerId: mask.id, key, before: undefined, after });
        }
      }

      const paint = (tiles: Iterable<readonly [string, Uint8Array | undefined]>) => {
        for (const [key, after] of tiles) {
          if (after) {
            changes.push({ layerId: id, key, before: undefined, after });
          }
        }
      };
      if (placed.kind === 'folder') {
        const { frame, through } = placed;
        layers.push({ ...info, kind: 'group', blend: through ? 'pass-through' : blend, ...(frame && { frame: { ...frame, clips: true } }) } as LayerInfo);
        for (const child of placed.layers) {
          await add(child, id);
        }
      } else if (placed.kind === 'shapes') {
        paint([...redrawnTiles([], placed.shapes)].map(([key, draw]) => [key, draw()] as const));
        layers.push({ ...info, shapes: placed.shapes } as LayerInfo);
      } else {
        const { file: blob, width, height, matrix: [a, b, c, d, e, f] } = placed;
        const bitmap = await createImageBitmap(blob);
        paint(pictureTiles(bitmap, placed.matrix));
        bitmap.close();
        const [file, picture] = await pictureFile(blob, name);
        pictures.set(file, picture);
        layers.push({ ...info, smartObject: { file, width, height, matrix: [a, c, e, b, d, f, 0, 0, 1] } } as LayerInfo);
      }
    }
  }
});

/** A layer to place, a folder with those in it, bottom to top, or a picture, whose (x, y) lies where `matrix` has it. */
export type PlacedLayer = PlacedLook & (
  | { kind: 'shapes'; shapes: VectorShape[] }
  | { kind: 'picture'; file: Blob; width: number; height: number; matrix: ShapeMatrix }
  | {
      kind: 'folder'; layers: PlacedLayer[];
      /** Its layers blend with what is below as if they were not in it. */
      through?: boolean | undefined;
      /** It is a frame that shows only this rectangle. */
      frame?: { left: number; top: number; width: number; height: number } | undefined;
    }
);

type PlacedLook = {
  name: string; opacity?: number | undefined; blend?: string | undefined;
  /** How much shows of the pixels from (`left`, `top`) on, row by row, 0 to 255; nothing shows elsewhere. */
  mask?: { left: number; top: number; width: number; height: number; coverage: Uint8Array } | undefined;
};

const look = {
  name: z.string().min(1), opacity: z.number().min(0).max(1).optional(), blend: z.string().optional(),
  mask: z.object({ left: z.int(), top: z.int(), width: z.int().positive(), height: z.int().positive(), coverage: z.instanceof(Uint8Array) })
    .refine(({ width, height, coverage }) => coverage.length === width * height).optional()
};
const matrixSchema = z.custom<ShapeMatrix>((value) => Array.isArray(value) && value.length === 6 && value.every(Number.isFinite));
const placedLayerSchema: z.ZodType<PlacedLayer> = z.lazy(() => z.discriminatedUnion('kind', [
  z.object({ ...look, kind: z.literal('shapes'), shapes: vectorShapesSchema }),
  z.object({ ...look, kind: z.literal('picture'), file: z.instanceof(Blob), width: z.int().positive(), height: z.int().positive(), matrix: matrixSchema }),
  z.object({
    ...look, kind: z.literal('folder'), layers: z.array(placedLayerSchema).min(1), through: z.boolean().optional(),
    frame: layerFrameSchema.pick({ left: true, top: true, width: true, height: true }).optional()
  })
]));

/** The tiles that `bitmap` paints where `matrix` puts it. */
function* pictureTiles(bitmap: ImageBitmap, matrix: ShapeMatrix): Iterable<readonly [string, Uint8Array]> {
  const corners = [[0, 0], [bitmap.width, 0], [bitmap.width, bitmap.height], [0, bitmap.height]].map(([x, y]) => applyMatrix(matrix, { x: x!, y: y! }));
  const [xs, ys] = [corners.map(({ x }) => x), corners.map(({ y }) => y)];
  const context = new OffscreenCanvas(TILE_SIZE, TILE_SIZE).getContext('2d', { willReadFrequently: true })!;
  context.imageSmoothingQuality = 'high';
  for (let row = Math.floor(Math.min(...ys) / TILE_SIZE); row * TILE_SIZE < Math.max(...ys); row++) {
    for (let column = Math.floor(Math.min(...xs) / TILE_SIZE); column * TILE_SIZE < Math.max(...xs); column++) {
      const [a, b, c, d, e, f] = matrix;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, TILE_SIZE, TILE_SIZE);
      context.setTransform(a, b, c, d, e - column * TILE_SIZE, f - row * TILE_SIZE);
      context.drawImage(bitmap, 0, 0);
      yield* imageTiles(context.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data, TILE_SIZE, TILE_SIZE, column * TILE_SIZE, row * TILE_SIZE);
    }
  }
}

/** The tiles of a mask that hides all but what `mask` shows. */
function* maskTiles({ left, top, width, height, coverage }: NonNullable<PlacedLook['mask']>): Iterable<readonly [string, Uint8Array]> {
  for (let row = Math.floor(top / TILE_SIZE); row * TILE_SIZE < top + height; row++) {
    for (let column = Math.floor(left / TILE_SIZE); column * TILE_SIZE < left + width; column++) {
      const tile = new Uint8Array(TILE_SIZE * TILE_SIZE);
      const [x0, y0] = [column * TILE_SIZE - left, row * TILE_SIZE - top];
      const [from, to] = [Math.max(0, -x0), Math.min(TILE_SIZE, width - x0)];
      for (let y = Math.max(0, -y0); y < Math.min(TILE_SIZE, height - y0); y++) {
        const start = (y0 + y) * width + x0;
        tile.set(coverage.subarray(start + from, start + to), y * TILE_SIZE + from);
      }

      yield [`${column},${row}`, tile];
    }
  }
}
