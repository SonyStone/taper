import type { Point } from '@taperpaint/core/camera';
import { dashSchema, type LineDash } from '@taperpaint/core/vectorDashes';
import { gradientMatrix, movedPaint, type Gradient, type Paint } from '@taperpaint/core/vectorPaint';
import { invertMatrix, multiplyMatrix, placedLines, transformShape, type ShapeMatrix, type VectorGeometry, type VectorShape } from '@taperpaint/core/vectorShapes';
import { createLineWidths } from '@taperpaint/core/vectorWidths';
import { evenOddArea, withSmooth } from '../shapes';
import { readPathData, type SvgLine } from './pathData';

/**
 * The shapes of an SVG file, bottom to top, at one pixel per pixel of its own size, and that size. `missing` names what
 * of the file shapes cannot show, for the user: images, patterns and text are left out. Throws for a file that is no SVG.
 *
 * The browser itself lays the file out, in a frame that runs no scripts and loads nothing, so styles, inherited
 * attributes and transforms count as they do on a page.
 */
export async function readSvg(text: string): Promise<{ shapes: VectorShape[]; width: number; height: number; missing: string[] }> {
  const parsed = new DOMParser().parseFromString(text, 'image/svg+xml');
  const source = parsed.documentElement;
  if (parsed.querySelector('parsererror') || !isSvg(source, 'svg')) {
    throw new Error('This file is not an SVG that Taper can read.');
  }

  const page = await emptyPage();
  try {
    const root = page.contentDocument!.importNode(source, true) as unknown as SVGSVGElement;
    const { width, height } = sizeOf(root);
    root.setAttribute('width', String(width));
    root.setAttribute('height', String(height));
    page.contentDocument!.body.append(root);
    const missing = new Set<string>();
    putInUses(root, missing);
    const view = page.contentWindow!;
    const { left, top } = root.getBoundingClientRect();
    const shapes: VectorShape[] = [];
    await walk(root, 1);
    return { shapes, width, height, missing: [...missing] };

    async function walk(element: Element, opacity: number) {
      for (const child of element.children) {
        if (hidden.has(child.localName) || child.namespaceURI !== svgSpace) {
          if (child.localName === 'foreignObject') {
            missing.add('embedded pages');
          }

          continue;
        }

        const style = view.getComputedStyle(child);
        if (style.display === 'none') {
          continue;
        }

        const seen = opacity * Number(style.opacity);
        for (const [property, name] of [['clipPath', 'clipping'], ['mask', 'masks'], ['filter', 'filters']] as const) {
          if (style[property] && style[property] !== 'none') {
            missing.add(name);
          }
        }

        if (child.localName === 'text' || child.localName === 'image') {
          missing.add(child.localName === 'text' ? 'text' : 'images');
        } else if (containers.has(child.localName)) {
          const before = shapes.length;
          await walk(child, seen);
          if (Number(style.opacity) < 1 && shapes.length > before + 1) {
            // Each of its shapes lets through by itself, so that one shows under another.
            missing.add('groups that let through as one');
          }
        } else if (style.visibility === 'visible') {
          shapes.push(...(await shapesOf(child as SVGGeometryElement, style, seen)));
        }
      }
    }

    async function shapesOf(element: SVGGeometryElement, style: CSSStyleDeclaration, opacity: number): Promise<VectorShape[]> {
      let found: Awaited<ReturnType<typeof geometryOf>>;
      try {
        found = geometryOf(element);
      } catch {
        missing.add('damaged paths');
      }

      const matrix = element.getScreenCTM();
      if (!found || !matrix) {
        return [];
      }

      const { geometry, x, y } = found;
      const placement = multiplyMatrix([matrix.a, matrix.b, matrix.c, matrix.d, matrix.e - left, matrix.f - top], [1, 0, 0, 1, x, y]);
      const width = parseFloat(style.strokeWidth);
      const inside = paintOf(style.fill, Number(style.fillOpacity), element);
      const line = width > 0 ? paintOf(style.stroke, Number(style.strokeOpacity), element) : undefined;
      const color = line?.color;
      if (['markerStart', 'markerMid', 'markerEnd'].some((marker) => (style as unknown as Record<string, string>)[marker]?.startsWith('url'))) {
        missing.add('markers');
      }

      /** A gradient in the space of the geometry, which its placement takes along. */
      const local = (paint: Paint) => movedPaint(paint, [1, 0, 0, 1, -x, -y]);
      const dash = line && dashOf(style, width, element, geometry);
      const stroke = color && {
        color: local(color), width, ...(dash && { dash }), ...(style.strokeLinecap !== 'round' && { cap: style.strokeLinecap as 'butt' | 'square' }),
        ...(style.strokeLinejoin !== 'round' && { join: style.strokeLinejoin === 'bevel' ? 'bevel' as const : 'miter' as const })
      };
      const make = (geometry: VectorGeometry, paint: Pick<VectorShape, 'fill' | 'stroke'>, covers: number) => {
        const shape = { id: crypto.randomUUID(), geometry, matrix: [1, 0, 0, 1, 0, 0], ...paint } satisfies VectorShape;
        return { ...transformShape(shape, placement), ...(covers * opacity < 1 && { opacity: covers * opacity }) };
      };
      const evenOdd = geometry.kind === 'path' && style.fillRule === 'evenodd';
      if (!inside || !line || !stroke || (!evenOdd && inside.alpha === 1 && line.alpha === 1)) {
        // Shapes fill by the nonzero rule, so the area by the other one gets an outline of its own.
        const area = evenOdd && inside ? await evenOddArea(geometry) : geometry;
        const paint = { ...(inside && { fill: local(inside.color) }), ...(stroke && { stroke }) };
        return area && (inside || stroke) ? [make(area, paint, (inside ?? line)!.alpha)] : [];
      }

      // The line is a shape of its own over the fill, where the two have other outlines or let through on their own.
      const area = evenOdd ? await evenOddArea(geometry) : geometry;
      if (opacity < 1) {
        missing.add('groups that let through as one');
      }

      return [...(area ? [make(area, { fill: local(inside.color) }, inside.alpha)] : []), make(geometry, { stroke }, line.alpha)];
    }

    /** The dashes of a line that is `width` wide, or undefined for one without gaps. */
    function dashOf(style: CSSStyleDeclaration, width: number, element: SVGGeometryElement, geometry: VectorGeometry): LineDash | undefined {
      if (style.strokeDasharray === 'none') {
        return undefined;
      }

      const view = viewOf(element);
      const share = Math.hypot(view.width, view.height) / Math.SQRT2 / 100;
      // An element may say how long it takes itself to be.
      const own = element.hasAttribute('pathLength') ? element.pathLength.baseVal : 0;
      const scale = (own > 0 ? lengthOfLines(geometry) / own : 1) / width;
      const lengthOf = (value: string) => Number(value.replace(/px$|%$/, '')) * (value.endsWith('%') ? share : 1) * scale;
      const lengths = style.strokeDasharray.split(/[\s,]+/).map(lengthOf);
      // Of an odd number of lengths each is a dash in one round and a gap in the next.
      const pattern = lengths.length % 2 ? [...lengths, ...lengths] : lengths;
      if (pattern.every((length, index) => !length || index % 2 === 0)) {
        return undefined;
      }

      const offset = lengthOf(style.strokeDashoffset);
      const { data } = dashSchema.safeParse({ pattern, ...(offset && { offset }) });
      if (!data) {
        missing.add('such dashes');
      }

      return data;
    }

    /** `paint` as a shape has it, a gradient in the space of `element`, and how much it covers, or undefined for none. */
    function paintOf(paint: string, opacity: number, element: SVGGeometryElement): { color: Paint; alpha: number } | undefined {
      const reference = /^url\("?#([^")]+)"?\)\s*(.*)$/.exec(paint);
      if (!reference) {
        return colorOf(paint, opacity);
      }

      const server = root.getElementById(reference[1]!);
      if (server && (isSvg(server, 'linearGradient') || isSvg(server, 'radialGradient'))) {
        const gradient = opacity ? gradientOf(server as SVGGradientElement, element) : undefined;
        return gradient && ('stops' in gradient ? { color: gradient, alpha: opacity } : { color: gradient.color, alpha: gradient.alpha * opacity });
      }

      if (server) {
        missing.add('patterns');
      }

      // What is named after it is for when it is not there.
      return reference[2] ? colorOf(reference[2], opacity) : undefined;
    }

    /** `paint` as a color and how much it covers, or undefined for none. */
    function colorOf(paint: string, opacity: number): { color: string; alpha: number } | undefined {
      const channels = paint.match(/^rgba?\(([^)]+)\)$/)?.[1]?.split(/[\s,/]+/).map(Number);
      const alpha = (channels?.[3] ?? 1) * opacity;
      if (!channels || !alpha) {
        return undefined;
      }

      const color = `#${channels.slice(0, 3).map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;
      return { color, alpha };
    }

    /**
     * What `server` paints `element` with, in the space of that: a gradient, a color where it has only one, or undefined
     * for nothing. What it does not say itself comes from the gradients it names, one after another.
     */
    function gradientOf(server: SVGGradientElement, element: SVGGeometryElement): Gradient | { color: string; alpha: number } | undefined {
      const chain: Element[] = [];
      for (let at: Element | undefined = server; at && !chain.includes(at); at = target(root, at)) {
        chain.push(at);
      }

      const named = (name: string) => chain.find((at) => at.hasAttribute(name)) as SVGGradientElement | undefined;
      let last = 0;
      const stops = [...(chain.find((at) => at.querySelector(':scope > stop'))?.querySelectorAll<SVGStopElement>(':scope > stop') ?? [])].map((stop) => {
        const { stopColor, stopOpacity } = view.getComputedStyle(stop);
        const { color, alpha } = colorOf(stopColor, Number(stopOpacity)) ?? { color: opaque(stopColor), alpha: 0 };
        // The page has it in single precision, which makes 0.2 a longer number than was written.
        last = Math.max(last, Math.min(1, Number(stop.offset.baseVal.toFixed(6))));
        return { at: last, color, ...(alpha < 1 && { alpha }) };
      });
      if (!stops.length) {
        return undefined;
      }

      const end = { alpha: 1, ...stops.at(-1)! };
      if (stops.length === 1) {
        return end;
      }

      const spread = named('spreadMethod')?.spreadMethod.baseVal;
      if (spread === SVGGradientElement.SVG_SPREADMETHOD_REFLECT || spread === SVGGradientElement.SVG_SPREADMETHOD_REPEAT) {
        missing.add('repeating gradients');
      }

      const boxed = named('gradientUnits')?.gradientUnits.baseVal !== SVGUnitTypes.SVG_UNIT_TYPE_USERSPACEONUSE;
      const box = element.getBBox();
      if (boxed && (!box.width || !box.height)) {
        return undefined;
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
      const list = named('gradientTransform')?.gradientTransform.baseVal.consolidate()?.matrix;
      const own: ShapeMatrix = list ? [list.a, list.b, list.c, list.d, list.e, list.f] : [1, 0, 0, 1, 0, 0];
      const units: ShapeMatrix = boxed ? [box.width, 0, 0, box.height, box.x, box.y] : [1, 0, 0, 1, 0, 0];
      const placed = (matrix: ShapeMatrix) => multiplyMatrix(multiplyMatrix(units, own), matrix);
      if (isSvg(server, 'linearGradient')) {
        const start = { x: length('x1', 0), y: length('y1', 0) };
        const matrix = placed(gradientMatrix(start, { x: length('x2', viewWidth), y: length('y2', 0) }));
        return invertMatrix(matrix) ? { kind: 'linear', stops, matrix } : end;
      }

      const radius = length('r', boxed ? 0.5 : Math.hypot(viewWidth, viewHeight) / Math.SQRT2 / 2);
      const center = { x: length('cx', viewWidth / 2), y: length('cy', viewHeight / 2) };
      const matrix = placed([radius, 0, 0, radius, center.x, center.y]);
      if (!invertMatrix(matrix)) {
        return end;
      }

      if (length('fr', 0) > 0) {
        missing.add('gradients that begin at a circle');
      }

      const focus = { x: (length('fx', center.x) - center.x) / radius, y: (length('fy', center.y) - center.y) / radius };
      const off = Math.hypot(focus.x, focus.y);
      // One on the edge or beyond it is taken to be just within, as files from before that was allowed mean it.
      const within = off >= maxFocus ? maxFocus / off : 1;
      return { kind: 'radial', stops, matrix, ...(off > 1e-6 && { focus: { x: focus.x * within, y: focus.y * within } }) };
    }
  } finally {
    page.remove();
  }
}

/** How long all lines of `geometry` are together, which a page tells less exactly. */
function lengthOfLines(geometry: VectorGeometry): number {
  return placedLines({ geometry, matrix: [1, 0, 0, 1, 0, 0] }).reduce((sum, { parts, closed }) => sum + createLineWidths(parts, [], closed).whole, 0);
}

/** A page of its own without scripts, network or styles, out of sight but laid out. */
async function emptyPage(): Promise<HTMLIFrameElement> {
  const frame = document.createElement('iframe');
  frame.sandbox.add('allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = 'position:fixed;left:-20000px;top:0;width:10000px;height:10000px;border:0;visibility:hidden;pointer-events:none';
  const loaded = new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
  frame.srcdoc = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><body style="margin:0">';
  document.body.append(frame);
  await loaded;
  // The page around it is hidden, not what is measured in it.
  frame.contentDocument!.body.style.visibility = 'visible';
  return frame;
}

/** The size of the file in CSS pixels: as it says, or that of its view, or what browsers take without either. */
function sizeOf(root: SVGSVGElement): { width: number; height: number } {
  const given = (name: 'width' | 'height') => {
    const value = root.getAttribute(name);
    return value !== null && !value.trim().endsWith('%') && root[name].baseVal.value > 0 ? root[name].baseVal.value : undefined;
  };
  const view = root.hasAttribute('viewBox') ? root.viewBox.baseVal : null;
  const [width, height] = [given('width'), given('height')];
  const ratio = view && view.width > 0 && view.height > 0 ? view.width / view.height : undefined;
  return {
    width: width ?? (height !== undefined && ratio ? height * ratio : ratio ? view!.width : 300),
    height: height ?? (width !== undefined && ratio ? width / ratio : ratio ? view!.height : 150)
  };
}

/** Puts what each `use` stands for in its place, since a page does not let that be read. */
function putInUses(root: SVGSVGElement, missing: Set<string>) {
  for (let round = 0, count = 0; round < maxNesting; round++) {
    const uses = [...root.querySelectorAll('use')];
    if (!uses.length) {
      return;
    }

    for (const use of uses) {
      const used = target(root, use);
      if (!used || used.contains(use) || ++count > maxUses) {
        missing.add('repeated parts');
        use.remove();
        continue;
      }

      const group = root.ownerDocument.createElementNS(svgSpace, 'g');
      for (const { name, value } of [...use.attributes]) {
        if (!['x', 'y', 'width', 'height', 'href', 'xlink:href', 'id'].includes(name)) {
          group.setAttribute(name, value);
        }
      }

      const [x, y] = [use.x.baseVal.value, use.y.baseVal.value];
      group.setAttribute('transform', `${use.getAttribute('transform') ?? ''} translate(${x} ${y})`);
      let copy = used.cloneNode(true) as Element;
      copy.removeAttribute('id');
      if (isSvg(used, 'symbol')) {
        const view = root.ownerDocument.createElementNS(svgSpace, 'svg');
        for (const { name, value } of [...copy.attributes]) {
          view.setAttribute(name, value);
        }

        view.append(...copy.childNodes);
        copy = view;
      }

      if (copy.localName === 'svg') {
        for (const side of ['width', 'height']) {
          copy.setAttribute(side, use.getAttribute(side) ?? copy.getAttribute(side) ?? '100%');
        }
      }

      group.append(copy);
      use.replaceWith(group);
    }
  }

  missing.add('repeated parts');
}

/** What the `href` of `element` names in the file itself. */
function target(root: SVGSVGElement, element: Element): Element | undefined {
  const href = element.getAttribute('href') ?? element.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
  return href?.startsWith('#') ? (root.getElementById(href.slice(1)) ?? undefined) : undefined;
}

/** The size of the view that shares of its own size are of. */
function viewOf(element: SVGGeometryElement): { width: number; height: number } {
  const view = element.viewportElement as SVGSVGElement | null;
  const { width, height } = view?.viewBox.baseVal ?? { width: 0, height: 0 };
  return width && height ? { width, height } : { width: view?.width.baseVal.value ?? 0, height: view?.height.baseVal.value ?? 0 };
}

/** The color of `paint` without how much it covers. */
function opaque(paint: string) {
  const channels = paint.match(/[\d.]+/g)?.slice(0, 3).map(Number) ?? [];
  return `#${[0, 1, 2].map((index) => Math.round(channels[index] ?? 0).toString(16).padStart(2, '0')).join('')}`;
}

