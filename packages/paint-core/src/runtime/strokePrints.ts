import { brushRgb, TILE_SIZE } from '../brush';
import { brushStrokeRenderer } from '../composition/brushStrokeRenderer';
import type { BrushStroke } from '../lineStrokes';
import { movedPrints, printOf, type Print } from '../strokePrint';
import { TILE_BYTES, unpackTile, type TileData } from '../tilePixels';
import { printLook } from '../vectorBrush';
import type { VectorShape } from '../vectorShapes';
import { contacts, reachOf, type Fold, type StrokeLayerRuntime } from './strokeLayerService';

/**
 * What is known of single strokes, those used last at the end: the prints of one on the tiles it reaches, or for one that
 * paints by what lies under it what these tiles held once it was painted.
 */
export type StrokePrints = { strokes: Map<VectorShape, { tiles: ReadonlyMap<string, Print>; left?: ReadonlyMap<string, Fold>; bytes: number }>; bytes: number };

export const createStrokePrints = (): StrokePrints => ({ strokes: new Map(), bytes: 0 });

/**
 * What `stroke` paints by itself on each tile it marks, for one that has a `printLook`. Its brush goes along it once, and
 * again only after many others needed the room. With `lod` it goes as fast as for a view that much smaller, for a stroke
 * that is only shown.
 */
export async function printsOf(runtime: StrokeLayerRuntime, stroke: BrushStroke, lod = 0): Promise<ReadonlyMap<string, Print>> {
  const { prints } = runtime.strokeLayers;
  let tiles = prints.strokes.get(stroke)?.tiles;
  if (!tiles) {
    tiles = await printed(runtime, stroke, lod);
    keep(runtime, stroke, { tiles, bytes: [...tiles.values()].reduce((sum, { pixels }) => sum + pixels.length, 0) });
  } else {
    keep(runtime, stroke, prints.strokes.get(stroke)!);
  }

  return tiles;
}

/** What tiles held after `stroke` was painted, which has no print, where that is known. It is right only with the same strokes under it. */
export function leftBy(runtime: StrokeLayerRuntime, stroke: VectorShape): ReadonlyMap<string, Fold> | undefined {
  return runtime.strokeLayers.prints.strokes.get(stroke)?.left;
}

/** Keeps what the tiles `left` hold now that `stroke` was painted, beside others that are known. */
export function keepLeft(runtime: StrokeLayerRuntime, stroke: VectorShape, left: ReadonlyMap<string, Fold>) {
  const all = new Map([...leftBy(runtime, stroke) ?? [], ...left]);
  const bytes = [...all.values()].reduce((sum, { pixels }) => sum + (pixels?.byteLength ?? 0), 0);
  keep(runtime, stroke, { tiles: new Map(), left: all, bytes });
}

function keep(runtime: StrokeLayerRuntime, stroke: VectorShape, own: { tiles: ReadonlyMap<string, Print>; left?: ReadonlyMap<string, Fold>; bytes: number }) {
  const { prints } = runtime.strokeLayers;
  forgetPrints(runtime, stroke);
  prints.bytes += own.bytes;
  prints.strokes.set(stroke, own);
  for (const oldest of prints.strokes.keys()) {
    if (prints.bytes <= mostBytes || oldest === stroke) {
      break;
    }

    forgetPrints(runtime, oldest);
  }
}

/**
 * Has `moved`, which is the stroke `from` but for where it lies, printed as that one is, by whole pixels, for a stroke that
 * is only shown. The grain of a brush would stay where it is on the drawing; here it comes along.
 */
export function movePrints(runtime: StrokeLayerRuntime, from: ReadonlyMap<string, Print>, moved: VectorShape, dx: number, dy: number) {
  const tiles = movedPrints(from, dx, dy);
  keep(runtime, moved, { tiles, bytes: [...tiles.values()].reduce((sum, { pixels }) => sum + pixels.length, 0) });
  return new Set(tiles.keys());
}

export function hasPrints({ strokeLayers: { prints } }: StrokeLayerRuntime, stroke: VectorShape): boolean {
  return prints.strokes.has(stroke);
}

/** Lets go of what is known of a stroke that will not be painted again, as one of a drag. */
export function forgetPrints({ strokeLayers: { prints } }: StrokeLayerRuntime, stroke: VectorShape) {
  prints.bytes -= prints.strokes.get(stroke)?.bytes ?? 0;
  prints.strokes.delete(stroke);
}

/** Room for several hundred strokes. */
const mostBytes = 192 * 1024 * 1024;

async function printed(runtime: StrokeLayerRuntime, stroke: BrushStroke, lod: number): Promise<Map<string, Print>> {
  const renderer = runtime.frame.renderer!;
  const { marks } = await reachOf(runtime, stroke);
  const { erases } = printLook(stroke.stroke.brush)!;
  // An eraser shows what it does only on something to erase.
  const layer = {
    id: 'print', name: '', visible: true, opacity: 1, blend: 'normal' as const,
    tiles: new Map<string, TileData>(erases ? [...marks].map((key) => [key, opaque]) : [])
  };
  const touched = new Set<string>();
  try {
    await contacts(runtime, stroke, {
      ...brushStrokeRenderer(renderer),
      async finish() {
        for (const { key, after } of await renderer.finish()) {
          touched.add(key);
          if (after) {
            layer.tiles.set(key, after);
          } else {
            layer.tiles.delete(key);
          }
        }

        return [];
      }
    }, { layer, lod });
  } finally {
    renderer.releaseLayer(layer.id);
  }

  const color = brushRgb(stroke.stroke.color).map((channel) => Math.round(channel * 255)) as [number, number, number];
  return new Map([...touched].flatMap((key) => {
    const pixels = layer.tiles.get(key);
    const print = pixels || erases ? printOf(pixels ? unpackTile(pixels as Uint8Array) : clear, color, erases) : undefined;
    return print ? [[key, print] as const] : [];
  }));
}

/** A tile of paint that hides all, which strokes can erase from. */
const opaque = new Uint8Array(TILE_BYTES).fill(255);
const clear = new Uint8Array(TILE_SIZE * TILE_SIZE * 4);
