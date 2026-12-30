import { dashPattern } from '@taperpaint/core/vectorDashes';
import { isGradient, movedPaint, type Gradient, type Paint } from '@taperpaint/core/vectorPaint';
import { artAreas, filledParts, invertMatrix, miterLimit, placedLines, placedOutline, shapeBounds, strokeBand, type ShapeMatrix, type VectorGeometry, type VectorShape } from '@taperpaint/core/vectorShapes';
import { outlineData, pathData } from '@taperpaint/core/vectorTiles';
import { createLineWidths } from '@taperpaint/core/vectorWidths';

/** A layer of shapes to write, bottom to top; `blend` is one of the drawing's blend modes. */
export type SvgLayer = {
  name: string; opacity: number; blend: string; shapes: readonly VectorShape[];
  /** What it shows in place of shapes: a picture as a `data:` URL, whose (x, y) lies where `matrix` has it. */
  picture?: { href: string; width: number; height: number; matrix: ShapeMatrix } | undefined;
};

/**
 * `layers` as an SVG file, a group for each. It shows `area`, or else all of what the shapes paint. Rectangles and
 * ellipses that are not skewed stay those, everything else is a path; letters are written as their outlines. A line of
 * varying width, which SVG does not have, is the filled path that `bands` has for its shape. A blend mode that SVG does
 * not have is left out. A drawing along a line is the paths that it is bent to.
 */
export function writeSvg(
  layers: readonly SvgLayer[], area?: { left: number; top: number; width: number; height: number }, bands: ReadonlyMap<VectorShape, VectorGeometry> = new Map()
): string {
  const { left, top, width, height } = area ?? around(layers.flatMap(({ shapes, picture }) => [...shapes, ...(picture ? [boxOf(picture)] : [])]));
  const gradients: string[] = [];
  const filters: string[] = [];
  const groups = layers.map(({ name, opacity, blend, shapes, picture }) => element('g', {
    id: name || undefined, opacity: opacity < 1 ? number(opacity) : undefined,
    style: cssBlends.has(blend) ? `mix-blend-mode:${blend}` : undefined
  }, (picture ? pictureElement(picture) : '') + shapes.map((shape) => softened(shape, shapeElement(shape, paintName, bands.get(shape)))).join('')));
  return `${element('svg', {
    xmlns: 'http://www.w3.org/2000/svg', width: number(width), height: number(height),
    viewBox: [left, top, width, height].map(number).join(' ')
  }, `${gradients.length || filters.length ? element('defs', {}, [...gradients, ...filters].join('')) : ''}${groups.join('')}`)}\n`;

  /** `drawn` with the blur that the soft edges of `shape` are. */
  function softened(shape: VectorShape, drawn: string): string {
    if (!shape.soft) {
      return drawn;
    }

    const id = `soft-${filters.length + 1}`;
    const { left, top, right, bottom } = shapeBounds(shape);
    filters.push(element('filter', {
      id, filterUnits: 'userSpaceOnUse', x: number(left), y: number(top), width: number(right - left), height: number(bottom - top),
      'color-interpolation-filters': 'sRGB'
    }, element('feGaussianBlur', { stdDeviation: number(shape.soft) })));
    return element('g', { filter: `url(#${id})` }, drawn);
  }

  /** How an attribute names `paint`; a gradient is defined for that. */
  function paintName(paint: Paint): string {
    if (!isGradient(paint)) {
      return paint;
    }

    const id = `gradient-${gradients.length + 1}`;
    gradients.push(gradientElement(id, paint));
    return `url(#${id})`;
  }
}

function pictureElement({ href, width, height, matrix }: NonNullable<SvgLayer['picture']>): string {
  // Of a small picture shown large a thousandth of a pixel would add up.
  const transform = `matrix(${matrix.map((value) => String(Number(value.toPrecision(9)))).join(' ')})`;
  return element('image', { width: String(width), height: String(height), preserveAspectRatio: 'none', transform, href });
}

function boxOf({ width, height, matrix }: NonNullable<SvgLayer['picture']>): VectorShape {
  return { id: '', geometry: { kind: 'rect', width, height }, matrix, fill: '#000000' };
}

