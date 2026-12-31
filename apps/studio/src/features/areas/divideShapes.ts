import type { Curve } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import type { Paint } from '@taperpaint/core/vectorPaint';
import { paintOf, placedOutline, shapeArea, type ShapePaint, type VectorShape } from '@taperpaint/core/vectorShapes';
import { areaShape } from '../shapes';
import type { Divide } from './divideHere';
import { openAreas } from './divideLines';

/**
 * The areas that the outlines of `shapes`, bottom to top, divide the drawing into; see {@link divideLines}. The line of a
 * shape counts as thin as it is without its width, and a filled one that is open as closed, as its fill is. Text has no
 * part in it. `divide` does the work.
 */
export async function divideShapes(shapes: readonly VectorShape[], gap: number, divide: Divide) {
  const owners: number[] = [];
  const lines = shapes.flatMap((shape, index) => (shape.geometry.kind === 'text' ? [] : placedOutline(shape).map(({ start, curves, closed }) => {
    owners.push(index);
    let from = start;
    const sides = curves.map(([out, into, to]): Curve => {
      const curve: Curve = [from, out, into, to];
      from = to;
      return curve;
    });
    const closes = closed || shape.fill !== undefined;
    return { closed: closes, curves: closes && (from.x !== start.x || from.y !== start.y) ? [...sides, [from, from, start, start] as const] : sides };
  })));
  const divided = openAreas(await divide(lines, gap));
  const every = Array.from({ length: divided.count }, (_, area) => area);
  const held = new Map<number, (point: Point) => boolean>();
  const covered = new Map<number, ReadonlySet<number>>();

  /** The areas that shape `index` covers. */
  function areasOf(index: number): ReadonlySet<number> {
    let own = covered.get(index);
    if (!own) {
      own = new Set(every.filter((area) => covers(index, area)));
      covered.set(index, own);
    }

    return own;
  }

  /** Whether shape `index` covers an area: with its fill, or as a hollow one that goes around it. */
  function covers(index: number, area: number): boolean {
    let holds = held.get(index);
    if (!holds) {
      holds = shapeArea(shapes[index]!);
      held.set(index, holds);
    }

    return holds(divided.inside(area));
  }

  return {
    at: divided.at,
    outline: divided.outline,
    /**
     * What fills `picked` with `fill`: a shape of its own under the lines around it, but over what covers it already, at
     * `place` among those of `layer`, which are the indices of its shapes. If the topmost shape there is such a fill of
     * just these areas, it comes back painted anew instead. Undefined for no areas.
     */
    fill(picked: ReadonlySet<number>, fill: Paint, layer: readonly number[]): { painted: VectorShape } | { added: VectorShape; place: number } | undefined {
      const added = areaShape(divided.outline(picked), { fill });
      if (!added) {
        return undefined;
      }

      const areas = [...picked];
      const over = layer.findLastIndex((index) => shapes[index]!.fill !== undefined && areas.some((area) => covers(index, area)));
      const top = shapes[layer[over]!];
      if (top && !top.stroke && same(areasOf(layer[over]!), picked)) {
        return { painted: { ...top, fill } };
      }

      const around = new Set(areas.flatMap((area) => [...divided.linesAround(area)]).map((line) => owners[line]!));
      const lowest = layer.findIndex((index) => around.has(index));
      return { added, place: Math.max(over + 1, lowest < 0 ? layer.length : lowest) };
    },
    /**
     * What is left of the shapes that cover some of `picked` once those areas are taken from them: `ids` are theirs, and
     * `shapes` the ones that are not gone. With `joins` the areas are a shape of their own over them, last in `shapes` and
     * painted as the topmost that covers the first of the areas, or as `paint` where none does.
     */
    take(picked: ReadonlySet<number>, joins: boolean, paint: ShapePaint): { ids: string[]; shapes: VectorShape[]; joined?: VectorShape } | undefined {
      const [first] = picked;
      if (first === undefined) {
        return undefined;
      }

      const touched = shapes.flatMap((shape, index) => (shape.geometry.kind !== 'text' && [...areasOf(index)].some((area) => picked.has(area)) ? [index] : []));
      const top = touched.findLast((index) => covers(index, first));
      const joined = joins ? areaShape(divided.outline(picked), top === undefined ? paint : paintOf(shapes[top]!)) : undefined;
      if (!touched.length && !joined) {
        return undefined;
      }

      const left = touched.flatMap((index) => {
        const rest = areaShape(divided.outline(new Set([...areasOf(index)].filter((area) => !picked.has(area)))), paintOf(shapes[index]!));
        return rest ? [{ ...rest, id: shapes[index]!.id }] : [];
      });
      return { ids: touched.map((index) => shapes[index]!.id), shapes: [...left, ...(joined ? [joined] : [])], ...(joined && { joined }) };
    }
  };
}

export type DividedShapes = Awaited<ReturnType<typeof divideShapes>>;

function same(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  return a.size === b.size && [...a].every((one) => b.has(one));
}
