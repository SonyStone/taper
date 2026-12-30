import { maxShapes, vectorShapeSchema, type VectorShape } from '@taperpaint/core/vectorShapes';
import type { TracedShape } from '@taperpaint/geometry';
import { areaPath, lineOf, openLineOf } from '../shapes';
import type { TracePicture } from './traceEdit';

/** `traced`, found in `picture`, as shapes that lie where it does; undefined if they are more than a layer has room for. */
export function traceShapes(traced: readonly TracedShape[], { left, top, scale }: Pick<TracePicture, 'left' | 'top' | 'scale'>): VectorShape[] | undefined {
  if (traced.length > maxShapes) {
    return undefined;
  }

  const placed = ({ x, y }: { x: number; y: number }) => ({ x: left + x * scale, y: top + y * scale });
  const shapes = traced.map(({ color, opacity, width, lines }): VectorShape => {
    const path = areaPath({
      kind: 'path',
      subpaths: lines.map(({ closed, start, curves }) => {
        const contour = { start: placed(start), curves: curves.map(([out, into, end]) => [placed(out), placed(into), placed(end)] as const) };
        return closed ? lineOf(contour) : openLineOf(contour);
      })
    });
    if (path.geometry.kind === 'path') {
      path.geometry.subpaths.forEach((subpath, index) => {
        const { widths } = lines[index]!;
        if (widths.length) {
          subpath.widths = widths.map(({ at, share }) => ({ at, left: share, right: share }));
        }
      });
    }

    return {
      ...path, id: crypto.randomUUID(), ...(width ? { stroke: { color, width: width * scale } } : { fill: color }), ...(opacity < 1 && { opacity })
    };
  });
  // One edge of a noisy picture may have more points than a line has room for.
  return shapes.every((shape) => vectorShapeSchema.safeParse(shape).success) ? shapes : undefined;
}
