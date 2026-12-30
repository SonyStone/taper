import type { Point } from '@taperpaint/core/camera';
import { dashSchema, type LineDash } from '@taperpaint/core/vectorDashes';
import { gradientMatrix, type Gradient, type Paint } from '@taperpaint/core/vectorPaint';
import { applyMatrix, invertMatrix, multiplyMatrix, placedLines, type ShapeMatrix, type VectorGeometry } from '@taperpaint/core/vectorShapes';
import { createLineWidths } from '@taperpaint/core/vectorWidths';
import { isSvg, target, viewOf } from './svgPage';

/** What something is painted with, in the space of its element, and how much that covers. */
export type SvgPaint = { color: Paint; alpha: number };
/** The paint of an element that marks and used parts may ask for. */
export type PaintContext = { fill: SvgPaint | undefined; stroke: SvgPaint | undefined; matrix: ShapeMatrix };

/** Reads the paints of a file that `view` has laid out. A paint that shapes cannot have throws a {@link NoSuchPaint}. */
export function createPaintReader(root: SVGSVGElement, view: Window) {
  return { paintOf, colorOf, dashOf };

  /** `paint` as a shape has it, or undefined for none. `around` is what `context-fill` and `context-stroke` stand for. */
  function paintOf(paint: string, opacity: number, element: SVGGraphicsElement, around?: PaintContext): SvgPaint | undefined {
    if (paint.startsWith('context-')) {
      const found = around && (paint.startsWith('context-fill') ? around.fill : around.stroke);
      const back = invertMatrix(matrixOf(element));
      return found && back ? { color: moved(found.color, multiplyMatrix(back, around!.matrix)), alpha: found.alpha * opacity } : undefined;
    }

    const reference = /^url\(["']?#([^"')]+)["']?\)\s*(.*)$/.exec(paint);
    if (!reference) {
      return colorOf(paint, opacity);
    }

    const server = root.getElementById(reference[1]!);
    // One that is not there is not to be painted with either.
    if (server && view.getComputedStyle(server).display === 'none') {
      return reference[2] ? colorOf(reference[2], opacity) : undefined;
    }

    if (server && (isSvg(server, 'linearGradient') || isSvg(server, 'radialGradient'))) {
      const gradient = opacity ? gradientOf(server as SVGGradientElement, element) : undefined;
      return gradient === 'none'
        // It paints no box without a width or height; what is named after it does then.
        ? (reference[2] ? colorOf(reference[2], opacity) : undefined)
        : gradient && ('stops' in gradient ? { color: gradient, alpha: opacity } : { color: gradient.color, alpha: gradient.alpha * opacity });
    }

    if (server && isSvg(server, 'pattern')) {
      throw new NoSuchPaint('patterns');
    }

    // What is named after it is for when it is not there.
    return reference[2] ? colorOf(reference[2], opacity) : undefined;
  }

  /** `paint` as a color, or undefined for none. */
  function colorOf(paint: string, opacity: number): { color: string; alpha: number } | undefined {
    const { color, alpha } = readColor(paint);
    return color && alpha * opacity ? { color, alpha: alpha * opacity } : undefined;
  }

  /** The dashes of a line that is `width` wide, or undefined for one without gaps. */
  function dashOf(style: CSSStyleDeclaration, width: number, element: SVGGeometryElement, geometry: VectorGeometry): LineDash | undefined {
    if (style.strokeDasharray === 'none') {
      return undefined;
    }

    // An element may say how long it takes itself to be; of one that has no length there are no parts.
    const own = element.hasAttribute('pathLength') ? element.pathLength.baseVal : undefined;
    if (own === 0) {
      return undefined;
    }

    const scale = (own !== undefined && own > 0 ? lengthOfLines(geometry) / own : 1) / width;
    const lengthOf = (value: string) => lengthIn(value, diagonalOf(element)) * scale;
    const lengths = style.strokeDasharray.split(/[\s,]+/).map(lengthOf);
    // Of an odd number of lengths each is a dash in one round and a gap in the next.
    const pattern = lengths.length % 2 ? [...lengths, ...lengths] : lengths;
    if (pattern.every((length, index) => !length || index % 2 === 0)) {
      return undefined;
    }

    const offset = lengthOf(style.strokeDashoffset);
    const { data } = dashSchema.safeParse({ pattern, ...(offset && { offset }) });
    if (!data) {
      throw new NoSuchPaint('such dashes');
    }

    return data;
  }

  /**
   * What `server` paints `element` with, in the space of that: a gradient, a color where it has only one, undefined for
   * nothing, or `none` if it cannot be placed on it. What it does not say itself comes from the gradients it names, one
   * after another.
   */
  function gradientOf(server: SVGGradientElement, element: SVGGraphicsElement): Gradient | { color: string; alpha: number } | 'none' | undefined {
    const chain: SVGGradientElement[] = [];
    for (let at: Element | undefined = server; at && isGradientElement(at) && !chain.includes(at); at = target(root, at)) {
      chain.push(at);
    }

    const named = (name: string) => chain.find((at) => at.hasAttribute(name));
    let last = 0;
    let stops = [...(chain.find((at) => at.querySelector(':scope > stop'))?.querySelectorAll<SVGStopElement>(':scope > stop') ?? [])].map((stop) => {
      const { stopColor, stopOpacity } = view.getComputedStyle(stop);
      const { color, alpha } = readColor(stopColor);
      // The page has it in single precision, which makes 0.2 a longer number than was written.
      last = Math.max(last, Math.min(1, Number(stop.offset.baseVal.toFixed(6))));
      return stopAt(last, color ?? '#000000', alpha * Number(stopOpacity));
    });
    if (!stops.length) {
      return undefined;
    }

    const end = { alpha: 1, ...stops.at(-1)! };
    if (stops.length === 1) {
      return end;
    }

    const boxed = named('gradientUnits')?.gradientUnits.baseVal !== SVGUnitTypes.SVG_UNIT_TYPE_USERSPACEONUSE;
    const box = element.getBBox();
    if (boxed && (!box.width || !box.height)) {
      return 'none';
    }

    if (view.getComputedStyle(server).getPropertyValue('color-interpolation').toLowerCase() === 'linearrgb') {
      stops = inLinearLight(stops);
    }

    const length = (name: string, otherwise: number) => {
      const given = named(name) as unknown as Record<string, SVGAnimatedLength> | undefined;
      const value = given?.[name]?.baseVal;
      if (!value) {
        return otherwise;
      }

      return boxed && value.unitType === SVGLength.SVG_LENGTHTYPE_PERCENTAGE ? value.valueInSpecifiedUnits / 100 : value.value;
    };
    // Without units of its own a length is a share of the view the element is in.
    const { width: viewWidth, height: viewHeight } = boxed ? { width: 1, height: 1 } : viewOf(element);
    const own = transformOf(chain);
    const units: ShapeMatrix = boxed ? [box.width, 0, 0, box.height, box.x, box.y] : [1, 0, 0, 1, 0, 0];
    const placed = (matrix: ShapeMatrix) => multiplyMatrix(multiplyMatrix(units, own), matrix);
    if (!invertMatrix(placed([1, 0, 0, 1, 0, 0]))) {
      return 'none';
    }

    const spread = { [SVGGradientElement.SVG_SPREADMETHOD_REFLECT]: 'reflect', [SVGGradientElement.SVG_SPREADMETHOD_REPEAT]: 'repeat' }[
      named('spreadMethod')?.spreadMethod.baseVal ?? 0
    ] as Spread | undefined;
    if (isSvg(server, 'linearGradient')) {
      const start = { x: length('x1', 0), y: length('y1', 0) };
      const matrix = placed(gradientMatrix(start, { x: length('x2', viewWidth), y: length('y2', 0) }));
      return invertMatrix(matrix) ? spreadOut({ kind: 'linear', stops, matrix }, spread, box) : end;
    }

    const radius = length('r', boxed ? 0.5 : Math.hypot(viewWidth, viewHeight) / Math.SQRT2 / 2);
    if (radius < 0) {
      throw new NoSuchPaint('damaged gradients');
    }

    const center = { x: length('cx', viewWidth / 2), y: length('cy', viewHeight / 2) };
    const matrix = placed([radius, 0, 0, radius, center.x, center.y]);
    if (!invertMatrix(matrix)) {
      return end;
    }

    const focus = { x: (length('fx', center.x) - center.x) / radius, y: (length('fy', center.y) - center.y) / radius };
    const off = Math.hypot(focus.x, focus.y);
    if (off > 1.0001) {
      throw new NoSuchPaint('gradients between two circles');
    }

    const from = Math.max(0, length('fr', 0)) / radius;
    if (from > 0) {
      if (off > 1e-6 || from >= 1) {
        throw new NoSuchPaint('gradients between two circles');
      }

      // Within the smaller circle there is only the first color.
      stops = [{ ...stops[0]!, at: 0 }, ...stops.map((stop) => ({ ...stop, at: from + stop.at * (1 - from) }))];
    }

    // One on the edge is taken to be just within.
    const within = off >= maxFocus ? maxFocus / off : 1;
    const gradient: Gradient = { kind: 'radial', stops, matrix, ...(off > 1e-6 && { focus: { x: focus.x * within, y: focus.y * within } }) };
    if (spread && gradient.focus) {
      throw new NoSuchPaint('repeating gradients off their middle');
    }

    return spreadOut(gradient, spread, box);
  }

  /** The transform that the first of `chain` with one has. */
  function transformOf(chain: readonly SVGGradientElement[]): ShapeMatrix {
    for (const at of chain) {
      const matrix = ownMatrixOf(view.getComputedStyle(at), at.gradientTransform);
      if (matrix) {
        return matrix;
      }
    }

    return [1, 0, 0, 1, 0, 0];
  }
}

