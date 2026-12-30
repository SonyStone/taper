import type { Point } from '@taperpaint/core/camera';
import { multiplyMatrix, outlineBounds, type TextGeometry, type VectorShape } from '@taperpaint/core/vectorShapes';
import { alignShares, flippedText, lineRuler, textCourse, withinLine, type TextLineShape } from '@taperpaint/core/vectorTextLine';
import { openPath } from '../pen';
import type { TextShape } from './writtenText';

/** A line for text and where its space lies on the drawing. */
export type LinePlace = { line: TextLineShape; matrix: VectorShape['matrix'] };

/**
 * The line of `shape` for text to stand on, which is a copy: neither changes with the other. Text begins at the place
 * nearest to `at`, a point or, for one that is held by `align`, where that side of the shape is; a closed shape has the
 * middle on its top. It stands outside of a closed line and reads from left to right along an open one, on the edge of
 * the shape's own line. Undefined for text and for what has no length.
 */
export function lineOf(shape: VectorShape, at: Point | TextGeometry['align']): LinePlace | undefined {
  const lines = (openPath(shape)?.lines ?? []).map(({ closed, nodes }) => ({ closed, nodes, ruler: lineRuler({ closed, nodes }) }))
    .filter(({ ruler }) => ruler.whole > 0);
  const places = lines.map((line) => {
    const held = typeof at === 'string' ? heldPlace(shape, line.closed, line.ruler, at) : line.ruler.nearest(at);
    return { ...line, ...held };
  });
  const [first, ...others] = places;
  if (!first) {
    return undefined;
  }

  const { closed, nodes, ruler, length } = others.reduce((best, other) => (other.distance < best.distance ? other : best), first);
  const [{ x, y }] = nodes as [Point];
  const moved = (point: Point) => ({ x: point.x - x, y: point.y - y });
  const lift = (shape.stroke?.width ?? 0) / 2;
  return {
    matrix: [1, 0, 0, 1, x, y],
    line: {
      closed, at: withinLine({ closed }, length / ruler.whole),
      nodes: nodes.map((node) => ({ ...node, ...moved(node), ...(node.in && { in: moved(node.in) }), ...(node.out && { out: moved(node.out) }) })),
      ...((closed ? !goesClockwise(ruler) : ruler.at(ruler.whole).point.x < ruler.at(0).point.x) && { flipped: true }),
      ...(lift && { lift })
    }
  };
}

/** What a line under text can be changed in. */
export type LinePatch = { flipped?: boolean | undefined; lift?: number | undefined };

/** `shape` with its line changed; the same for text without one. */
export function withLine(shape: TextShape, { flipped, lift }: LinePatch): TextShape {
  const { line } = shape.geometry;
  if (!line) {
    return shape;
  }

  const geometry = flipped === undefined || flipped === !!line.flipped ? shape.geometry : flippedText(shape.geometry);
  return { ...shape, geometry: lift === undefined ? geometry : { ...geometry, line: { ...geometry.line!, lift } } };
}

/** `shape` straight again, held where it was held on its line. */
export function withoutLine(shape: TextShape): TextShape {
  const { line, ...geometry } = shape.geometry;
  if (!line) {
    return shape;
  }

  const held = { x: geometry.width * alignShares[geometry.align], y: geometry.typeset!.baseline * geometry.size };
  const at = textCourse(shape.geometry).place(held);
  return {
    ...shape,
    geometry: { ...geometry, letters: geometry.letters.map(([index, x, y]) => [index, x, y]) },
    matrix: multiplyMatrix(shape.matrix, [1, 0, 0, 1, at.x - held.x, at.y - held.y])
  };
}

/** Where text that `align` holds goes on a line that nothing was pointed at on. */
function heldPlace(shape: VectorShape, closed: boolean, ruler: ReturnType<typeof lineRuler>, align: TextGeometry['align']) {
  if (!closed) {
    const share = alignShares[align];
    const against = ruler.at(ruler.whole).point.x < ruler.at(0).point.x;
    return { length: ruler.whole * (against ? 1 - share : share), distance: 0 };
  }

  const { left, top, right, bottom } = outlineBounds(shape);
  const middle = { x: (left + right) / 2, y: (top + bottom) / 2 };
  return ruler.nearest({ left: { x: left, y: middle.y }, center: { x: middle.x, y: top }, right: { x: right, y: middle.y } }[align]);
}

/** Whether a closed line goes round clockwise, as the drawing shows it. */
function goesClockwise({ whole, at }: ReturnType<typeof lineRuler>): boolean {
  const points = Array.from({ length: roundSteps }, (_, step) => at((whole * step) / roundSteps).point);
  return points.reduce((area, { x, y }, index) => {
    const next = points[(index + 1) % roundSteps]!;
    return area + x * next.y - next.x * y;
  }, 0) > 0;
}

const roundSteps = 64;
