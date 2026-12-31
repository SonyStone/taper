import { dashPattern } from '@taperpaint/core/vectorDashes';
import { isGradient, movedPaint, type Gradient, type Paint } from '@taperpaint/core/vectorPaint';
import { artAreas, filledParts, invertMatrix, miterLimit, placedLines, placedOutline, shapeBounds, strokeBand, type ShapeBounds, type ShapeMatrix, type VectorGeometry, type VectorShape } from '@taperpaint/core/vectorShapes';
import { outlineData, pathData } from '@taperpaint/core/vectorTiles';
import { createLineWidths } from '@taperpaint/core/vectorWidths';
import { shapeMarks } from './ownShape';

/** A layer or a folder to write, bottom to top; `blend` is one of the drawing's blend modes. */
export type SvgItem = SvgLayer | SvgFolder;

export type SvgLayer = ItemLook & {
  shapes: readonly VectorShape[];
  /** What it shows in place of shapes. */
  picture?: SvgPicture | undefined;
};

export type SvgFolder = ItemLook & {
  layers: readonly SvgItem[];
  /** Its layers blend with each other only, and not with what is below. */
  isolated?: boolean | undefined;
  /** It shows only this rectangle. */
  clip?: Area | undefined;
};

type ItemLook = {
  name: string; opacity: number; blend: string;
  /** Shows as much of each pixel as this gray picture is light, and `outside` of it as much, from 0 to 1. */
  mask?: (SvgPicture & { outside: number }) | undefined;
  /** A number for others to name it by, and that of the one it shows within. */
  base?: number | undefined;
  within?: number | undefined;
};

/** A picture as a `data:` URL, whose (x, y) lies where `matrix` has it. */
export type SvgPicture = { href: string; width: number; height: number; matrix: ShapeMatrix };

type Area = { left: number; top: number; width: number; height: number };

/** Whether SVG files have the blend mode `blend`. */
export function canBlend(blend: string) {
  return blend === 'normal' || cssBlend(blend) !== undefined;
}

/**
 * `items` as an SVG file, a group for each. It shows `area`, or else all of what they paint. Rectangles and ellipses that
 * are not skewed stay those, everything else is a path; letters are written as their outlines. A line of varying width,
 * which SVG does not have, is the filled path that `bands` has for its shape. A blend mode that SVG does not have is
 * left out. A drawing along a line is the paths that it is bent to.
 */
export function writeSvg(items: readonly SvgItem[], area?: Area, bands: ReadonlyMap<VectorShape, VectorGeometry> = new Map()): string {
  const { left, top, width, height } = area ?? around(items.flatMap(paintedBoxes));
  const defs: string[] = [];
  /** Defines something, which `make` gives the id it is named by. */
  const define = (kind: string, make: (id: string) => string) => {
    const id = `${kind}-${counts.set(kind, (counts.get(kind) ?? 0) + 1).get(kind)}`;
    defs.push(make(id));
    return `url(#${id})`;
  };
  const counts = new Map<string, number>();
  const groups = items.map(itemElement);
  return `${element('svg', {
    xmlns: 'http://www.w3.org/2000/svg', width: number(width), height: number(height),
    viewBox: [left, top, width, height].map(number).join(' ')
  }, `${defs.length ? element('defs', {}, defs.join('')) : ''}${groups.join('')}`)}\n`;

  function itemElement(item: SvgItem): string {
    const { name, opacity, blend, mask, base, within } = item;
    const [content, folder] = 'layers' in item ? [item.layers.map(itemElement).join(''), item] : [layerContent(item), undefined];
    // The edges of the file hide what is over them.
    const clip = folder?.clip && !holds(folder.clip) ? folder.clip : undefined;
    const styles = [cssBlend(blend) && `mix-blend-mode:${cssBlend(blend)}`, folder?.isolated && folder.layers.some(blendsIn) && 'isolation:isolate'];
    let written = element('g', {
      id: name || undefined, opacity: opacity < 1 ? number(opacity) : undefined, style: styles.filter(Boolean).join(';') || undefined,
      'clip-path': clip && define('clip', (id) => element('clipPath', { id }, element('rect', boxOf(clip)))), mask: mask && maskName(mask)
    }, content);
    if (base !== undefined) {
      written = element('g', { id: `base-${base}` }, written);
    }

    return within === undefined ? written : element('g', {
      mask: define('within', (id) => element('mask', { id, style: 'mask-type:alpha', ...wholePage() }, element('use', { href: `#base-${within}` })))
    }, written);
  }

  function layerContent({ picture, shapes }: SvgLayer) {
    return (picture ? pictureElement(picture) : '') + shapes.map((shape) => softened(shape, shapeElement(shape, paintName, bands.get(shape)))).join('');
  }

  /** `drawn` with the blur that the soft edges of `shape` are. */
  function softened(shape: VectorShape, drawn: string): string {
    const { soft } = shape;
    if (!soft) {
      return drawn;
    }

    const { left, top, right, bottom } = shapeBounds(shape);
    const filter = define('soft', (id) => element('filter', {
      id, filterUnits: 'userSpaceOnUse', ...boxOf({ left, top, width: right - left, height: bottom - top }), 'color-interpolation-filters': 'sRGB'
    }, element('feGaussianBlur', { stdDeviation: number(soft) })));
    const whole = element('g', { filter }, drawn);
    // Of several elements nothing else would tell that they are one shape.
    return drawn.startsWith('<g') ? element('g', { filter, ...shapeMarks(shape, whole, defs) }, drawn) : whole;
  }

  function maskName({ outside, ...picture }: NonNullable<ItemLook['mask']>) {
    const gray = Math.round(outside * 255);
    return define('mask', (id) => element('mask', { id, ...wholePage() }, [
      ...(outside > 0 ? [element('rect', { ...boxOf({ left, top, width, height }), fill: `rgb(${gray},${gray},${gray})` })] : []), pictureElement(picture)
    ].join('')));
  }

  function wholePage() {
    return { maskUnits: 'userSpaceOnUse', ...boxOf({ left, top, width, height }) };
  }

  function holds(clip: Area) {
    return clip.left <= left && clip.top <= top && clip.left + clip.width >= left + width && clip.top + clip.height >= top + height;
  }

  /** How an attribute names `paint`; a gradient is defined for that. */
  function paintName(paint: Paint): string {
    return isGradient(paint) ? define('gradient', (id) => gradientElement(id, paint)) : paint;
  }
}

