import { pngFile } from './pngFile';
import type { SvgCoverage } from './svgLayers';
import { hrefOf } from './svgPage';

/** A part of a file as the browser paints it, cut to what is painted; (`left`, `top`) and `scale` are where that is. */
export type PartPicture = { file: Blob; left: number; top: number; width: number; height: number; scale: number };

/**
 * Has the browser paint parts of a file by themselves, for what shapes cannot show. `root` is laid out at `width` by
 * `height` pixels. What the folders around a part do, its opacity, blending and masks, is left to the caller; what they
 * clip is not there.
 */
export function createPartPainter(root: SVGSVGElement, width: number, height: number) {
  const view = root.ownerDocument.defaultView!;
  const page: Box = { left: 0, top: 0, right: width, bottom: height };
  /** What a part may name, which is copied along wherever it is, and all that this is in. */
  let named: Set<Element> | undefined;
  return {
    /** `parts` together; `behind` leaves out what their filters put on top, which is the part itself. Undefined for nothing. */
    async paint(parts: readonly Element[], behind: boolean): Promise<PartPicture | undefined> {
      // A small file is painted larger, so that it stays clear when it is made so.
      const scale = Math.max(1, Math.min(32, Math.round(clearSize / Math.max(width, height))));
      const reach = reachOf(parts, scale);
      if (!reach) {
        return undefined;
      }

      const context = await drawn(copyWith(parts, (copy) => {
        if (behind) {
          leaveSourceOut(copy);
        }
      }), scale, reach);
      const { canvas } = context;
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      const box = paintedBox(data, canvas.width, canvas.height);
      if (!box) {
        return undefined;
      }

      const file = await pngFile(context.getImageData(box.left, box.top, box.width, box.height).data, box.width, box.height);
      return { file, left: reach.left + box.left / scale, top: reach.top + box.top / scale, width: box.width, height: box.height, scale };
    },
    /** How much of `part` its mask, or its clipping, leaves of each pixel. */
    async coverage(part: SVGGraphicsElement, by: 'mask' | 'clip-path'): Promise<SvgCoverage> {
      const context = await drawn(copyWith([part], (copy) => {
        // Of all that is done to an element its filter comes first: one that makes it white all over leaves only the rest.
        const [left, top, right, bottom] = viewBox(part, width, height);
        const filter = copy.ownerDocument.createElementNS(svgSpace, 'filter');
        const flood = copy.ownerDocument.createElementNS(svgSpace, 'feFlood');
        flood.setAttribute('flood-color', '#fff');
        for (const [name, value] of Object.entries({ id: whiteId, filterUnits: 'userSpaceOnUse', x: left, y: top, width: right - left, height: bottom - top })) {
          filter.setAttribute(name, String(value));
        }

        filter.append(flood);
        copy.ownerSVGElement!.append(filter);
        force(copy, { filter: `url(#${whiteId})`, ...(by === 'mask' ? { 'clip-path': 'none' } : { mask: 'none' }) });
      }, by === 'mask'), 1, page);
      const { width: columns, height: rows } = context.canvas;
      const { data } = context.getImageData(0, 0, columns, rows);
      return { left: 0, top: 0, width: columns, height: rows, coverage: Uint8Array.from({ length: columns * rows }, (_, index) => data[index * 4 + 3]!) };
    }
  };

  /** The file with only `parts` in it, each changed by `change`. */
  function copyWith(parts: readonly Element[], change: (copy: SVGElement) => void, masked = false): string {
    const around = new Set<Element>();
    parts.forEach((part, index) => {
      part.setAttribute(markName, String(index));
      // No page lays the copy out, to tell this from style sheets.
      part.setAttribute(filterName, view.getComputedStyle(part).filter);
      for (let at = part.parentElement; at && root.contains(at); at = at.parentElement) {
        around.add(at);
      }
    });
    around.forEach((element) => element.setAttribute(aroundName, ''));
    const copy = copyOf(root) as SVGSVGElement;
    [...around, ...parts].forEach((element) => [markName, aroundName, filterName].forEach((name) => element.removeAttribute(name)));
    for (const element of [...(around.has(root) ? [copy] : []), ...copy.querySelectorAll<SVGElement>(`[${aroundName}]`)]) {
      force(element, { opacity: '1', 'mix-blend-mode': 'normal', mask: 'none', filter: 'none', 'background-color': 'transparent' });
    }

    for (const element of copy.querySelectorAll<SVGElement>(`[${markName}]`)) {
      force(element, { opacity: '1', 'mix-blend-mode': 'normal', ...(!masked && { mask: 'none' }) });
      change(element);
    }

    return new XMLSerializer().serializeToString(copy);
  }

  /**
   * A copy of `element` with the parts that are marked in it. All others are there without what is in them, since style
   * sheets may count them, unless something names that.
   */
  function copyOf(element: Element): Element {
    if (element.hasAttribute(markName) || definitions.has(element.localName)) {
      return element.cloneNode(true) as Element;
    }

    const around = element.hasAttribute(aroundName);
    const copy = element.cloneNode(!around && allNamed().has(element)) as Element;
    if (around) {
      copy.append(...Array.from(element.children, copyOf));
    } else if ('style' in copy) {
      // Elements of other programs show nothing, and have no style.
      force(copy as SVGElement, { display: 'none' });
    }

    return copy;
  }

  function allNamed(): Set<Element> {
    if (!named) {
      named = new Set();
      const targets = Array.from(root.querySelectorAll('*'), (element) => hrefOf(element)).flatMap((href) => (href?.startsWith('#') ? [root.getElementById(href.slice(1))] : []));
      for (const one of [...targets, ...root.querySelectorAll([...definitions].join(','))]) {
        for (let at: Element | null = one; at && at !== root && !named.has(at); at = at.parentElement) {
          named.add(at);
        }
      }
    }

    return named;
  }

  /** The box on the page that `parts` can paint in, in whole pixels of the picture; all of the page where that is not known. */
  function reachOf(parts: readonly Element[], scale: number): Box | undefined {
    const boxes = parts.map((part) => partBox(part as SVGGraphicsElement) ?? page);
    const box = {
      left: Math.max(0, Math.min(...boxes.map(({ left }) => left))), top: Math.max(0, Math.min(...boxes.map(({ top }) => top))),
      right: Math.min(width, Math.max(...boxes.map(({ right }) => right))), bottom: Math.min(height, Math.max(...boxes.map(({ bottom }) => bottom)))
    };
    return box.right > box.left && box.bottom > box.top
      ? { left: Math.floor(box.left * scale) / scale, top: Math.floor(box.top * scale) / scale, right: Math.ceil(box.right * scale) / scale, bottom: Math.ceil(box.bottom * scale) / scale }
      : undefined;
  }

  /** Where `part` paints at most: in the region of its filter. */
  function partBox(part: SVGGraphicsElement): Box | undefined {
    const filter = filterOf(part, view.getComputedStyle(part).filter) as SVGFilterElement | undefined;
    const matrix = part.getScreenCTM();
    if (!filter || !matrix) {
      return undefined;
    }

    const boxed = filter.filterUnits.baseVal !== SVGUnitTypes.SVG_UNIT_TYPE_USERSPACEONUSE;
    const own = part.getBBox();
    const measure = (name: 'x' | 'y' | 'width' | 'height', start: number, side: number) => {
      const { baseVal } = filter[name];
      return boxed ? start + side * (baseVal.unitType === SVGLength.SVG_LENGTHTYPE_PERCENTAGE ? baseVal.valueInSpecifiedUnits / 100 : baseVal.value) : baseVal.value;
    };
    const [x, y, w, h] = [measure('x', own.x, own.width), measure('y', own.y, own.height), measure('width', 0, own.width), measure('height', 0, own.height)];
    const corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([x, y]) => new DOMPoint(x, y).matrixTransform(matrix));
    const [xs, ys] = [corners.map(({ x }) => x), corners.map(({ y }) => y)];
    // Browsers round the region outwards to pixels.
    return { left: Math.min(...xs) - 1, top: Math.min(...ys) - 1, right: Math.max(...xs) + 1, bottom: Math.max(...ys) + 1 };
  }

  /** The part of a picture of the page that is in `box`. */
  async function drawn(text: string, scale: number, box: Box) {
    const image = new Image();
    // `decode` waits for a frame, which a page in the background hardly has.
    const loaded = new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('The browser cannot paint a part of this SVG.'));
    });
    // Of a blob some browsers do not let the pixels be read.
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
    await loaded;
    const context = new OffscreenCanvas(Math.max(1, Math.ceil((box.right - box.left) * scale - 1e-6)), Math.max(1, Math.ceil((box.bottom - box.top) * scale - 1e-6))).getContext('2d', { willReadFrequently: true });
    if (!context) {
      throw new Error('This browser cannot draw a part of this SVG.');
    }

    context.drawImage(image, -box.left * scale, -box.top * scale, width * scale, height * scale);
    return context;
  }
}

