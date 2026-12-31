import { z } from 'zod';
import { TILE_SIZE } from './brush';
import { coverageTile, MASK_TILE_PIXELS, type LayerMask } from './layerMask';
import type { DocumentRect } from './layersInView';
import type { TileData } from './tilePixels';

const coordinate = z.int().min(-1e9).max(1e9);
const side = z.int().min(1).max(1e6);
const channel = z.int().min(0).max(255);

/** What makes a folder a frame; see {@link LayerFrame}. */
export const layerFrameSchema = z.object({
  left: coordinate,
  top: coordinate,
  width: side,
  height: side,
  /** Whether what is inside shows only within the rectangle. What it hides stays in the layers and can be painted. */
  clips: z.boolean(),
  /** The frame holds a picture opened to be drawn over. */
  picture: z.literal(true).optional(),
  /** The Photoshop document of the drawing was opened in the frame, its canvas's top-left corner here. */
  psdCorner: z.object({ left: coordinate, top: coordinate }).optional(),
  /** It is an artboard of that document, and is saved as one. */
  artboard: z.literal(true).optional(),
  /**
   * The sRGB color of its paper, which lies opaque under everything in the frame: no layer, so that nothing paints on it,
   * and nothing that the frame's opacity, blending, mask or effects change.
   */
  background: z.tuple([channel, channel, channel]).optional()
});

/**
 * A rectangle of the drawing, in whole document pixels, that a folder has: the folder is then a frame, like an artboard,
 * and its layers are the frame's. A frame may be in a folder but not in another frame.
 */
export type LayerFrame = z.infer<typeof layerFrameSchema>;

/** A drawing holds at most this many frames, beside its other folders. */
export const MAX_FRAMES = 256;

/** The most tiles a frame that clips, or has a background, may touch. */
export const MAX_CLIP_TILES = 65_536;

/** What the functions here read of a node: a document node, a saved one or one of the UI state's. */
type FrameNode = { id: string; parentId?: string; name?: string; frame?: LayerFrame };

/** The frame node `id` is in, which is the node itself for a frame; none outside of frames. */
export function enclosingFrame<T extends FrameNode>(
  nodes: readonly T[],
  id: string | undefined
): (T & { frame: LayerFrame }) | undefined {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (let node = byId.get(id ?? ''); node; node = byId.get(node.parentId ?? '')) {
    if (node.frame) {
      return node as T & { frame: LayerFrame };
    }
  }

  return undefined;
}

/** What is inside frame `id` of `nodes`, in canonical order, as a tree of its own. */
export function frameContents<T extends FrameNode>(nodes: readonly T[], id: string): T[] {
  const inside = new Set([id]);
  const contents: T[] = [];
  // A folder comes after its contents, so it is seen first from the end.
  for (const node of [...nodes].reverse()) {
    if (node.parentId === undefined || !inside.has(node.parentId)) {
      continue;
    }

    inside.add(node.id);
    if (node.parentId === id) {
      const { parentId: _parentId, ...top } = node;
      contents.push(top as T);
    } else {
      contents.push(node);
    }
  }

  return contents.reverse();
}

/** Throws, naming the problem, for frames of `nodes`, a valid tree, that a drawing cannot hold. */
export function checkFrames(nodes: readonly FrameNode[]) {
  const frames = nodes.filter((node) => node.frame);
  if (frames.length > MAX_FRAMES) {
    throw new Error(`A drawing can contain at most ${MAX_FRAMES} frames.`);
  }

  for (const node of frames) {
    if (enclosingFrame(nodes, node.parentId)) {
      throw new Error('A frame cannot be inside another frame.');
    }

    if ((node.frame!.clips || node.frame!.background) && clipTiles(node.frame!) > MAX_CLIP_TILES) {
      throw new Error('This frame is too large to hide what is outside of it, or to have a background.');
    }
  }
}