/** Whether something in `item`, or itself, blends other than normally. */
function blendsIn(item: SvgItem): boolean {
  return cssBlend(item.blend) !== undefined || ('layers' in item && !item.isolated && item.layers.some(blendsIn));
}

/** The boxes on the drawing that `item` paints in. */
function paintedBoxes(item: SvgItem): ShapeBounds[] {
  const own = 'layers' in item ? item.layers.flatMap(paintedBoxes) : [...item.shapes, ...(item.picture ? [pictureBox(item.picture)] : [])].map(shapeBounds);
  const { mask } = item;
  const limits = [
    ...('layers' in item && item.clip ? [{ left: item.clip.left, top: item.clip.top, right: item.clip.left + item.clip.width, bottom: item.clip.top + item.clip.height }] : []),
    ...(mask && !mask.outside ? [shapeBounds(pictureBox(mask))] : [])
  ];
  return limits.reduce((boxes, limit) => boxes.map((box) => ({
    left: Math.max(box.left, limit.left), top: Math.max(box.top, limit.top), right: Math.min(box.right, limit.right), bottom: Math.min(box.bottom, limit.bottom)
  })).filter(({ left, top, right, bottom }) => left < right && top < bottom), own);
}

function boxOf({ left, top, width, height }: Area) {
  return { x: number(left), y: number(top), width: number(width), height: number(height) };
}

function pictureElement({ href, width, height, matrix }: SvgPicture): string {
  // Of a small picture shown large a thousandth of a pixel would add up.
  const transform = `matrix(${matrix.map((value) => String(Number(value.toPrecision(9)))).join(' ')})`;
  return element('image', { width: String(width), height: String(height), preserveAspectRatio: 'none', transform, href });
}

function pictureBox({ width, height, matrix }: SvgPicture): VectorShape {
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
  // Letters may have a color of their own, or none.
  const inOne = shape.fill === undefined ? !parts.length : parts.length === 1 && parts[0]!.part === shape;
  if (!inOne || dashes.length > 1) {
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

function around(boxes: readonly ShapeBounds[]): Area {
  if (!boxes.length) {
    return { left: 0, top: 0, width: 1, height: 1 };
  }

  const left = Math.floor(boxes.reduce((least, { left }) => Math.min(least, left), Infinity));
  const top = Math.floor(boxes.reduce((least, { top }) => Math.min(least, top), Infinity));
  return {
    left, top, width: Math.ceil(boxes.reduce((most, { right }) => Math.max(most, right), -Infinity)) - left,
    height: Math.ceil(boxes.reduce((most, { bottom }) => Math.max(most, bottom), -Infinity)) - top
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

/** The name that style sheets have for a blend mode of the drawing, undefined for none and for the normal one. */
function cssBlend(blend: string) {
  return blend === 'linear-dodge' ? 'plus-lighter' : cssBlends.has(blend) ? blend : undefined;
}

const cssBlends = new Set([
  'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light',
  'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'
]);
