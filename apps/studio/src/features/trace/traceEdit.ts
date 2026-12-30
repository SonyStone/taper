import { TILE_SIZE } from '@taperpaint/core/brush';
import { defineDocumentEdit, editedLayer, type DocumentEditContext, type DocumentEditResult } from '@taperpaint/core/composition/documentEdit';
import type { Layer } from '@taperpaint/core/document';
import { effectiveCoverage } from '@taperpaint/core/layerMask';
import { shownMask } from '@taperpaint/core/layerTree';
import { areaCoverage, isSelected } from '@taperpaint/core/selectionMask';
import { TILE_BYTES, tileCoordinates } from '@taperpaint/core/tilePixels';
import { maxShapes, vectorShapeSchema, type VectorShape } from '@taperpaint/core/vectorShapes';
import { redrawnTiles } from '@taperpaint/core/vectorTiles';
import { z } from 'zod';

/**
 * The engine half of making shapes of a picture. `read` replies with the pixels of the active layer, only the selected
 * ones where something is selected, as a {@link TracePicture}. `show` shows shapes in place of the layer without changing the
 * drawing, `compare` the layer itself for as long as it is on, and `cancel` ends that. `keep` puts the shapes shown into a
 * new layer above, as one undo step, and hides the layer they stand in for, unless they are only of a part of it.
 *
 * The shapes belong to the layer as it was read: once the drawing changes, `show` and `keep` fail. Runs in the drawing
 * engine's realm.
 */
export const traceEdit = defineDocumentEdit({
  id: 'trace',
  parse: (input: unknown) => traceCommandSchema.parse(input),
  async run(context, command): Promise<DocumentEditResult> {
    if (command.action === 'cancel') {
      context.state.set(undefined);
      context.preview.clear();
      return { changes: [] };
    }

    if (command.action === 'read') {
      const layer = editedLayer(context, { reads: true });
      if (!layer.visible) {
        throw new Error('Show the layer before making shapes of it.');
      }

      const picture = await readPicture(context, layer);
      context.state.set({ layerId: layer.id, revision: context.revision, part: isSelected(context.selection), shapes: [], tiles: new Map() } satisfies Session);
      return { changes: [], reply: picture };
    }

    const session = context.state.get() as Session | undefined;
    if (!session || session.revision !== context.revision) {
      throw new Error('The drawing changed. Make shapes of the picture again.');
    }

    const layer = editedLayer(context, { reads: true });
    switch (command.action) {
      case 'show': {
        session.shapes = command.shapes;
        session.tiles = new Map([...redrawnTiles([], command.shapes)].map(([key, draw]) => [key, draw()] as const));
        await preview(context, session, layer);
        return { changes: [] };
      }
      case 'compare':
        await (command.on ? context.preview.show([]) : preview(context, session, layer));
        return { changes: [] };
      case 'keep': {
        const { shapes, tiles, part } = session;
        if (!shapes.length) {
          throw new Error('There are no shapes to keep.');
        }

        context.state.set(undefined);
        context.preview.clear();
        const { opacity, blend, clipping } = layer;
        const added = { id: context.allocateId!(), name: `${layer.name.slice(0, 190)} shapes`, visible: true, opacity, blend, shapes, ...(clipping && { clipping }) };
        return {
          changes: [...tiles].flatMap(([key, after]) => (after ? [{ layerId: added.id, key, before: undefined, after }] : [])),
          layer: added, content: { layerId: added.id, shapes }, reply: { layerId: added.id }, ...(!part && { hides: layer.id })
        };
      }
    }
  }
});

/** A command of {@link traceEdit}. */
export type TraceCommand = z.infer<typeof traceCommandSchema>;

/**
 * What is painted on a layer: premultiplied sRGB RGBA8 pixels, row by row, the first at (`left`, `top`) of the drawing. Each
 * stands for `scale` by `scale` pixels of the drawing, one where there are not more than {@link maxTracedPixels}.
 */
export type TracePicture = { left: number; top: number; width: number; height: number; scale: number; pixels: Uint8Array };

/** The most pixels a picture is made shapes of, which take some hundred bytes each; larger ones are read more coarsely. */
export const maxTracedPixels = 2048 * 2048;

const traceCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('read') }),
  z.object({ action: z.literal('show'), shapes: z.array(vectorShapeSchema).max(maxShapes) }),
  z.object({ action: z.literal('compare'), on: z.boolean() }),
  z.object({ action: z.literal('keep') }),
  z.object({ action: z.literal('cancel') })
]);