/**
 * The mask that hides what frame `frame` clips: full coverage inside the rectangle and none outside. It is derived and
 * never saved; frames with the same rectangle have masks with the same id, and one frame object always the same mask.
 */
export function frameClip(frame: LayerFrame | undefined): LayerMask | undefined {
  if (!frame?.clips) {
    return undefined;
  }

  let clip = clips.get(frame);
  if (!clip) {
    const { left, top, width, height } = frame;
    clip = {
      id: `frame:${left},${top},${width},${height}`,
      outside: 0,
      enabled: true,
      linked: true,
      inverted: false,
      tiles: rectTiles(frame, (rows) => {
        const coverage = new Uint8Array(MASK_TILE_PIXELS);
        for (const [from, to] of rows) {
          coverage.fill(255, from, to);
        }

        return coverageTile(coverage, 0)!;
      }),
      rect: { left, top, width, height }
    };
    clips.set(frame, clip);
  }

  return clip;
}

/**
 * The tiles of the background of `frame`, premultiplied RGBA like those of a layer; undefined for one without. They are
 * derived and never saved, and always the same for one frame object.
 */
export function frameBackground(frame: LayerFrame | undefined): ReadonlyMap<string, TileData> | undefined {
  if (!frame?.background) {
    return undefined;
  }

  let tiles = backgrounds.get(frame);
  if (!tiles) {
    const color = Uint8Array.of(...frame.background, 255);
    tiles = rectTiles(frame, (rows) => {
      const pixels = new Uint8Array(TILE_SIZE * TILE_SIZE * 4);
      for (const [from, to] of rows) {
        for (let index = from; index < to; index++) {
          pixels.set(color, index * 4);
        }
      }

      return pixels;
    });
    backgrounds.set(frame, tiles);
  }

  return tiles;
}

/** `Frame N` with the smallest N that no frame of `nodes` is named with. */
export function nextFrameName(nodes: readonly FrameNode[]) {
  const names = new Set(nodes.flatMap((node) => (node.frame ? [node.name] : [])));
  let index = 1;
  while (names.has(`Frame ${index}`)) {
    index++;
  }

  return `Frame ${index}`;
}

const clips = new WeakMap<LayerFrame, LayerMask>();
const backgrounds = new WeakMap<LayerFrame, ReadonlyMap<string, TileData>>();

function clipTiles({ left, top, width, height }: DocumentRect) {
  const columns = Math.floor((left + width - 1) / TILE_SIZE) - Math.floor(left / TILE_SIZE) + 1;
  const rows = Math.floor((top + height - 1) / TILE_SIZE) - Math.floor(top / TILE_SIZE) + 1;
  return columns * rows;
}

/** Tiles of a rectangle, which `make` makes of the pixels it covers, row by row. Tiles covered alike share one version. */
function rectTiles({ left, top, width, height }: DocumentRect, make: (rows: (readonly [from: number, to: number])[]) => TileData): Map<string, TileData> {
  const tiles = new Map<string, TileData>();
  const versions = new Map<string, TileData>();
  for (let ty = Math.floor(top / TILE_SIZE); ty * TILE_SIZE < top + height; ty++) {
    const y0 = Math.max(0, top - ty * TILE_SIZE);
    const y1 = Math.min(TILE_SIZE, top + height - ty * TILE_SIZE);
    for (let tx = Math.floor(left / TILE_SIZE); tx * TILE_SIZE < left + width; tx++) {
      const x0 = Math.max(0, left - tx * TILE_SIZE);
      const x1 = Math.min(TILE_SIZE, left + width - tx * TILE_SIZE);
      const part = `${x0},${x1},${y0},${y1}`;
      let version = versions.get(part);
      if (!version) {
        version = make(Array.from({ length: y1 - y0 }, (_, row) => [(y0 + row) * TILE_SIZE + x0, (y0 + row) * TILE_SIZE + x1] as const));
        versions.set(part, version);
      }

      tiles.set(`${tx},${ty}`, version);
    }
  }

  return tiles;
}
