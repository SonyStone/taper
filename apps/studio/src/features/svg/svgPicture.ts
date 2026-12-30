import type { SvgCoverage } from './svgLayers';

/** A part of a file as the browser paints it, cut to what is painted; (`left`, `top`) and `scale` are where that is. */
export type PartPicture = { file: Blob; left: number; top: number; width: number; height: number; scale: number };

/**
 * Has the browser paint parts of a file by themselves, for what shapes cannot show. `root` is laid out at `width` by
 * `height` pixels. What the folders around a part do, its opacity, blending and masks, is left to the caller; what they
 * clip is not there.
 */
export function createPartPainter(root: SVGSVGElement, width: number, height: number) {
  return {
    /** `parts` together; `behind` leaves out what their filters put on top, which is the part itself. Undefined for nothing. */
    async paint(parts: readonly Element[], behind: boolean): Promise<PartPicture | undefined> {
      // A small file is painted larger, so that it stays clear when it is made so.
      const scale = Math.max(1, Math.min(32, Math.round(clearSize / Math.max(width, height))));
      const context = await drawn(copyWith(parts, (copy) => {
        if (behind) {
          leaveSourceOut(copy);
        }
      }), scale);
      const { canvas } = context;
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      const box = paintedBox(data, canvas.width, canvas.height);
      if (!box) {
        return undefined;
      }

      const own = new OffscreenCanvas(box.width, box.height);
      own.getContext('2d')!.drawImage(canvas, -box.left, -box.top);
      return { file: await own.convertToBlob({ type: 'image/png' }), left: box.left / scale, top: box.top / scale, width: box.width, height: box.height, scale };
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
      }, by === 'mask'), 1);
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
      part.setAttribute(filterName, root.ownerDocument.defaultView!.getComputedStyle(part).filter);
      for (let at = part.parentElement; at && root.contains(at); at = at.parentElement) {
        around.add(at);
      }
    });
    around.forEach((element) => element.setAttribute(aroundName, ''));
    const copy = root.cloneNode(true) as SVGSVGElement;
    [...around, ...parts].forEach((element) => [markName, aroundName, filterName].forEach((name) => element.removeAttribute(name)));
    for (const element of [...(around.has(root) ? [copy] : []), ...copy.querySelectorAll<SVGElement>(`[${aroundName}]`)]) {
      force(element, { opacity: '1', 'mix-blend-mode': 'normal', mask: 'none', filter: 'none', 'background-color': 'transparent' });
      for (const child of element.children) {
        // Elements of other programs show nothing, and have no style.
        if (!child.hasAttribute(aroundName) && !child.hasAttribute(markName) && !definitions.has(child.localName) && 'style' in child) {
          force(child as SVGElement, { display: 'none' });
        }
      }
    }

    for (const element of copy.querySelectorAll<SVGElement>(`[${markName}]`)) {
      force(element, { opacity: '1', 'mix-blend-mode': 'normal', ...(!masked && { mask: 'none' }) });
      change(element);
    }

    return new XMLSerializer().serializeToString(copy);
  }

  async function drawn(text: string, scale: number) {
    const image = new Image();
    // Of a blob some browsers do not let the pixels be read.
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
    await image.decode();
    const context = new OffscreenCanvas(Math.max(1, Math.ceil(width * scale)), Math.max(1, Math.ceil(height * scale))).getContext('2d', { willReadFrequently: true });
    if (!context) {
      throw new Error('This browser cannot draw a part of this SVG.');
    }

    context.drawImage(image, 0, 0, width * scale, height * scale);
    return context;
  }
}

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

function paintedBox(data: Uint8ClampedArray, width: number, height: number) {
  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3]) {
        [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
      }
    }
  }

  return right < 0 ? undefined : { left, top, width: right - left + 1, height: bottom - top + 1 };
}

/** How many pixels of the longer side of a file its painted parts have at least. */
const clearSize = 1024;
const svgSpace = 'http://www.w3.org/2000/svg';
const [markName, aroundName, filterName, whiteId] = ['data-taper-part', 'data-taper-around', 'data-taper-filter', 'taper-white'];
/** What shows nothing by itself, and may be named by what does. */
const definitions = new Set(['defs', 'symbol', 'clipPath', 'mask', 'pattern', 'marker', 'linearGradient', 'radialGradient', 'filter', 'style', 'script', 'title', 'desc', 'metadata']);
