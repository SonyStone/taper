import type { Point } from '@taperpaint/core/camera';
import { outline, placedOutline, type Curves, type VectorGeometry, type VectorNode, type VectorShape } from '@taperpaint/core/vectorShapes';
import { fitPath } from '@taperpaint/core/pathFit';
import type { Path } from 'path-bool';

/** What becomes of shapes that lie over each other: all of their area, the bottom one without the others, what all share, or what only one covers. */
export type Combination = (typeof combinations)[number];
export const combinations = ['unite', 'subtract', 'intersect', 'exclude'] as const;

/**
 * One shape of the areas of `shapes`, which are bottom to top. It is painted as the topmost of them, or for `subtract` as
 * the bottom one; an open line counts with the area that it would fill. Undefined where nothing is left. What computes
 * it is loaded with the first call.
 */
export async function combineShapes(shapes: readonly VectorShape[], how: Combination): Promise<VectorShape | undefined> {
  const { FillRule, PathBoolean, PathBooleanOperation } = await import('path-bool');
  const operation = {
    unite: PathBooleanOperation.Union, subtract: PathBooleanOperation.Difference,
    intersect: PathBooleanOperation.Intersection, exclude: PathBooleanOperation.Exclusion
  }[how];
  const areas = shapes.map((shape) => ({ path: areaOf(placedOutline(shape)), fillRule: FillRule.NonZero }));
  return shapeOf(new PathBoolean(areas).get(operation), shapes.at(how === 'subtract' ? 0 : -1)!);
}

/** The outline of what `geometry` fills by the even-odd rule, for shapes, which fill by the nonzero one; undefined for nothing. */
export async function evenOddArea(geometry: VectorGeometry): Promise<VectorGeometry | undefined> {
  const { FillRule, PathBoolean, PathBooleanOperation } = await import('path-bool');
  const areas = new PathBoolean([{ path: areaOf(outline(geometry)), fillRule: FillRule.EvenOdd }]).get(PathBooleanOperation.Union);
  const subpaths = areas.flatMap(contours).map((nodes) => ({ closed: true, nodes }));
  return subpaths.length ? { kind: 'path', subpaths } : undefined;
}

/**
 * The outline of a line of varying width, from the contours of `strokeBand`: one path without what they have over each
 * other, with curves in place of their short straight sides.
 */
export async function bandArea(band: readonly (readonly Point[])[]): Promise<VectorGeometry | undefined> {
  const { FillRule, PathBoolean, PathBooleanOperation } = await import('path-bool');
  const path = band.flatMap((points): Path => points.flatMap((point, index): Path => {
    const next = points[(index + 1) % points.length]!;
    return samePlace(point, next) ? [] : [['L', pair(point), pair(next)]];
  }));
  const areas = new PathBoolean([{ path, fillRule: FillRule.NonZero }]).get(PathBooleanOperation.Union);
  const subpaths = areas.flatMap(contours).map((nodes) => ({ closed: true, nodes: fitPath(nodes, bandTolerance, true) })).filter(({ nodes }) => nodes.length > 1);
  return subpaths.length ? { kind: 'path', subpaths } : undefined;
}

/** How far the outline of a line may lie from its contours, in pixels: as much as those from the line. */
const bandTolerance = 0.15;

/** `outlines` as closed curves. */
function areaOf(outlines: readonly Curves[]): Path {
  return outlines.flatMap(({ start, curves }) => {
    const path: Path = [];
    let from = start;
    for (const [out, into, to] of [...curves, [curves.at(-1)?.[2] ?? start, start, start] as const]) {
      if (samePlace(from, out) && samePlace(into, to)) {
        if (!samePlace(from, to)) {
          path.push(['L', pair(from), pair(to)]);
        }
      } else {
        path.push(['C', pair(from), pair(out), pair(into), pair(to)]);
      }

      from = to;
    }

    return path;
  });
}

/** `areas` as one path with the paint of `painted`, where the holes run the other way round. */
function shapeOf(areas: readonly Path[], { fill, stroke, opacity }: VectorShape): VectorShape | undefined {
  const subpaths = areas.flatMap(contours).map((nodes) => ({ closed: true, nodes }));
  if (!subpaths.length) {
    return undefined;
  }

  const [x, y] = [
    subpaths.reduce((least, { nodes }) => nodes.reduce((least, node) => Math.min(least, node.x), least), Infinity),
    subpaths.reduce((least, { nodes }) => nodes.reduce((least, node) => Math.min(least, node.y), least), Infinity)
  ];
  const local = (point: Point): Point => ({ x: point.x - x, y: point.y - y });
  return {
    id: crypto.randomUUID(), matrix: [1, 0, 0, 1, x, y], ...(fill && { fill }), ...(stroke && { stroke }), ...(opacity !== undefined && { opacity }),
    geometry: {
      kind: 'path',
      subpaths: subpaths.map(({ closed, nodes }) => ({
        closed,
        nodes: nodes.map((node) => ({ ...node, ...local(node), ...(node.in && { in: local(node.in) }), ...(node.out && { out: local(node.out) }) }))
      }))
    }
  };
}

/** The closed lines of `path`, each as its points; sides that go on straight are one. */
function contours(path: Path): VectorNode[][] {
  const lines: VectorNode[][] = [];
  let last: Point | undefined;
  for (const segment of path) {
    if (segment[0] !== 'L' && segment[0] !== 'C') {
      throw new Error(`A combined outline has a ${segment[0]} segment.`);
    }

    const [from, to] = [placeOf(segment[1]), placeOf(segment.at(-1) as readonly number[])];
    if (!last || !samePlace(last, from)) {
      lines.push([from]);
    }

    const nodes = lines.at(-1)!;
    if (segment[0] === 'C') {
      nodes[nodes.length - 1] = { ...nodes.at(-1)!, out: placeOf(segment[2]) };
      nodes.push({ ...to, in: placeOf(segment[3]) });
    } else {
      nodes.push(to);
    }

    last = to;
  }

  return lines.map((nodes) => {
    // The last point of a closed line is its first.
    const { in: into } = nodes.pop()!;
    nodes[0] = { ...nodes[0]!, ...(into && { in: into }) };
    return withSmooth(nodes, true).filter(({ in: into, out, smooth }) => into || out || !smooth);
  }).filter((nodes) => nodes.length > 1);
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

function pair({ x, y }: Point): [number, number] {
  return [x, y];
}

function placeOf(vector: readonly number[]): Point {
  return { x: vector[0]!, y: vector[1]! };
}

function samePlace(a: Point, b: Point) {
  return Math.abs(a.x - b.x) < 1e-7 && Math.abs(a.y - b.y) < 1e-7;
}
