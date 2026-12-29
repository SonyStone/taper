import { filledParts, miterLimit, shapeBounds, strokeBand, type VectorGeometry, type VectorShape } from '@taperpaint/core/vectorShapes';
import { outlineData, pathData } from '@taperpaint/core/vectorTiles';

/** A layer of shapes to write, bottom to top; `blend` is one of the drawing's blend modes. */
export type SvgLayer = { name: string; opacity: number; blend: string; shapes: readonly VectorShape[] };

/**
 * `layers` as an SVG file, a group for each. It shows `area`, or else all of what the shapes paint. Rectangles and
 * ellipses that are not skewed stay those, everything else is a path; letters are written as their outlines. A line of
 * varying width, which SVG does not have, is the filled path that `bands` has for its shape. A blend mode that SVG does
 * not have is left out.
 */
export function writeSvg(
  layers: readonly SvgLayer[], area?: { left: number; top: number; width: number; height: number }, bands: ReadonlyMap<VectorShape, VectorGeometry> = new Map()
): string {
  const { left, top, width, height } = area ?? around(layers.flatMap(({ shapes }) => shapes));
  const groups = layers.map(({ name, opacity, blend, shapes }) => element('g', {
    id: name || undefined, opacity: opacity < 1 ? number(opacity) : undefined,
    style: cssBlends.has(blend) ? `mix-blend-mode:${blend}` : undefined
  }, shapes.map((shape) => shapeElement(shape, bands.get(shape))).join('')));
  return `${element('svg', {
    xmlns: 'http://www.w3.org/2000/svg', width: number(width), height: number(height),
    viewBox: [left, top, width, height].map(number).join(' ')
  }, groups.join(''))}\n`;
}

function shapeElement(shape: VectorShape, band?: VectorGeometry): string {
  const { geometry, matrix, stroke } = shape;
  const opacity = shape.opacity === undefined ? undefined : number(shape.opacity);
  const line = stroke && {
    stroke: stroke.color, 'stroke-width': number(stroke.width),
    'stroke-linecap': stroke.cap ?? 'round', 'stroke-linejoin': stroke.join ?? 'round',
    'stroke-miterlimit': stroke.join === 'miter' ? number(miterLimit) : undefined
  };
  if (band && stroke) {
    const lines = strokeBand(shape)!.stroked;
    return element('g', { opacity }, [
      ...(shape.fill ? [element('path', { d: rounded(pathData(shape)), fill: shape.fill })] : []),
      element('path', { d: rounded(pathData({ geometry: band, matrix: [1, 0, 0, 1, 0, 0] })), fill: stroke.color }),
      ...(lines.length ? [element('path', { d: rounded(outlineData(lines)), fill: 'none', ...line })] : [])
    ].join(''));
  }

  const parts = filledParts(shape);
  if (parts.length > 1 || (parts[0] && parts[0].fill !== shape.fill)) {
    return element('g', { opacity }, [
      ...parts.map(({ fill, part }) => element('path', { d: rounded(pathData(part)), fill })),
      ...(line ? [element('path', { d: rounded(pathData(shape)), fill: 'none', ...line })] : [])
    ].join(''));
  }

  const paint = { fill: shape.fill ?? 'none', ...line, opacity };
  if (geometry.kind === 'path' || geometry.kind === 'text' || !isTurn(matrix)) {
    return element('path', { d: rounded(pathData(shape)), ...paint });
  }

  const [a, b, c, d, e, f] = matrix;
  const { width, height } = geometry;
  const straight = a === 1 && b === 0 && c === 0 && d === 1;
  const transform = straight ? undefined : `matrix(${matrix.map(number).join(' ')})`;
  const [x, y] = straight ? [e, f] : [0, 0];
  return geometry.kind === 'rect'
    ? element('rect', {
        x: number(x), y: number(y), width: number(width), height: number(height),
        rx: geometry.radius ? number(Math.min(geometry.radius, width / 2, height / 2)) : undefined, transform, ...paint
      })
    : element('ellipse', {
        cx: number(x + width / 2), cy: number(y + height / 2), rx: number(width / 2), ry: number(height / 2), transform, ...paint
      });
}

/** Whether `matrix` only turns, mirrors and moves, so that a line keeps its width under it. */
function isTurn([a, b, c, d]: VectorShape['matrix']) {
  return Math.abs(Math.hypot(a, b) - 1) < 1e-6 && Math.abs(Math.hypot(c, d) - 1) < 1e-6 && Math.abs(a * c + b * d) < 1e-6;
}

function around(shapes: readonly VectorShape[]) {
  const boxes = shapes.map(shapeBounds);
  const left = Math.floor(Math.min(...boxes.map(({ left }) => left)));
  const top = Math.floor(Math.min(...boxes.map(({ top }) => top)));
  return {
    left, top, width: Math.ceil(Math.max(...boxes.map(({ right }) => right))) - left,
    height: Math.ceil(Math.max(...boxes.map(({ bottom }) => bottom))) - top
  };
}

function element(name: string, attributes: Record<string, string | undefined>, content = '') {
  const written = Object.entries(attributes).flatMap(([key, value]) => (value === undefined ? [] : [` ${key}="${escaped(value)}"`]));
  return `<${name}${written.join('')}${content ? `>${content}</${name}>` : '/>'}`;
}

/** Path data with its numbers as short as everything else's. */
function rounded(data: string) {
  return data.replace(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi, (value) => number(Number(value)));
}

/** A thousandth of a pixel is less than any screen or printer shows. */
function number(value: number) {
  return String(Math.round(value * 1000) / 1000 + 0);
}

function escaped(text: string) {
  return text.replace(/[&<>"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[character]!);
}

const cssBlends = new Set([
  'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light',
  'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'
]);
