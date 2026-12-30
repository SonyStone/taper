import type { Point } from '@taperpaint/core/camera';
import { outline, placedOutline, type Curves, type VectorGeometry, type VectorNode, type VectorShape } from '@taperpaint/core/vectorShapes';
import { fitPath } from '@taperpaint/core/pathFit';
import { loadGeometry, type Contour } from '@taperpaint/geometry';

export type { Contour };

/** What becomes of shapes that lie over each other: all of their area, the bottom one without the others, what all share, or what an odd number of them covers. */
export type Combination = (typeof combinations)[number];
export const combinations = ['unite', 'subtract', 'intersect', 'exclude'] as const;

/**
 * One shape of the areas of `shapes`, which are bottom to top. It is painted as the topmost of them, or for `subtract` as
 * the bottom one; an open line counts with the area that it would fill. Undefined where nothing is left. What computes
 * it is loaded with the first call.
 */
export async function combineShapes(shapes: readonly VectorShape[], how: Combination): Promise<VectorShape | undefined> {
  const { combine } = await loadGeometry();
  return areaShape(combine(shapes.map(placedOutline), how), shapes.at(how === 'subtract' ? 0 : -1)!);
}

/** `shape` without the area of `over`, undefined where nothing of it is left. */
export async function cutArea(shape: VectorShape, over: VectorShape): Promise<VectorShape | undefined> {
  const { combine } = await loadGeometry();
  return areaShape(combine([placedOutline(shape), placedOutline(over)], 'subtract'), shape);
}

/** The outline of all that `areas` cover together, each contours to fill by the nonzero rule; undefined for nothing. */
export async function unitedArea(areas: readonly (readonly Contour[])[]): Promise<PathGeometry | undefined> {
  const { combine } = await loadGeometry();
  const subpaths = combine(areas, 'unite').map(lineOf);
  return subpaths.length ? { kind: 'path', subpaths } : undefined;
}

/** The outline of what `geometry` fills by the even-odd rule, for shapes, which fill by the nonzero one; undefined for nothing. */
export async function evenOddArea(geometry: VectorGeometry): Promise<VectorGeometry | undefined> {
  const { combine } = await loadGeometry();
  const subpaths = combine([outline(geometry)], 'unite', 'evenodd').map(lineOf);
  return subpaths.length ? { kind: 'path', subpaths } : undefined;
}

/**
 * The outline of a line of varying width, from the contours of `strokeBand`: one path without what they have over each
 * other, with curves in place of their short straight sides.
 */
export async function bandArea(band: readonly (readonly Point[])[]): Promise<PathGeometry | undefined> {
  const { combine } = await loadGeometry();
  const contours = band.filter((points) => points.length).map(([start, ...points]): Contour => ({ start: start!, curves: points.map((point, index) => [points[index - 1] ?? start!, point, point]) }));
  const subpaths = combine([contours], 'unite').map(lineOf)
    .map(({ closed, nodes }) => ({ closed, nodes: fitPath(nodes, bandTolerance, true) })).filter(({ nodes }) => nodes.length > 1);
  return subpaths.length ? { kind: 'path', subpaths } : undefined;
}

type PathGeometry = Extract<VectorGeometry, { kind: 'path' }>;

/** How far the outline of a line may lie from its contours, in pixels: as much as those from the line. */
const bandTolerance = 0.15;

/** `areas` as one new path with the paint of another shape; undefined for none. */
export function areaShape(areas: readonly Contour[], { fill, stroke, opacity, soft }: Pick<VectorShape, 'fill' | 'stroke' | 'opacity' | 'soft'>): VectorShape | undefined {
  const subpaths = areas.map(lineOf);
  return subpaths.length
    ? {
        ...areaPath({ kind: 'path', subpaths }), id: crypto.randomUUID(), ...(fill && { fill }), ...(stroke && { stroke }),
        ...(opacity !== undefined && { opacity }), ...(soft !== undefined && { soft })
      }
    : undefined;
}

/** A path that lies on the drawing as one whose own space starts at its upper left corner. */
export function areaPath({ subpaths }: PathGeometry): Pick<VectorShape, 'geometry' | 'matrix'> {
  const [x, y] = [
    subpaths.reduce((least, { nodes }) => nodes.reduce((least, node) => Math.min(least, node.x), least), Infinity),
    subpaths.reduce((least, { nodes }) => nodes.reduce((least, node) => Math.min(least, node.y), least), Infinity)
  ];
  const local = (point: Point): Point => ({ x: point.x - x, y: point.y - y });
  return {
    matrix: [1, 0, 0, 1, x, y],
    geometry: {
      kind: 'path',
      subpaths: subpaths.map(({ closed, nodes }) => ({
        closed,
        nodes: nodes.map((node) => ({ ...node, ...local(node), ...(node.in && { in: local(node.in) }), ...(node.out && { out: local(node.out) }) }))
      }))
    }
  };
}

/** `contour` as a closed line of points. */
export function lineOf({ start, curves }: Contour): { closed: true; nodes: VectorNode[] } {
  // The last curve ends at the first point.
  const nodes = [start, ...curves.slice(0, -1).map(([, , end]) => end)];
  return {
    closed: true, nodes: withSmooth(nodes.map((node, index): VectorNode => {
      const [[, into], [out]] = [curves.at(index - 1)!, curves[index]!];
      return { ...node, ...(!samePlace(into, node) && { in: into }), ...(!samePlace(out, node) && { out }) };
    }), true)
  };
}

/** `contour` as a line of points that ends where its curves do. */
export function openLineOf({ start, curves }: Contour): { closed: false; nodes: VectorNode[] } {
  const nodes = [start, ...curves.map(([, , end]) => end)];
  return {
    closed: false, nodes: withSmooth(nodes.map((node, index): VectorNode => {
      const [into, out] = [curves[index - 1]?.[1], curves[index]?.[0]];
      return { ...node, ...(into && !samePlace(into, node) && { in: into }), ...(out && !samePlace(out, node) && { out }) };
    }), false)
  };
}

/** The points of a line, those that it goes through without a bend marked as `smooth`. */
export function withSmooth(nodes: readonly VectorNode[], closed: boolean): VectorNode[] {
  return nodes.map((node, index) => {
    const [previous, next] = [nodes[index - 1] ?? (closed ? nodes.at(-1) : undefined), nodes[index + 1] ?? (closed ? nodes[0] : undefined)];
    return previous && next && goesOn(node.in ?? previous.out ?? previous, node, node.out ?? next.in ?? next) ? { ...node, smooth: true } : node;
  });
}

/** Whether a line from `before` over `at` to `after` has no bend. */
function goesOn(before: Point, at: Point, after: Point): boolean {
  const [a, b] = [{ x: at.x - before.x, y: at.y - before.y }, { x: after.x - at.x, y: after.y - at.y }];
  const lengths = Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y);
  return a.x * b.x + a.y * b.y > 0 && Math.abs(a.x * b.y - a.y * b.x) <= lengths * 1e-4;
}

function samePlace(a: Point, b: Point) {
  return a.x === b.x && a.y === b.y;
}