type Box = { left: number; top: number; right: number; bottom: number };

export type PartPainter = ReturnType<typeof createPartPainter>;

/** Whether the filter of `element` puts it, as it is, over what it makes, as shadows do. */
export function isBehind(element: Element, filter: string): boolean {
  if (/^drop-shadow\((?:[^()]|\([^()]*\))*\)$/.test(filter)) {
    return true;
  }

  const last = filterOf(element, filter)?.lastElementChild;
  return !!last && sourceInput(last) !== undefined;
}

/** Changes the filter of `copy` so that the element itself is not on top of what the filter makes. */
function leaveSourceOut(copy: SVGElement) {
  const owner = copy.ownerSVGElement!;
  const filter = copy.getAttribute(filterName) ?? '';
  const shadow = /^drop-shadow\((.*)\)$/s.exec(filter);
  const make = (name: string, attributes: Record<string, string>, ...children: Element[]) => {
    const made = copy.ownerDocument.createElementNS(svgSpace, name);
    Object.entries(attributes).forEach(([key, value]) => made.setAttribute(key, value));
    made.append(...children);
    return made;
  };
  /** The shadow alone: the outline of the part, blurred, moved and in one color. */
  const alone = (dx: string, dy: string, blur: string, flood: Record<string, string>) => [
    make('feGaussianBlur', { in: 'SourceAlpha', stdDeviation: blur }), make('feOffset', { dx, dy, result: 'taper-shadow' }), make('feFlood', flood),
    make('feComposite', { operator: 'in', in2: 'taper-shadow' })
  ];
  if (shadow) {
    const color = /^(?:[a-z-]+\((?:[^()]|\([^()]*\))*\)|#\w+|[a-z]+)/i.exec(shadow[1]!)?.[0] ?? 'black';
    const [dx = '0', dy = '0', blur = '0'] = shadow[1]!.replace(color, '').trim().split(/\s+/).map((length) => String(parseFloat(length)));
    const own = make('filter', { id: `${whiteId}-shadow`, x: '-100%', y: '-100%', width: '300%', height: '300%', 'color-interpolation-filters': 'sRGB' }, ...alone(dx, dy, blur, { 'flood-color': color }));
    owner.append(own);
    force(copy, { filter: `url(#${own.id})` });
    return;
  }

  const original = filterOf(copy, filter);
  if (!original) {
    return;
  }

  const own = original.cloneNode(true) as Element;
  own.id = `${whiteId}-behind`;
  const last = own.lastElementChild!;
  if (last.localName === 'feMerge') {
    last.lastElementChild!.remove();
  } else if (last.localName === 'feDropShadow') {
    const [blurs, flood] = [last.getAttribute('stdDeviation') ?? '2', Object.fromEntries(['flood-color', 'flood-opacity', 'style', 'class'].flatMap((name) => (last.hasAttribute(name) ? [[name, last.getAttribute(name)!]] : [])))];
    last.replaceWith(...alone(last.getAttribute('dx') ?? '2', last.getAttribute('dy') ?? '2', blurs, flood));
  } else {
    last.before(make('feFlood', { 'flood-opacity': '0', result: 'taper-nothing' }));
    last.setAttribute('in', 'taper-nothing');
  }

  owner.append(own);
  force(copy, { filter: `url(#${own.id})` });
}

/** The input of the last step of a filter that puts the element itself on top. */
function sourceInput(last: Element): Element | undefined {
  const source = (element: Element | null) => element?.getAttribute('in') === 'SourceGraphic';
  const first = !last.previousElementSibling;
  switch (last.localName) {
    case 'feMerge':
      return last.childElementCount > 1 && source(last.lastElementChild) ? last : undefined;
    case 'feBlend':
      return source(last) && ['normal', null, ''].includes(last.getAttribute('mode')) ? last : undefined;
    case 'feComposite':
      return source(last) && ['over', null, ''].includes(last.getAttribute('operator')) ? last : undefined;
    case 'feDropShadow':
      return source(last) || (first && !last.hasAttribute('in')) ? last : undefined;
    default:
      return undefined;
  }
}

/** The filter element that `filter`, a value of that property, names. */
export function filterOf(element: Element, filter: string): Element | undefined {
  const id = /^url\(["']?#([^"')]+)["']?\)$/.exec(filter)?.[1];
  const found = id === undefined ? null : (element.getRootNode() as Document | Element).querySelector(`[id="${CSS.escape(id)}"]`);
  return found?.localName === 'filter' ? found : undefined;
}

/** Gives `element` properties that no style sheet changes. */
function force(element: SVGElement, properties: Record<string, string>) {
  Object.entries(properties).forEach(([name, value]) => element.style.setProperty(name, value, 'important'));
}

/** The box, in the space of `element`, that all of the page is in. */
function viewBox(element: SVGGraphicsElement, width: number, height: number): [number, number, number, number] {
  const back = element.getScreenCTM()?.inverse();
  const corners = [[0, 0], [width, 0], [width, height], [0, height]].map(([x, y]) => new DOMPoint(x, y).matrixTransform(back));
  const [xs, ys] = [corners.map(({ x }) => x), corners.map(({ y }) => y)];
  return [Math.min(...xs) - 1, Math.min(...ys) - 1, Math.max(...xs) + 1, Math.max(...ys) + 1];
}

/** The box around all pixels that are not clear, looked for from the edges inwards. */
function paintedBox(data: Uint8ClampedArray, width: number, height: number) {
  // Clear ones are 0 in all four bytes.
  const pixels = new Uint32Array(data.buffer, data.byteOffset, width * height);
  const first = pixels.findIndex((pixel) => pixel !== 0);
  if (first < 0) {
    return undefined;
  }

  const [top, bottom] = [Math.floor(first / width), Math.floor(pixels.findLastIndex((pixel) => pixel !== 0) / width)];
  let [left, right] = [width, -1];
  for (let row = top * width; row <= bottom * width; row += width) {
    let x = 0;
    while (x < left && !pixels[row + x]) {
      x++;
    }

    left = x;
    x = width - 1;
    while (x > right && !pixels[row + x]) {
      x--;
    }

    right = x;
  }

  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

/** How many pixels of the longer side of a file its painted parts have at least. */
const clearSize = 512;
const svgSpace = 'http://www.w3.org/2000/svg';
const [markName, aroundName, filterName, whiteId] = ['data-taper-part', 'data-taper-around', 'data-taper-filter', 'taper-white'];
/** What shows nothing by itself, and may be named by what does. */
const definitions = new Set(['defs', 'symbol', 'clipPath', 'mask', 'pattern', 'marker', 'linearGradient', 'radialGradient', 'filter', 'style', 'script', 'title', 'desc', 'metadata']);
