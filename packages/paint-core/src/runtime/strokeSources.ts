import type { BrushStroke } from '../lineStrokes';
import { printLook } from '../vectorBrush';
import type { VectorShape } from '../vectorShapes';
import { brushStroke, reachOf, type StrokeLayerRuntime } from './strokeLayerService';
import { hasPrints, leftBy } from './strokePrints';

/** Tells what the strokes of a layer that paint by what lies under them take in; see {@link createSources}. */
export type Sources = {
  /** The strokes that `stroke` takes paint from, straight or through others, and itself, bottom to top. */
  of: (stroke: VectorShape) => Promise<readonly VectorShape[]>;
  /** The strokes that what the tiles `keys` hold comes from, bottom to top. */
  under: (keys: Iterable<string>) => Promise<readonly VectorShape[]>;
};

/** For the layer that holds `strokes`, which are looked through once for as long as they are one list. */
export function createSources(runtime: StrokeLayerRuntime, strokes: readonly VectorShape[]): Sources {
  const { sources } = runtime.strokeLayers;
  let own = sources.get(strokes);
  if (!own) {
    sources.set(strokes, own = lookThrough(runtime, strokes));
  }

  return own;
}

function lookThrough(runtime: StrokeLayerRuntime, strokes: readonly VectorShape[]): Sources {
  const known = new Map<VectorShape, Promise<readonly VectorShape[]>>();
  const places = new Map(strokes.map((stroke, index) => [stroke, index]));
  return {
    of(stroke) {
      let own = known.get(stroke);
      if (!own) {
        own = (async () => {
          const { marks, reads = [] } = await reachOf(runtime, stroke);
          return [...await below(places.get(stroke)!, new Set([...marks, ...reads])), stroke];
        })();
        known.set(stroke, own);
      }

      return own;
    },
    under: (keys) => below(strokes.length, new Set(keys))
  };

  /** Those of the first `end` strokes that come into the tiles `wanted`, which grow by all that these take in. */
  async function below(end: number, wanted: Set<string>) {
    const { reach } = runtime.strokeLayers;
    const found: VectorShape[] = [];
    for (let index = end - 1; index >= 0; index--) {
      const stroke = strokes[index]!;
      const { marks, reads = [] } = reach.get(stroke) ?? await reachOf(runtime, stroke);
      if (meets(marks, wanted)) {
        found.push(stroke);
        if (!printLook(brushStroke(stroke).stroke.brush)) {
          marks.forEach((key) => wanted.add(key));
          reads.forEach((key) => wanted.add(key));
        }
      }
    }

    return found.reverse();
  }
}

function meets(a: ReadonlySet<string>, b: ReadonlySet<string>) {
  for (const key of a) {
    if (b.has(key)) {
      return true;
    }
  }

  return false;
}

export function sameStrokes(a: readonly VectorShape[], b: readonly VectorShape[]) {
  return a.length === b.length && a.every((stroke, index) => stroke === b[index]);
}

/**
 * The strokes whose brush has to go along them before the tiles `keys` can be painted in full, bottom to top, or no more
 * than the first of them that is `enough`.
 */
export async function unknownStrokes(
  runtime: StrokeLayerRuntime, strokes: readonly BrushStroke[], keys: Iterable<string>, enough: (stroke: BrushStroke) => boolean = () => false
): Promise<BrushStroke[]> {
  const sources = createSources(runtime, strokes);
  const unknown: BrushStroke[] = [];
  for (const shape of await sources.under(keys)) {
    const stroke = brushStroke(shape);
    if (unknown.length && enough(unknown.at(-1)!)) {
      break;
    }

    if (printLook(stroke.stroke.brush)) {
      if (!hasPrints(runtime, stroke)) {
        unknown.push(stroke);
      }

      continue;
    }

    const left = leftBy(runtime, stroke);
    const own = await sources.of(stroke);
    const { marks } = await reachOf(runtime, stroke);
    if (![...marks].every((key) => { const from = left?.get(key)?.sources; return from && sameStrokes(from, own); })) {
      unknown.push(stroke);
    }
  }

  return unknown;
}