/** What was read last and the shapes made of it, with the pixels they paint. */
type Session = {
  layerId: string; revision: number;
  /** Only a part of the layer was read. */
  part: boolean;
  shapes: readonly VectorShape[]; tiles: ReadonlyMap<string, Uint8Array | undefined>;
};

/** Shows the shapes instead of what the layer has, or over it where they are only of a part. */
async function preview(context: DocumentEditContext, { part, tiles }: Session, layer: Layer) {
  const shown = part
    ? [...tiles].map(async ([key, pixels]) => {
        const stored = layer.tiles.get(key);
        return { layerId: layer.id, key, pixels: pixels && stored ? over(pixels, await context.readTile(stored)) : pixels };
      })
    : [...new Set([...layer.tiles.keys(), ...tiles.keys()])].map((key) => ({ layerId: layer.id, key, pixels: tiles.get(key) }));
  context.preview.show(await Promise.all(shown));
}

/** Premultiplied pixels painted over others. */
function over(top: Uint8Array, bottom: Uint8Array): Uint8Array {
  const out = new Uint8Array(TILE_BYTES);
  for (let index = 0; index < TILE_BYTES; index++) {
    out[index] = top[index]! + Math.round((bottom[index]! * (255 - top[index | 3]!)) / 255);
  }

  return out;
}

async function readPicture(context: DocumentEditContext, layer: Layer): Promise<TracePicture> {
  const selected = isSelected(context.selection);
  const mask = shownMask(layer);
  /** The pixels of a tile that count, times what the selection and the mask leave of them. */
  const read = async (key: string) => {
    const pixels = await context.readTile(layer.tiles.get(key)!);
    const [tx, ty] = tileCoordinates(key);
    const limits = [
      ...(selected ? [areaCoverage(context.selection, { left: tx * TILE_SIZE, top: ty * TILE_SIZE, width: TILE_SIZE, height: TILE_SIZE })] : []),
      ...(mask ? [(await context.readCoverage(mask, key)).map((stored) => effectiveCoverage(stored, mask.inverted))] : [])
    ];
    return limits.length ? pixels.map((value, index) => limits.reduce((left, limit) => Math.round((left * limit[index >> 2]!) / 255), value)) : pixels;
  };

  let bounds: Bounds | undefined;
  for (const key of layer.tiles.keys()) {
    bounds = paintedBounds(await read(key), key, bounds);
  }

  if (!bounds) {
    throw new Error(selected ? 'Nothing is painted here on this layer.' : 'Nothing is painted on this layer.');
  }

  const { left, top } = bounds;
  const [wide, high] = [bounds.right - left, bounds.bottom - top];
  const scale = Math.ceil(Math.sqrt((wide * high) / maxTracedPixels));
  const [width, height] = [Math.ceil(wide / scale), Math.ceil(high / scale)];
  const sums = scale > 1 ? new Float32Array(width * height * 4) : undefined;
  const pixels = new Uint8Array(width * height * 4);
  for (const key of layer.tiles.keys()) {
    const own = await read(key);
    const [tx, ty] = tileCoordinates(key);
    const [x0, y0] = [tx * TILE_SIZE - left, ty * TILE_SIZE - top];
    for (let y = Math.max(0, -y0); y < Math.min(TILE_SIZE, high - y0); y++) {
      for (let x = Math.max(0, -x0); x < Math.min(TILE_SIZE, wide - x0); x++) {
        const from = (y * TILE_SIZE + x) * 4;
        const to = (Math.floor((y0 + y) / scale) * width + Math.floor((x0 + x) / scale)) * 4;
        for (let channel = 0; channel < 4; channel++) {
          if (sums) {
            sums[to + channel]! += own[from + channel]!;
          } else {
            pixels[to + channel] = own[from + channel]!;
          }
        }
      }
    }
  }

  sums?.forEach((sum, index) => {
    pixels[index] = Math.round(sum / (scale * scale));
  });
  return { left, top, width, height, scale, pixels };
}

type Bounds = { left: number; top: number; right: number; bottom: number };

/** The box around `before` and what is painted in a tile. */
function paintedBounds(pixels: Uint8Array, key: string, before: Bounds | undefined): Bounds | undefined {
  const [tx, ty] = tileCoordinates(key);
  let { left, top, right, bottom } = before ?? { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (let index = 0; index < TILE_SIZE * TILE_SIZE; index++) {
    if (pixels[index * 4 + 3]) {
      const [x, y] = [tx * TILE_SIZE + (index % TILE_SIZE), ty * TILE_SIZE + Math.floor(index / TILE_SIZE)];
      [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x + 1), Math.max(bottom, y + 1)];
    }
  }

  return left < right ? { left, top, right, bottom } : undefined;
}
