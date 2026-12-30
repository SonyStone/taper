/** A page of its own without scripts, network or styles, but with the fonts and pictures that a file has in it, out of sight but laid out. */
export async function emptyPage(): Promise<HTMLIFrameElement> {
  const frame = document.createElement('iframe');
  frame.sandbox.add('allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = 'position:fixed;left:-20000px;top:0;width:10000px;height:10000px;border:0;visibility:hidden;pointer-events:none';
  const loaded = new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
  frame.srcdoc = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:"><body style="margin:0;display:grid;place-items:start">';
  document.body.append(frame);
  await loaded;
  // The page around it is hidden, not what is measured in it.
  frame.contentDocument!.body.style.visibility = 'visible';
  return frame;
}

/** The size of the file in CSS pixels: as it says, or that of its view, or what browsers take without either. */
export function sizeOf(root: SVGSVGElement): { width: number; height: number } {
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
export function putInUses(root: SVGSVGElement, missing: Set<string>) {
  for (let round = 0, count = 0; round < maxNesting; round++) {
    const uses = [...root.querySelectorAll('use')];
    if (!uses.length) {
      return;
    }

    for (const use of uses) {
      const used = target(root, use);
      if (!used || used.contains(use) || ++count > maxUses) {
        const href = hrefOf(use);
        if (used || (href && !href.startsWith('#'))) {
          missing.add(used ? 'parts that hold themselves' : 'parts of other files');
        }

        use.remove();
        continue;
      }

      const group = root.ownerDocument.createElementNS(svgSpace, 'g');
      for (const { name, value } of [...use.attributes]) {
        if (!['x', 'y', 'width', 'height', 'href', 'xlink:href'].includes(name)) {
          group.setAttribute(name, value);
        }
      }

      const [x, y] = [use.x.baseVal.value, use.y.baseVal.value];
      group.setAttribute(useName, '');
      group.setAttribute('transform', `${use.getAttribute('transform') ?? ''} translate(${x} ${y})`);
      let copy = used.cloneNode(true) as Element;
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

  missing.add('parts within so many others');
  root.querySelectorAll('use').forEach((use) => use.remove());
}

/** What the `href` of `element` names in the file itself. */
export function target(root: SVGSVGElement, element: Element): Element | undefined {
  const href = hrefOf(element);
  return href?.startsWith('#') ? (root.getElementById(href.slice(1)) ?? undefined) : undefined;
}

/** What `element` names, in the notation of either version of SVG. */
export function hrefOf(element: Element) {
  return element.getAttribute('href') ?? element.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
}

/** The size of the view that shares of its own size are of. */
export function viewOf(element: SVGGraphicsElement): { width: number; height: number } {
  const view = element.viewportElement as SVGSVGElement | null;
  const { width, height } = view?.viewBox.baseVal ?? { width: 0, height: 0 };
  return width && height ? { width, height } : { width: view?.width.baseVal.value ?? 0, height: view?.height.baseVal.value ?? 0 };
}

export function isSvg(element: Element, name: string) {
  return element.namespaceURI === svgSpace && element.localName === name;
}

/** Marks a group that stands for a `use`. */
export const useName = 'data-taper-use';
export const svgSpace = 'http://www.w3.org/2000/svg';
/** Parts within parts that are followed, and parts in all, so that a small file cannot grow without end. */
const maxNesting = 12;
const maxUses = 5_000;