function shapeElement(shape: VectorShape, paintName: (paint: Paint) => string, band?: VectorGeometry): string {
  const { geometry, matrix, stroke } = shape;
  const opacity = shape.opacity === undefined ? undefined : number(shape.opacity);
  const line = (paint: Paint, dashes?: Dashes) => ({
    stroke: paintName(paint), 'stroke-width': number(stroke!.width),
    'stroke-linecap': stroke!.cap ?? 'round', 'stroke-linejoin': stroke!.join ?? 'round',
    'stroke-miterlimit': stroke!.join === 'miter' ? number(miterLimit) : undefined, ...dashes
  });
  if (band && stroke) {
    const lines = strokeBand(shape)!.stroked;
    return element('g', { opacity }, [
      ...(shape.fill ? [element('path', { d: rounded(pathData(shape)), fill: paintName(shape.fill) })] : []),
      element('path', { d: rounded(pathData({ geometry: band, matrix: [1, 0, 0, 1, 0, 0] })), fill: paintName(stroke.color) }),
      ...(lines.length ? [element('path', { d: rounded(outlineData(lines)), fill: 'none', ...line(stroke.color) })] : [])
    ].join(''));
  }

  const parts = filledParts(shape);
  if (stroke?.art) {
    return element('g', { opacity }, [
      ...parts.map(({ fill, part }) => element('path', { d: rounded(pathData(part)), fill: paintName(fill) })),
      ...artAreas(shape).map(({ fill, curves }) => element('path', { d: rounded(outlineData(curves)), fill: paintName(fill) }))
    ].join(''));
  }

  const dashes = dashesIn(shape);
  if (parts.length > 1 || (parts[0] && parts[0].fill !== shape.fill) || dashes.length > 1) {
    const lines = dashes.length > 1 ? placedOutline(shape).map((outline) => outlineData([outline])) : [pathData(shape)];
    return element('g', { opacity }, [
      ...parts.map(({ fill, part }) => element('path', { d: rounded(pathData(part)), fill: paintName(fill) })),
      ...(stroke ? lines.map((path, index) => element('path', { d: rounded(path), fill: 'none', ...line(stroke.color, dashes[index]) })) : [])
    ].join(''));
  }

  /** The paint of an element whose own transform is `placed`, which its gradients are under as well. */
  const paint = (placed?: VectorShape['matrix']) => {
    const here = (paint: Paint) => (placed ? movedPaint(paint, invertMatrix(placed)!) : paint);
    return { fill: shape.fill ? paintName(here(shape.fill)) : 'none', ...(stroke && line(here(stroke.color), dashes[0])), opacity };
  };
  if (geometry.kind === 'path' || geometry.kind === 'text' || !isTurn(matrix)) {
    return element('path', { d: rounded(pathData(shape)), ...paint() });
  }

  const [a, b, c, d, e, f] = matrix;
  const { width, height } = geometry;
  const straight = a === 1 && b === 0 && c === 0 && d === 1;
  const transform = straight ? undefined : `matrix(${matrix.map(number).join(' ')})`;
  const [x, y] = straight ? [e, f] : [0, 0];
  return geometry.kind === 'rect'
    ? element('rect', {
        x: number(x), y: number(y), width: number(width), height: number(height),
        rx: geometry.radius ? number(Math.min(geometry.radius, width / 2, height / 2)) : undefined, transform, ...paint(straight ? undefined : matrix)
      })
    : element('ellipse', {
        cx: number(x + width / 2), cy: number(y + height / 2), rx: number(width / 2), ry: number(height / 2), transform,
        ...paint(straight ? undefined : matrix)
      });
}

type Dashes = { 'stroke-dasharray': string; 'stroke-dashoffset': string | undefined };

/** The dashes of `shape`: one pattern for all of its lines, or where each is made to fit, one for each; none without gaps. */
function dashesIn(shape: VectorShape): Dashes[] {
  const { stroke } = shape;
  if (!stroke?.dash || stroke.brush) {
    return [];
  }

  const { dash, width } = stroke;
  const lines = dash.fits ? placedLines(shape).map(({ parts, closed }) => ({ closed, whole: createLineWidths(parts, [], closed).whole })) : [{ closed: true, whole: 0 }];
  return lines.map(({ whole, closed }) => {
    const { pattern, offset } = dashPattern(dash, whole, closed, width);
    // What each is off by adds up over all of them.
    const exact = (length: number) => String(Number(length.toFixed(6)));
    return { 'stroke-dasharray': pattern.map(exact).join(' '), 'stroke-dashoffset': offset ? exact(offset) : undefined };
  });
}

/** `gradient` in the units of the shapes; one that is neither slanted nor stretched has its ends in plain numbers. */
function gradientElement(id: string, { kind, matrix, focus = { x: 0, y: 0 }, stops }: Gradient): string {
  const [a, b, c, d, x, y] = matrix;
  const length = Math.hypot(a, b);
  const upright = Math.abs(a * c + b * d) <= 1e-6 * length * Math.hypot(c, d);
  const plain = upright && (kind === 'linear' || (Math.abs(Math.hypot(c, d) - length) <= 1e-6 * length && !focus.x && !focus.y));
  const shared = {
    id, gradientUnits: 'userSpaceOnUse',
    // It is multiplied by coordinates of thousands of pixels.
    gradientTransform: plain ? undefined : `matrix(${matrix.map((value) => String(Number(value.toPrecision(9)))).join(' ')})`
  };
  const colors = stops.map(({ at, color, alpha }) => element('stop', {
    offset: number(at), 'stop-color': color, 'stop-opacity': alpha === undefined ? undefined : number(alpha)
  })).join('');
  if (kind === 'linear') {
    const [x1, y1, x2, y2] = plain ? [x, y, x + a, y + b] : [0, 0, 1, 0];
    return element('linearGradient', { ...shared, x1: number(x1), y1: number(y1), x2: number(x2), y2: number(y2) }, colors);
  }

  return element('radialGradient', {
    ...shared, ...(plain
      ? { cx: number(x), cy: number(y), r: number(length) }
      : { cx: '0', cy: '0', r: '1', fx: number(focus.x), fy: number(focus.y) })
  }, colors);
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