export type PaintReader = ReturnType<typeof createPaintReader>;

/** Says that shapes have no such paint: what of the file it is, for the user. */
export class NoSuchPaint extends Error {}

/** A CSS length in pixels, or a share of `whole`. */
export function lengthIn(value: string, whole: number): number {
  const number = parseFloat(value) || 0;
  return value.trim().endsWith('%') ? (number / 100) * whole : number;
}

/** What shares of neither a width nor a height are of. */
export function diagonalOf(element: SVGGraphicsElement): number {
  const { width, height } = viewOf(element);
  return Math.hypot(width, height) / Math.SQRT2;
}

/** What an element does to its space by a style or by `list`, undefined for nothing. */
export function ownMatrixOf({ transform, transformOrigin }: CSSStyleDeclaration, list: SVGAnimatedTransformList): ShapeMatrix | undefined {
  const styled = /^matrix\((.*)\)$/.exec(transform)?.[1]?.split(',').map(Number);
  // Of what only others name, styles may not have it.
  const given = styled ? undefined : list.baseVal.consolidate()?.matrix;
  const values = styled ?? (given && [given.a, given.b, given.c, given.d, given.e, given.f]);
  if (values?.length !== 6) {
    return undefined;
  }

  const [x = 0, y = 0] = transformOrigin.split(' ').map((value) => parseFloat(value) || 0);
  return multiplyMatrix(multiplyMatrix([1, 0, 0, 1, x, y], values as unknown as ShapeMatrix), [1, 0, 0, 1, -x, -y]);
}