/** What `element` draws, and where that has its (0, 0); undefined for nothing. */
function geometryOf(element: SVGGeometryElement): { geometry: VectorGeometry; x: number; y: number } | undefined {
  const length = (name: string) => (element as unknown as Record<string, SVGAnimatedLength>)[name]!.baseVal.value;
  const path = (all: SvgLine[]) => {
    const lines = all.filter(({ nodes }) => nodes.length > 1).map(({ closed, nodes }) => ({ closed, nodes: withSmooth(nodes, closed) }));
    return lines.length ? { geometry: { kind: 'path' as const, subpaths: lines }, x: 0, y: 0 } : undefined;
  };
  const outline = (points: Point[], closed: boolean) => path([{ closed, nodes: points }]);
  switch (element.localName) {
    case 'path':
      return path(readPathData(element.getAttribute('d') ?? ''));
    case 'line':
      return outline([{ x: length('x1'), y: length('y1') }, { x: length('x2'), y: length('y2') }], false);
    case 'polyline':
    case 'polygon':
      return outline([...(element as SVGPolygonElement).points].map(({ x, y }) => ({ x, y })), element.localName === 'polygon');
    case 'rect': {
      const [x, y, width, height] = ['x', 'y', 'width', 'height'].map(length) as [number, number, number, number];
      if (!(width > 0) || !(height > 0)) {
        return undefined;
      }

      const given = ['rx', 'ry'].map((name) => (element.hasAttribute(name) && element.getAttribute(name) !== 'auto' ? length(name) : undefined));
      const rx = Math.min(given[0] ?? given[1] ?? 0, width / 2);
      const ry = Math.min(given[1] ?? given[0] ?? 0, height / 2);
      const round = rx > 0 && ry > 0;
      if (!round || Math.abs(rx - ry) < 1e-6) {
        return { geometry: { kind: 'rect', width, height, ...(round && { radius: rx }) }, x, y };
      }

      const arc = `a${rx} ${ry} 0 0 1 `;
      return path(readPathData(`M${x + rx} ${y}h${width - 2 * rx}${arc}${rx} ${ry}v${height - 2 * ry}${arc}${-rx} ${ry}` +
        `h${2 * rx - width}${arc}${-rx} ${-ry}v${2 * ry - height}${arc}${rx} ${-ry}z`));
    }
    case 'circle':
    case 'ellipse': {
      const [cx, cy] = [length('cx'), length('cy')];
      const [rx, ry] = element.localName === 'circle' ? [length('r'), length('r')] : [length('rx'), length('ry')];
      return rx > 0 && ry > 0 ? { geometry: { kind: 'ellipse', width: 2 * rx, height: 2 * ry }, x: cx - rx, y: cy - ry } : undefined;
    }
  }
}

function isSvg(element: Element, name: string) {
  return element.namespaceURI === svgSpace && element.localName === name;
}

const svgSpace = 'http://www.w3.org/2000/svg';
const containers = new Set(['g', 'svg', 'a', 'switch']);
/** What is there to be used by other parts, or to be read, and shows nothing by itself. */
const hidden = new Set([
  'defs', 'symbol', 'clipPath', 'mask', 'pattern', 'marker', 'linearGradient', 'radialGradient', 'filter', 'style', 'script', 'title', 'desc',
  'metadata', 'foreignObject', 'animate', 'animateTransform', 'animateMotion', 'set', 'view'
]);
/** How far from the middle of its circle a gradient may start, as a share of its radius. */
const maxFocus = 0.99;
/** Parts within parts that are followed, and parts in all, so that a small file cannot grow without end. */
const maxNesting = 12;
const maxUses = 5_000;
