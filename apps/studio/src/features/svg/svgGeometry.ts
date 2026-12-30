import type { Point } from '@taperpaint/core/camera';
import type { VectorGeometry, VectorNode } from '@taperpaint/core/vectorShapes';
import { withSmooth } from '../shapes';
import { readPathData, type SvgLine } from './pathData';
import { lengthIn } from './svgPaint';
import { viewOf } from './svgPage';

/** The outline of an element in its own space: `geometry` with its (0, 0) at (`x`, `y`). */
export type PlacedGeometry = { geometry: VectorGeometry; x: number; y: number };

/**
 * What `element` draws, undefined for nothing, and the places of lines without a length, which only have ends. Its measures
 * are those of the page, wherever they were given. Of a path that is broken it is what comes before.
 */
export function geometryOf(element: SVGGeometryElement, style: CSSStyleDeclaration): { outline?: PlacedGeometry; dots: Point[] } {
  switch (element.localName) {
    case 'path':
      return pathOf(readPathData(pathDataOf(element, style), true));
    case 'line': {
      const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map((name) => (element as unknown as Record<string, SVGAnimatedLength>)[name]!.baseVal.value) as [number, number, number, number];
      return pathOf([{ closed: false, nodes: [{ x: x1, y: y1 }, { x: x2, y: y2 }] }]);
    }
    case 'polyline':
    case 'polygon':
      return pathOf([{ closed: element.localName === 'polygon', nodes: [...(element as SVGPolygonElement).points].map(({ x, y }) => ({ x, y })) }]);
    case 'rect': {
      const { x, y, width, height } = element.getBBox();
      if (!(width > 0) || !(height > 0)) {
        return { dots: [] };
      }

      const view = viewOf(element);
      const given = [[style.rx, view.width], [style.ry, view.height]].map(([value, whole]) => (value === 'auto' || (value as string).startsWith('-') ? undefined : lengthIn(value as string, whole as number)));
      const rx = Math.min(given[0] ?? given[1] ?? 0, width / 2);
      const ry = Math.min(given[1] ?? given[0] ?? 0, height / 2);
      const round = rx > 0 && ry > 0;
      if (!round || Math.abs(rx - ry) < 1e-6) {
        return { outline: { geometry: { kind: 'rect', width, height, ...(round && { radius: rx }) }, x, y }, dots: [] };
      }

      const arc = `a${rx} ${ry} 0 0 1 `;
      return pathOf(readPathData(`M${x + rx} ${y}h${width - 2 * rx}${arc}${rx} ${ry}v${height - 2 * ry}${arc}${-rx} ${ry}` +
        `h${2 * rx - width}${arc}${-rx} ${-ry}v${2 * ry - height}${arc}${rx} ${-ry}z`));
    }
    case 'circle':
    case 'ellipse': {
      const { x, y, width, height } = element.getBBox();
      return { ...(width > 0 && height > 0 && { outline: { geometry: { kind: 'ellipse', width, height }, x, y } }), dots: [] };
    }
    default:
      return { dots: [] };
  }
}

/** The points of a path and the ways on through them, for marks. */
export function verticesOf(element: SVGGeometryElement, style: CSSStyleDeclaration): { at: Point; into: Point | undefined; out: Point | undefined }[] {
  const lines = element.localName === 'path'
    ? readPathData(pathDataOf(element, style), true)
    : geometryOf(element, style).outline?.geometry;
  const subpaths = Array.isArray(lines) ? lines : lines?.kind === 'path' ? lines.subpaths : [];
  return subpaths.filter(({ nodes }) => nodes.length).flatMap(({ closed, nodes }) => {
    const all = closed ? [...nodes, nodes[0]!] : nodes;
    const ways = all.slice(1).map((to, index) => wayOf(all[index]!, to));
    return all.map(({ x, y }, index) => {
      const ends = closed && (index === 0 || index === all.length - 1);
      return { at: { x, y }, into: ends ? ways.at(-1)?.end : ways[index - 1]?.end, out: ends ? ways[0]?.start : ways[index]?.start };
    });
  });
}

/** How much longer than a line is wide the points of its corners would be. */
export function cornerReaches(geometry: VectorGeometry): number[] {
  if (geometry.kind === 'rect') {
    return geometry.radius ? [] : [Math.SQRT2];
  }

  return geometry.kind !== 'path' ? [] : geometry.subpaths.flatMap(({ closed, nodes }) => {
    const all = closed ? [...nodes, nodes[0]!, nodes[1] ?? nodes[0]!] : nodes;
    const ways = all.slice(1).map((to, index) => wayOf(all[index]!, to));
    return ways.slice(1).flatMap(({ start }, index) => {
      const before = ways[index]!.end;
      if (!before || !start) {
        return [];
      }

      // The half of the angle between the two sides at the corner.
      const cosine = Math.max(-1, Math.min(1, -(before.x * start.x + before.y * start.y)));
      const half = Math.sqrt((1 - cosine) / 2);
      return half > 0.9999 ? [] : [1 / Math.max(half, 1e-6)];
    });
  });
}

/** The directions a curve starts and ends in, undefined where it goes nowhere. */
function wayOf(from: VectorNode, to: VectorNode): { start: Point | undefined; end: Point | undefined } {
  const points = [from, from.out ?? from, to.in ?? to, to];
  const direction = (list: readonly Point[]) => {
    const [first] = list;
    const next = list.find(({ x, y }) => Math.hypot(x - first!.x, y - first!.y) > 1e-9);
    const length = next ? Math.hypot(next.x - first!.x, next.y - first!.y) : 0;
    return next && { x: (next.x - first!.x) / length, y: (next.y - first!.y) / length };
  };
  const back = direction(points.toReversed());
  return { start: direction(points), end: back && { x: -back.x, y: -back.y } };
}

function pathOf(all: readonly SvgLine[]): { outline?: PlacedGeometry; dots: Point[] } {
  all = all.filter(({ nodes }) => nodes.length);
  const goes = ({ nodes }: SvgLine) => nodes.some(({ x, y, in: into, out }) => [{ x, y }, into, out].some((point) => point && (point.x !== nodes[0]!.x || point.y !== nodes[0]!.y)));
  const lines = all.filter((line) => line.nodes.length > 1 && goes(line)).map(({ closed, nodes }) => ({ closed, nodes: withSmooth(nodes, closed) }));
  return {
    ...(lines.length && { outline: { geometry: { kind: 'path' as const, subpaths: lines }, x: 0, y: 0 } }),
    // A place that is only moved to paints nothing.
    dots: all.filter((line) => (line.nodes.length > 1 || line.closed) && !goes(line)).map(({ nodes: [first] }) => ({ x: first!.x, y: first!.y }))
  };
}

/** The data of a path, which style sheets may change where the browser lets them. */
function pathDataOf(element: SVGGeometryElement, style: CSSStyleDeclaration): string {
  const own = element.getAttribute('d') ?? '';
  const shown = style.getPropertyValue('d');
  if (shown === 'none') {
    return '';
  }

  // The page has its own numbers for it, which are rounded, and so they are only taken where they say something else.
  const styled = element.style.getPropertyValue('d') !== '' || !own || element.ownerDocument.querySelector('style')?.textContent.match(/(?:^|[{;\s])d\s*:/);
  return styled ? (/^path\(["'](.*)["']\)$/s.exec(shown)?.[1] ?? own) : own;
}