/** Where the page has `element`. */
export function matrixOf(element: SVGGraphicsElement): ShapeMatrix {
  const matrix = element.getScreenCTM();
  return matrix ? [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f] : [0, 0, 0, 0, 0, 0];
}

type Stops = Gradient['stops'];
type Spread = 'reflect' | 'repeat';

/** `gradient` going on by `spread` as far as `box` of what it paints reaches, with the colors written out again for each round. */
function spreadOut(gradient: Gradient, spread: Spread | undefined, box: DOMRect): Gradient {
  if (!spread) {
    return gradient;
  }

  const back = invertMatrix(gradient.matrix)!;
  // A line around the box reaches a little farther than that; it stays within as much again.
  const [w, h] = [box.width / 2 || 1, box.height / 2 || 1];
  const corners = [[-w, -h], [box.width + w, -h], [box.width + w, box.height + h], [-w, box.height + h]]
    .map(([x, y]): Point => applyMatrix(back, { x: box.x + x!, y: box.y + y! }));
  const reach = gradient.kind === 'linear' ? corners.map(({ x }) => x) : [0, ...corners.map(({ x, y }) => Math.hypot(x, y))];
  const [first, last] = [Math.floor(Math.min(...reach)), Math.ceil(Math.max(...reach))];
  const rounds = last - first;
  if (rounds * gradient.stops.length > 1_000) {
    throw new NoSuchPaint('gradients that repeat very often');
  }

  const stops = Array.from({ length: rounds }, (_, index) => {
    const turned = spread === 'reflect' && (first + index) % 2 !== 0;
    const own = turned ? gradient.stops.toReversed().map((stop) => ({ ...stop, at: 1 - stop.at })) : gradient.stops;
    // Each round has its colors up to its ends, where the next begins with its own.
    return [{ ...own[0]!, at: 0 }, ...own, { ...own.at(-1)!, at: 1 }].map((stop) => ({ ...stop, at: (index + stop.at) / rounds }));
  }).flat();
  const matrix = multiplyMatrix(gradient.matrix, gradient.kind === 'linear' ? [rounds, 0, 0, rounds, first, 0] : [last, 0, 0, last, 0, 0]);
  return { ...gradient, stops, matrix };
}

