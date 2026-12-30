import { curvePoint } from '@taperpaint/core/bezier';
import type { Point } from '@taperpaint/core/camera';
import { isGradient, movedPaint, type Paint } from '@taperpaint/core/vectorPaint';
import { applyMatrix, geometryBox, invertMatrix, outlineBounds, type ShapeMatrix, type VectorShape } from '@taperpaint/core/vectorShapes';
import { alongCurve } from '@taperpaint/core/vectorWidths';
import { curveCount, evenCurve, openLine, type PathLine } from '../pen';
import { remakeLine } from '../reshape';
import { outlined } from '../shapes';
import { fromAffine, warpDocumentPoint, warpFromMatrix, type TransformBounds, type Warp } from '../transform';

/** What each of some shapes is bent into, to be put in its place. */
export type BentParts = { id: string; shapes: VectorShape[] }[];

/**
 * Gets `shapes` ready to be bent by a grid over the box `around` them. Boxes and circles become paths, and letters a path
 * each; text on a line stays text and has its line bent. Lines stay as wide as they are, and gradients go along with
 * the middle of their shape. Undefined where the box has no size.
 */
export async function createBender(shapes: readonly VectorShape[], around: VectorShape): Promise<Bender | undefined> {
  const { matrix } = around;
  const back = invertMatrix(matrix);
  const box = roomyBox(geometryBox(around.geometry));
  if (!back || !box) {
    return undefined;
  }

  const size = Math.max(box.right - box.left, box.bottom - box.top) * Math.hypot(matrix[0], matrix[1]);
  const parts = await Promise.all(shapes.map(async (shape) => {
    const own = openLine(shape) ? [shape] : await outlined(shape, 'letters');
    return { id: shape.id, pieces: own.map((piece) => pieceOf(piece, size / sampleSteps)) };
  }));
  const start = warpFromMatrix(box, fromAffine(matrix));
  return {
    warp: start,
    bend(warp, tolerance, rough = false) {
      if (warp === start) {
        return shapes.map((shape) => ({ id: shape.id, shapes: [shape] }));
      }

      const to = (point: Point) => warpDocumentPoint(box, warp, applyMatrix(back, point));
      return parts.map(({ id, pieces }) => ({ id, shapes: pieces.map((piece) => bentPiece(piece, to, size * smallStep, tolerance, rough)) }));
    }
  };
}

export type Bender = {
  /** The grid that leaves the shapes as they are. */
  warp: Warp;
  /** The shapes as `warp` bends them, with as few points as follow it within `tolerance`, pixels of the drawing; `rough` ones have more, sooner. */
  bend(warp: Warp, tolerance: number, rough?: boolean): BentParts;
};

type Piece = { shape: VectorShape; lines: readonly PathLine[]; samples: Point[][][]; close: (lines: readonly PathLine[]) => VectorShape; middle: Point };

function pieceOf(shape: VectorShape, step: number): Piece {
  const { left, top, right, bottom } = outlineBounds(shape);
  const path = openLine(shape);
  const lines = path?.lines ?? [];
  return {
    shape, lines, close: path?.close ?? (() => shape), middle: { x: (left + right) / 2, y: (top + bottom) / 2 },
    samples: lines.map((line) => Array.from({ length: curveCount(line) }, (_, index) => {
      const curve = evenCurve(line, index);
      const length = curve.slice(1).reduce((sum, point, at) => sum + Math.hypot(point.x - curve[at]!.x, point.y - curve[at]!.y), 0);
      const steps = Math.min(200, Math.max(8, Math.ceil(length / step)));
      return Array.from({ length: steps + 1 }, (_, place) => curvePoint(curve, place / steps));
    }))
  };
}

function bentPiece({ shape, lines, samples, close, middle }: Piece, to: (point: Point) => Point, small: number, tolerance: number, rough: boolean): VectorShape {
  const bent = close(lines.map((line, index) => {
    const curves = samples[index]!;
    if (!curves.length) {
      return { ...line, nodes: line.nodes.map((node) => ({ ...node, ...to(node) })) };
    }

    return remakeLine({
      line, rough, goes: curves.map(() => true), isBend: (at) => !line.nodes[at]!.smooth,
      curves: curves.map((points) => points.map(to)),
      along(curve, end) {
        const own = evenCurve(line, curve);
        const [at, way] = [curvePoint(own, end), alongCurve(own, end)];
        const sign = end ? -1 : 1;
        const [a, b] = [to(at), to({ x: at.x + way.x * small * sign, y: at.y + way.y * small * sign })];
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        return length ? { x: (b.x - a.x) / length, y: (b.y - a.y) / length } : { x: way.x * sign, y: way.y * sign };
      },
      node(at) {
        const { in: _, out: __, ...own } = line.nodes[at]!;
        return { ...own, ...to(own) };
      }
    }, tolerance);
  }));
  if (!isGradient(shape.fill) && !isGradient(shape.stroke?.color)) {
    return bent;
  }

  // How the bend moves, turns and stretches what is in the middle of the shape.
  const [at, right, down] = [to(middle), to({ x: middle.x + small, y: middle.y }), to({ x: middle.x, y: middle.y + small })];
  const [a, b, c, d] = [(right.x - at.x) / small, (right.y - at.y) / small, (down.x - at.x) / small, (down.y - at.y) / small];
  const by: ShapeMatrix = [a, b, c, d, at.x - a * middle.x - c * middle.y, at.y - b * middle.x - d * middle.y];
  const along = (paint: Paint) => (isGradient(paint) ? movedPaint(paint, by) : paint);
  return {
    ...bent, ...(bent.fill !== undefined && { fill: along(bent.fill) }), ...(bent.stroke && { stroke: { ...bent.stroke, color: along(bent.stroke.color) } })
  };
}

/** `box` with room for points on both sides of a straight line, which has a box without a height. */
function roomyBox({ left, top, right, bottom }: TransformBounds): TransformBounds | undefined {
  const least = Math.max(right - left, bottom - top) / 4;
  const [x, y] = [Math.max(0, least - (right - left)) / 2, Math.max(0, least - (bottom - top)) / 2];
  return least > 0 ? { left: left - x, top: top - y, right: right + x, bottom: bottom + y } : undefined;
}

/** Points along a curve as long as the box around all shapes. */
const sampleSteps = 64;
/** The step that tells which way the bend turns things, as a share of the box. */
const smallStep = 1e-5;