/** `stops` with more between them, so that colors change as they do when light is mixed. */
function inLinearLight(stops: Stops): Stops {
  const parts = Math.max(1, Math.min(16, Math.floor(900 / stops.length)));
  return stops.flatMap((stop, index) => {
    const next = stops[index + 1];
    if (!next || next.at <= stop.at || next.color === stop.color) {
      return [stop];
    }

    const [a, b] = [channelsOf(stop.color).map(toLight), channelsOf(next.color).map(toLight)];
    return Array.from({ length: parts }, (_, part) => {
      const share = part / parts;
      const mixed = a.map((value, channel) => Math.round(fromLight(value + (b[channel]! - value) * share)));
      return stopAt(stop.at + (next.at - stop.at) * share, hex(mixed), (stop.alpha ?? 1) + ((next.alpha ?? 1) - (stop.alpha ?? 1)) * share);
    });
  });
}

function stopAt(at: number, color: string, alpha: number): Stops[number] {
  return { at, color, ...(alpha < 1 && { alpha }) };
}

/** A computed color as `#rrggbb` and how much it covers; no color for none. */
function readColor(paint: string): { color?: string; alpha: number } {
  const plain = paint.match(/^rgba?\(([^)]+)\)$/)?.[1]?.split(/[\s,/]+/).map(Number);
  if (plain) {
    return { color: hex(plain.slice(0, 3)), alpha: plain[3] ?? 1 };
  }

  // Those of other color spaces are what a canvas makes of them.
  const parts = /^((?:color|lab|lch|oklab|oklch|hwb|hsla?)\([^/)]+)(?:\/\s*([\d.e-]+)(%?)\s*)?\)$/.exec(paint);
  if (!parts) {
    return { alpha: 0 };
  }

  const context = new OffscreenCanvas(1, 1).getContext('2d')!;
  context.fillStyle = `${parts[1]})`;
  context.fillRect(0, 0, 1, 1);
  return { color: hex([...context.getImageData(0, 0, 1, 1).data.slice(0, 3)]), alpha: parts[2] === undefined ? 1 : Number(parts[2]) / (parts[3] ? 100 : 1) };
}

function hex(channels: readonly number[]) {
  return `#${channels.map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;
}

function channelsOf(color: string) {
  return [1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16));
}

function toLight(channel: number) {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function fromLight(light: number) {
  return 255 * (light <= 0.0031308 ? light * 12.92 : 1.055 * light ** (1 / 2.4) - 0.055);
}

function moved(paint: Paint, matrix: ShapeMatrix): Paint {
  return typeof paint === 'string' ? paint : { ...paint, matrix: multiplyMatrix(matrix, paint.matrix) };
}

function isGradientElement(element: Element): element is SVGGradientElement {
  return isSvg(element, 'linearGradient') || isSvg(element, 'radialGradient');
}

/** How long all lines of `geometry` are together, which a page tells less exactly. */
function lengthOfLines(geometry: VectorGeometry): number {
  return placedLines({ geometry, matrix: [1, 0, 0, 1, 0, 0] }).reduce((sum, { parts, closed }) => sum + createLineWidths(parts, [], closed).whole, 0);
}

/** How far from the middle of its circle a gradient may start, as a share of its radius. */
const maxFocus = 0.99;
