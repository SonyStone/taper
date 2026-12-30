import { movedPaint, type Paint } from '@taperpaint/core/vectorPaint';
import { applyMatrix, invertMatrix, miterLimit, multiplyMatrix, transformShape, type ShapeMatrix, type VectorGeometry, type VectorShape } from '@taperpaint/core/vectorShapes';
import { evenOddArea, outlined } from '../shapes';
import type { ForeignText } from '../text';
import { boxArea, clipped, coverageOf, coveredArea, sharedArea, type ClipArea } from './svgClip';
import { cornerReaches, geometryOf, verticesOf, type PlacedGeometry } from './svgGeometry';
import { blends, joined, lookOf, withLook, type NodeLook, type SvgCoverage, type SvgNode } from './svgLayers';
import { emptyPage, hrefOf, isSvg, putInUses, sizeOf, svgSpace, useName, viewOf } from './svgPage';
import { createPaintReader, diagonalOf, lengthIn, matrixOf, NoSuchPaint, ownMatrixOf, type PaintContext, type SvgPaint } from './svgPaint';
import { ownShape } from './ownShape';
import { softened } from './svgBlur';
import { createPartPainter, isBehind } from './svgPicture';
import { textOf } from './svgText';

/** An SVG file as layers, bottom to top, at one pixel per pixel of its own size, and that size. */
export type SvgLayers = {
  nodes: SvgNode[]; width: number; height: number;
  /** What of the file is not there or looks different, for the user. */
  missing: string[];
  /** What of it is there as pixels, since shapes cannot show it. */
  pictured: string[];
  /** Lines were cut at an edge, and are the areas they covered now. */
  cutLines: boolean;
};

/**
 * Reads an SVG file. What shapes can show are shapes, what is clipped among it; groups that let through, blend or have a
 * mask are folders; and what neither can show, such as blurs, is painted by the browser. Throws for a file that is no SVG.
 *
 * The browser itself lays the file out, in a frame that runs no scripts and loads nothing else, so styles, inherited
 * attributes and transforms count as they do on a page. `letters` sets its text, which is painted by the browser without it.
 */
export async function readSvg(text: string, letters?: ForeignText): Promise<SvgLayers> {
  const parsed = new DOMParser().parseFromString(text, 'image/svg+xml');
  const source = parsed.documentElement;
  if (parsed.querySelector('parsererror') || !isSvg(source, 'svg')) {
    throw new Error('This file is not an SVG that Taper can read.');
  }

  // The page is not even to try to load what is elsewhere.
  for (const image of source.querySelectorAll('image, feImage')) {
    const href = hrefOf(image)?.trim();
    if (href && !/^(?:data:|#)/.test(href)) {
      image.removeAttribute('href');
      image.removeAttributeNS('http://www.w3.org/1999/xlink', 'href');
      image.setAttribute(awayName, '');
    }
  }

  const page = await emptyPage();
  try {
    const root = page.contentDocument!.importNode(source, true) as unknown as SVGSVGElement;
    const { width, height } = sizeOf(root);
    root.setAttribute('width', String(width));
    root.setAttribute('height', String(height));
    // A page may have none of these, and a file for itself is shown whatever it says.
    ['systemLanguage', 'requiredExtensions'].forEach((name) => root.removeAttribute(name));
    page.contentDocument!.body.append(root);
    if (page.contentWindow!.getComputedStyle(root).display === 'none') {
      root.style.setProperty('display', 'block', 'important');
    }

    // What is measured in shares of the page or in letters of it has the file for a page.
    page.style.width = `${width}px`;
    page.style.height = `${height}px`;
    page.contentDocument!.documentElement.style.fontSize = page.contentWindow!.getComputedStyle(root).fontSize;
    if (root.querySelector('animate, animateTransform, animateMotion, set')) {
      // As it is before anything moves.
      root.pauseAnimations();
      root.setCurrentTime(0);
    }

    // Fonts within the file say where its letters are.
    root.getBoundingClientRect();
    await page.contentDocument!.fonts.ready;
    const missing = new Set<string>();
    const pictured = new Set<string>();
    putInUses(root, missing);
    const read = await readPage(root, page.contentWindow!, { width, height, missing, pictured, letters });
    return { ...read, width, height, missing: [...missing], pictured: [...pictured] };
  } finally {
    page.remove();
  }
}

async function readPage(
  root: SVGSVGElement, view: Window, { width, height, missing, pictured, letters }: { width: number; height: number; missing: Set<string>; pictured: Set<string>; letters: ForeignText | undefined }
): Promise<Pick<SvgLayers, 'nodes' | 'cutLines'>> {
  const paints = createPaintReader(root, view);
  const painter = createPartPainter(root, width, height);
  let cutLines = false;
  const cut = (shapes: readonly VectorShape[], area: ClipArea | undefined) => (area ? clipped(shapes, area, () => { cutLines = true; }) : shapes);
  /** The points of lines with marks so far. */
  let marked = 0;
  if (root.querySelector('animate, animateTransform, animateMotion, set')) {
    missing.add('movement');
  }

  if (root.querySelector(`feImage[${awayName}]`)) {
    missing.add('pictures that are not in the file');
  }

  const { backgroundColor } = view.getComputedStyle(root);
  const ground = paints.colorOf(backgroundColor, 1);
  const nodes = await read(root, { clip: undefined, context: undefined });
  const whole: VectorShape = { id: crypto.randomUUID(), geometry: { kind: 'rect', width, height }, matrix: [1, 0, 0, 1, 0, 0] };
  const all = await painted(joined([
    ...(ground ? [{ kind: 'shapes' as const, shapes: [{ ...whole, fill: ground.color, ...(ground.alpha < 1 && { opacity: ground.alpha }) }] }] : []), ...nodes
  ]));
  return { nodes: all, cutLines };

  /** `element` with all that is in it and done to it. */
  async function read(element: SVGGraphicsElement, around: Around): Promise<SvgNode[]> {
    const style = view.getComputedStyle(element);
    if (element !== root && (style.display === 'none' || (element.localName !== 'image' && element.checkVisibility?.() === false))) {
      return [];
    }

    const look: NodeLook = {
      opacity: Math.min(1, Number(style.opacity)), name: element.id || undefined, ...blendOf(style)
    };
    if (element.hasAttribute(useName)) {
      around = { ...around, context: contextOf(element, style, around.context) };
    }

    let { clip } = around;
    const clipping = await clipAreaOf(element, style.clipPath);
    // What no outline can tell of what shows.
    const covers: SvgCoverage[] = [];
    if (clipping === 'picture') {
      covers.push(await painter.coverage(element, 'clip-path'));
    } else if (clipping) {
      clip = await sharedArea(clip, clipping);
      if (!clip!.contours.length) {
        return [];
      }
    }

    const inside: Around = { ...around, clip };
    const mask = await maskAreaOf(element, style);
    if (mask === 'picture') {
      covers.push(await painter.coverage(element, 'mask'));
    } else if (mask) {
      inside.clip = await sharedArea(clip, mask);
      inside.masked = await sharedArea(around.masked, mask);
      if (!inside.clip!.contours.length) {
        return [];
      }
    }

    let nodes = await filtered(element, style, inside);
    if (covers.length > 1) {
      nodes = withLook(joined(nodes), { mask: covers.pop() });
    }

    // What is done to all of it, or asked for, keeps its parts from blending with what is below.
    const apart = style.isolation === 'isolate' || !!clipping || !!mask || (style.filter && style.filter !== 'none');
    return apart && blends(nodes) && !(nodes.length === 1 && nodes[0]!.kind === 'folder' && !nodes[0]!.through)
      ? [{ kind: 'folder', nodes: joined(nodes), ...lookOf({ ...look, mask: covers[0] }) }]
      : withLook(joined(nodes), { ...look, mask: covers[0] });
  }

  /** `element` with its filter, but without what else is done to it. */
  async function filtered(element: SVGGraphicsElement, style: CSSStyleDeclaration, around: Around): Promise<SvgNode[]> {
    if (!style.filter || style.filter === 'none') {
      return content(element, style, around);
    }

    const own = around.clip ? undefined : ownShape(element);
    if (own) {
      return [{ kind: 'shapes', shapes: [own] }];
    }

    if (isBehind(element, style.filter)) {
      return [...partOf(element, around, 'shadows', true), ...await content(element, style, around)];
    }

    const known = [...missing];
    // What is clipped before it is blurred has other edges.
    const nodes = around.clip || element.querySelector('image, foreignObject') ? [] : await content(element, style, around);
    const [first, ...others] = nodes;
    const [shape, ...more] = first?.kind === 'shapes' && !others.length ? first.shapes : [];
    const soft = shape && !more.length && softened(shape, element, style.filter);
    if (soft) {
      return [{ ...first!, shapes: [soft] } as SvgNode];
    }

    // The browser paints what its shapes would lack.
    missing.clear();
    known.forEach((name) => missing.add(name));
    return partOf(element, around, 'filters');
  }

  async function content(element: SVGGraphicsElement, style: CSSStyleDeclaration, around: Around): Promise<SvgNode[]> {
    if (containers.has(element.localName)) {
      return children(element, style, around);
    }

    if (element.localName === 'foreignObject') {
      return partOf(element, around, 'embedded pages');
    }

    if (style.visibility !== 'visible') {
      return [];
    }

    switch (element.localName) {
      case 'text':
        return writtenOf(element as SVGTextElement, around);
      case 'image':
        return imageOf(element as SVGImageElement, style, around);
      default:
        return element instanceof (view as unknown as typeof globalThis).SVGGeometryElement ? drawn(element, style, around) : [];
    }
  }

  async function children(element: SVGGraphicsElement, style: CSSStyleDeclaration, around: Around): Promise<SvgNode[]> {
    let { clip } = around;
    if (isSvg(element, 'svg')) {
      const box = (element as SVGSVGElement).viewBox.baseVal;
      if (element.hasAttribute('viewBox') && box && (box.width <= 0 || box.height <= 0)) {
        return [];
      }

      if (element !== root && !['visible', 'auto'].includes(style.overflowX)) {
        clip = await sharedArea(clip, viewAreaOf(element as SVGSVGElement));
      }
    }

    const nodes: SvgNode[] = [];
    // Marks are put in among them on the way.
    for (const child of [...element.children]) {
      if (child.namespaceURI === svgSpace && !hidden.has(child.localName) && 'getScreenCTM' in child) {
        nodes.push(...await read(child as SVGGraphicsElement, { ...around, clip }));
      }
    }

    return joined(nodes);
  }

  /** The shapes of an element with an outline, and its marks. */
  async function drawn(element: SVGGeometryElement, style: CSSStyleDeclaration, around: Around): Promise<SvgNode[]> {
    const { outline, dots } = geometryOf(element, style);
    const matrix = matrixOf(element);
    if ((!outline && !dots.length) || !invertMatrix(matrix)) {
      return [];
    }

    try {
      const paint = paintsOf(element, style, around.context);
      const shapes = await shapesOf(element, style, paint, outline, dots, matrix);
      const left = await cut(shapes, around.clip);
      const marks = await marksOf(element, style, { ...paint, matrix }, around);
      const order = orderOf(style);
      if (!marks.length || order[2] === 'markers') {
        return [...layerOf(left), ...marks];
      }

      // The marks come between or under the fill and the line.
      const parts = { fill: { ...paint, stroke: undefined }, stroke: { ...paint, fill: undefined } };
      const nodes: SvgNode[] = [];
      for (const name of order) {
        const own = name === 'markers' ? [] : await shapesOf(element, style, parts[name], outline, name === 'stroke' ? dots : [], matrix);
        nodes.push(...(name === 'markers' ? marks : layerOf(await cut(own, around.clip))));
      }

      return nodes;
    } catch (cause) {
      if (!(cause instanceof NoSuchPaint)) {
        throw cause;
      }

      return partOf(element, around, cause.message);
    }
  }

  function contextOf(element: SVGGraphicsElement, style: CSSStyleDeclaration, context: PaintContext | undefined): PaintContext | undefined {
    try {
      return { ...paintsOf(element, style, context), matrix: matrixOf(element) };
    } catch (cause) {
      if (!(cause instanceof NoSuchPaint)) {
        throw cause;
      }

      if (element.querySelector('[fill^="context-"], [stroke^="context-"]')) {
        missing.add(`${cause.message} in repeated parts`);
      }

      return undefined;
    }
  }

  function layerOf(shapes: readonly VectorShape[]): SvgNode[] {
    return shapes.length ? [{ kind: 'shapes', shapes: [...shapes] }] : [];
  }

  function paintsOf(element: SVGGraphicsElement, style: CSSStyleDeclaration, context: PaintContext | undefined): Pick<PaintContext, 'fill' | 'stroke'> {
    return {
      fill: paints.paintOf(style.fill, Number(style.fillOpacity), element, context),
      stroke: lengthIn(style.strokeWidth, diagonalOf(element)) > 0 ? paints.paintOf(style.stroke, Number(style.strokeOpacity), element, context) : undefined
    };
  }

  async function shapesOf(
    element: SVGGeometryElement, style: CSSStyleDeclaration, { fill, stroke: line }: Pick<PaintContext, 'fill' | 'stroke'>,
    outline: PlacedGeometry | undefined, dots: readonly { x: number; y: number }[], matrix: ShapeMatrix
  ): Promise<VectorShape[]> {
    const width = lengthIn(style.strokeWidth, diagonalOf(element));
    // The page does not stretch such a line; others that it stretches more one way than the other are areas.
    const fixed = style.vectorEffect === 'non-scaling-stroke';
    const stretched = !fixed && !isEven(matrix);
    const make = async ({ geometry, x, y }: PlacedGeometry, paint: { fill?: SvgPaint; stroke?: SvgPaint }, look?: Omit<NonNullable<VectorShape['stroke']>, 'color' | 'width'>) => {
      /** A gradient in the space of the geometry, which its placement takes along. */
      const local = (paint: Paint) => movedPaint(paint, [1, 0, 0, 1, -x, -y]);
      const { alpha } = (paint.fill ?? paint.stroke)!;
      const shape: VectorShape = {
        id: crypto.randomUUID(), geometry, matrix: [1, 0, 0, 1, 0, 0], ...(paint.fill && { fill: local(paint.fill.color) }),
        ...(paint.stroke && { stroke: { color: local(paint.stroke.color), width, ...look } })
      };
      const own = stretched && paint.stroke ? await outlined(shape, 'line') : [shape];
      return own.map((shape): VectorShape => {
        const placed = transformShape(shape, multiplyMatrix(matrix, [1, 0, 0, 1, x, y]));
        return {
          ...placed, ...(placed.stroke && fixed && { stroke: { ...placed.stroke, width } }), ...(alpha < 1 && { opacity: alpha })
        };
      });
    };
    const all = async (parts: Promise<VectorShape[]>[]) => (await Promise.all(parts)).flat();
    const cap = style.strokeLinecap as 'butt' | 'round' | 'square';
    // The ends of a line that goes nowhere are all there is of it.
    const ends = line && cap !== 'butt'
      ? await all(dots.map(({ x, y }) => make({ geometry: { kind: cap === 'round' ? 'ellipse' : 'rect', width, height: width }, x: x - width / 2, y: y - width / 2 }, { fill: line })))
      : [];
    if (!outline || (!fill && !line)) {
      return ends;
    }

    const { geometry } = outline;
    const dash = line && paints.dashOf(style, width, element, geometry);
    const join = joinOf(style, geometry);
    const look = { ...(dash && { dash }), ...(cap !== 'round' && { cap }), ...(join && { join }) };
    const evenOdd = geometry.kind === 'path' && style.fillRule === 'evenodd';
    const order = orderOf(style);
    const under = order.indexOf('stroke') < order.indexOf('fill');
    // Shapes fill by the nonzero rule, so the area by the other one gets an outline of its own.
    const area = evenOdd && fill ? await evenOddArea(geometry) : geometry;
    if (fill && line && (evenOdd || under || fill.alpha < 1 || line.alpha < 1)) {
      // The line is a shape of its own, where the two have other outlines, another order or let through on their own.
      const filled = area ? await make({ ...outline, geometry: area }, { fill }) : [];
      const lined = [...await make(outline, { stroke: line }, look), ...ends];
      return under ? [...lined, ...filled] : [...filled, ...lined];
    }

    return [...(area ? await make({ ...outline, geometry: area }, { ...(fill && { fill }), ...(line && { stroke: line }) }, look) : []), ...ends];
  }

  /** How the corners of a line look; undefined for round ones. */
  function joinOf(style: CSSStyleDeclaration, geometry: VectorGeometry): 'bevel' | 'miter' | undefined {
    if (style.strokeLinejoin === 'round') {
      return undefined;
    }

    const limit = Number(style.strokeMiterlimit);
    if (style.strokeLinejoin === 'bevel') {
      return 'bevel';
    }

    if (limit !== miterLimit) {
      const reaches = cornerReaches(geometry);
      if (reaches.every((reach) => reach > limit)) {
        return 'bevel';
      }

      if (reaches.some((reach) => (reach > limit) !== (reach > miterLimit))) {
        missing.add('corners with such points');
      }
    }

    return 'miter';
  }

  /** The marks on the points of a line, each with what is in it where the browser puts it. */
  async function marksOf(element: SVGGeometryElement, style: CSSStyleDeclaration, context: PaintContext, around: Around): Promise<SvgNode[]> {
    const given = [style.markerStart, style.markerMid, style.markerEnd].map((marker) => {
      const id = /^url\(["']?#([^"')]+)["']?\)$/.exec(marker ?? '')?.[1];
      const found = id === undefined ? null : root.getElementById(id);
      return found && isSvg(found, 'marker') && !around.marks?.includes(found) ? (found as SVGMarkerElement) : undefined;
    });
    if (!given.some(Boolean) || !['path', 'line', 'polyline', 'polygon'].includes(element.localName)) {
      return [];
    }

    const parent = element.parentElement as unknown as SVGGraphicsElement;
    const back = invertMatrix(matrixOf(parent));
    const vertices = verticesOf(element, style);
    const nodes: SvgNode[] = [];
    if (!back || (marked += vertices.length) > maxMarks) {
      return nodes;
    }

    const width = lengthIn(style.strokeWidth, diagonalOf(element));
    const across = style.vectorEffect === 'non-scaling-stroke' ? 1 / Math.sqrt(Math.abs(context.matrix[0] * context.matrix[3] - context.matrix[1] * context.matrix[2])) : 1;
    const place = async (marker: SVGMarkerElement, { at, into, out }: typeof vertices[number], first: boolean) => {
      const box = marker.viewBox.baseVal;
      const [columns, rows] = [marker.markerWidth.baseVal.value, marker.markerHeight.baseVal.value];
      if (!(columns > 0) || !(rows > 0) || (marker.hasAttribute('viewBox') && (!box.width || !box.height))) {
        return;
      }

      // Halfway from the direction it comes from to the one it goes on in, the shorter way around.
      const [from, to] = [into ?? out ?? { x: 1, y: 0 }, out ?? into ?? { x: 1, y: 0 }].map(({ x, y }) => Math.atan2(y, x)) as [number, number];
      const along = (from + to) / 2 + (Math.abs(from - to) > Math.PI + 1e-9 ? Math.PI : 0);
      const orient = marker.getAttribute('orient') ?? '0';
      const angle = orient.startsWith('auto')
        ? along + (orient === 'auto-start-reverse' && first ? Math.PI : 0)
        : (marker.orientAngle.baseVal.value * Math.PI) / 180;
      const size = marker.markerUnits.baseVal === SVGMarkerElement.SVG_MARKERUNITS_USERSPACEONUSE ? 1 : width * across;
      if (!(size > 0)) {
        return;
      }

      const [cos, sin] = [Math.cos(angle) * size, Math.sin(angle) * size];
      const document = root.ownerDocument;
      const [spot, shift, content] = [document.createElementNS(svgSpace, 'g'), document.createElementNS(svgSpace, 'g'), document.createElementNS(svgSpace, 'svg')];
      const own = view.getComputedStyle(marker);
      // It has the look of where it was made, not of where it is put.
      inherited.forEach((name) => spot.style.setProperty(name, own.getPropertyValue(name)));
      spot.setAttribute('transform', `matrix(${multiplyMatrix(multiplyMatrix(back, context.matrix), [cos, sin, -sin, cos, at.x, at.y]).join(' ')})`);
      Object.entries({ width: columns, height: rows, viewBox: marker.getAttribute('viewBox'), preserveAspectRatio: marker.getAttribute('preserveAspectRatio') })
        .forEach(([name, value]) => value !== null && content.setAttribute(name, String(value)));
      content.style.overflow = own.overflowX;
      content.append(...[...marker.childNodes].map((node) => node.cloneNode(true)));
      shift.append(content);
      spot.append(shift);
      element.after(spot);
      const reference = applyMatrix(
        multiplyMatrix(invertMatrix(matrixOf(shift))!, matrixOf(content)), { x: marker.refX.baseVal.value, y: marker.refY.baseVal.value }
      );
      shift.setAttribute('transform', `translate(${-reference.x} ${-reference.y})`);
      nodes.push(...await read(spot, { ...around, context, marks: [...(around.marks ?? []), marker] }));
    };
    const [start, middle, end] = given;
    for (const [index, vertex] of vertices.entries()) {
      const markers = [index === 0 && start, index > 0 && index < vertices.length - 1 && middle, index === vertices.length - 1 && end];
      for (const [turn, marker] of markers.entries()) {
        if (marker) {
          await place(marker, vertex, turn === 0);
        }
      }
    }

    return nodes;
  }

  /** Text as text, or as the browser paints it where the text tool cannot have it so. */
  async function writtenOf(element: SVGTextElement, around: Around): Promise<SvgNode[]> {
    if (!letters) {
      return partOf(element, around, 'text');
    }

    const lacking = new Set<string>();
    try {
      const shapes = await textOf(root, element, view, letters, (element, style) => {
        const { fill, stroke } = paintsOf(element, style, around.context);
        const width = lengthIn(style.strokeWidth, diagonalOf(element));
        if (fill && stroke && (fill.alpha < 1 || stroke.alpha < 1 || orderOf(style)[0] !== 'fill') || (stroke && (style.strokeDasharray !== 'none' || !isEven(matrixOf(element))))) {
          throw new NoSuchPaint('text');
        }

        return {
          fill, alpha: (fill ?? stroke)?.alpha ?? 1,
          stroke: stroke && {
            color: stroke.color, width, ...(style.strokeLinecap !== 'round' && { cap: style.strokeLinecap as 'butt' | 'square' }),
            ...(style.strokeLinejoin !== 'round' && { join: style.strokeLinejoin === 'bevel' ? 'bevel' as const : 'miter' as const })
          }
        };
      }, (font) => lacking.add(`font ${font}`));
      lacking.forEach((font) => missing.add(font));
      return layerOf(await cut(shapes, around.clip));
    } catch (cause) {
      if (!(cause instanceof NoSuchPaint)) {
        throw cause;
      }

      return partOf(element, around, 'text');
    }
  }

  /** A picture in the file as a layer of its own. */
  async function imageOf(element: SVGImageElement, style: CSSStyleDeclaration, around: Around): Promise<SvgNode[]> {
    const { clip } = around;
    const href = element.href.baseVal.trim();
    if (!href.startsWith('data:')) {
      if (element.hasAttribute(awayName)) {
        missing.add('pictures that are not in the file');
      }

      return [];
    }

    const file = await fetch(href).then((response) => response.blob()).catch(() => undefined);
    const bitmap = file && !/svg/.test(file.type) ? await createImageBitmap(file).catch(() => undefined) : undefined;
    const box = imageBoxOf(element, style, bitmap);
    const { align, meetOrSlice } = element.preserveAspectRatio.baseVal;
    if (!bitmap) {
      return partOf(element, around, 'drawings within the file');
    }

    if (!file || !(box.width > 0) || !(box.height > 0)) {
      return [];
    }

    const { width: columns, height: rows } = bitmap;
    bitmap.close();
    let [x, y] = [box.width / columns, box.height / rows];
    const whole = align === SVGPreserveAspectRatio.SVG_PRESERVEASPECTRATIO_NONE;
    if (!whole) {
      x = y = meetOrSlice === SVGPreserveAspectRatio.SVG_MEETORSLICE_SLICE ? Math.max(x, y) : Math.min(x, y);
    }

    // From XMINYMIN on they count through the places from left to right, then from top to bottom.
    const place = whole ? 0 : align - SVGPreserveAspectRatio.SVG_PRESERVEASPECTRATIO_XMINYMIN;
    const [left, top] = [box.x + ((box.width - columns * x) * (place % 3)) / 2, box.y + ((box.height - rows * y) * Math.floor(place / 3)) / 2];
    const matrix = multiplyMatrix(matrixOf(element), [x, 0, 0, y, left, top]);
    const corners = [[0, 0], [columns, 0], [columns, rows], [0, rows]].map(([x, y]) => applyMatrix(matrix, { x: x!, y: y! }));
    const cutOff = columns * x > box.width * 1.001 || rows * y > box.height * 1.001 ||
      (clip && !(clip.isBox && corners.every(({ x, y }) => x >= clip.box.left - 0.01 && x <= clip.box.right + 0.01 && y >= clip.box.top - 0.01 && y <= clip.box.bottom + 0.01)));
    // What is cut, or shown in hard pixels, is as the browser has it.
    return cutOff || style.imageRendering !== 'auto'
      ? partOf(element, around, 'cut pictures', false, false)
      : [{ kind: 'picture', file, width: columns, height: rows, matrix, name: element.id || undefined }];
  }

  /** The box a picture is put in, which has the size of the picture where nothing else is said. */
  function imageBoxOf(element: SVGImageElement, style: CSSStyleDeclaration, bitmap: ImageBitmap | undefined) {
    const { width: wide, height: high } = viewOf(element);
    const given = [[style.width, wide], [style.height, high]].map(([value, whole]) => (/^-?[\d.]/.test(value as string) ? lengthIn(value as string, whole as number) : undefined));
    const [columns, rows] = [bitmap?.width ?? 0, bitmap?.height ?? 0];
    const width = given[0] ?? (given[1] !== undefined && rows ? (given[1] * columns) / rows : columns);
    return { x: element.x.baseVal.value, y: element.y.baseVal.value, width, height: given[1] ?? (given[0] !== undefined && columns ? (given[0] * rows) / columns : rows) };
  }

  function partOf(element: Element, { masked }: Around, what: string, behind = false, tell = true): SvgNode[] {
    const part: SvgNode = { kind: 'part', parts: [element], behind, what: tell ? [what] : [] };
    return masked ? withLook([part], { mask: coverageOf(masked, width, height) }) : [part];
  }

  /** The area that clips `element`, undefined if none does, or `picture` where that is no outline. */
  async function clipAreaOf(element: SVGGraphicsElement | SVGClipPathElement, clipPath: string, matrix = matrixOf(element as SVGGraphicsElement), depth = 0): Promise<ClipArea | 'picture' | undefined> {
    if (!clipPath || clipPath === 'none') {
      return undefined;
    }

    const id = /^url\(["']?#([^"')]+)["']?\)$/.exec(clipPath)?.[1];
    const found = id === undefined ? undefined : root.getElementById(id);
    if (!found) {
      return id === undefined ? 'picture' : undefined;
    }

    if (!isSvg(found, 'clipPath') || depth > maxDepth) {
      return undefined;
    }

    const path = found as SVGClipPathElement;
    const own = unitsOf(element, path.clipPathUnits.baseVal, multiplyMatrix(matrix, localMatrixOf(path)));
    if (!own) {
      return nothing;
    }

    const style = view.getComputedStyle(path);
    if (style.display === 'none') {
      return undefined;
    }

    const outer = await clipAreaOf(path, style.clipPath, own, depth + 1);
    const area = await areaOfChildren(path, own, depth, (style) => style.clipRule);
    return area === 'picture' || outer === 'picture' ? 'picture' : sharedArea(area, outer);
  }

  /** The area that a mask leaves of `element` where it only leaves all or nothing, or `picture` for any other. */
  async function maskAreaOf(element: SVGGraphicsElement, style: CSSStyleDeclaration): Promise<ClipArea | 'picture' | undefined> {
    const given = style.getPropertyValue('mask-image') && style.getPropertyValue('mask-image') !== 'none' ? style.getPropertyValue('mask-image') : style.mask;
    if (!given || given === 'none' || given.startsWith('none ')) {
      return undefined;
    }

    const id = /^url\(["']?#([^"')]+)["']?\)/.exec(given)?.[1];
    const found = id === undefined ? undefined : root.getElementById(id);
    if (!found || !isSvg(found, 'mask')) {
      return id === undefined ? 'picture' : undefined;
    }

    const mask = found as SVGMaskElement;
    const maskStyle = view.getComputedStyle(mask);
    if (!['', 'match-source'].includes(style.getPropertyValue('mask-mode')) || (maskStyle.getPropertyValue('mask-image') !== 'none' && maskStyle.getPropertyValue('mask-image'))) {
      return 'picture';
    }

    const matrix = matrixOf(element);
    const [region, base] = [unitsOf(element, mask.maskUnits.baseVal, matrix), unitsOf(element, mask.maskContentUnits.baseVal, matrix)];
    if (!region || !base) {
      return nothing;
    }

    const byAlpha = maskStyle.getPropertyValue('mask-type') === 'alpha';
    const area = await areaOfChildren(mask, base, 0, (style) => style.fillRule, (style) => {
      const { color, alpha } = paints.colorOf(style.fill, Number(style.fillOpacity)) ?? {};
      return alpha === 1 && (byAlpha || color === '#ffffff');
    });
    if (area === 'picture') {
      return area;
    }

    const boxed = mask.maskUnits.baseVal === SVGUnitTypes.SVG_UNIT_TYPE_OBJECTBOUNDINGBOX;
    const measure = (name: 'x' | 'y' | 'width' | 'height') => {
      const { baseVal } = mask[name];
      return boxed && baseVal.unitType === SVGLength.SVG_LENGTHTYPE_PERCENTAGE ? baseVal.valueInSpecifiedUnits / 100 : baseVal.value;
    };
    const [x, y, w, h] = [measure('x'), measure('y'), measure('width'), measure('height')];
    return sharedArea(area, boxArea([[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([x, y]) => applyMatrix(region, { x: x!, y: y! }))));
  }

  /** The area of all that `parent` holds, whose space is `matrix`; `picture` for more than plain outlines that `counts` lets in. */
  async function areaOfChildren(
    parent: Element, matrix: ShapeMatrix, depth: number, ruleOf: (style: CSSStyleDeclaration) => string, counts?: (style: CSSStyleDeclaration) => boolean
  ): Promise<ClipArea | 'picture'> {
    const areas: ClipArea[] = [];
    for (const child of parent.children) {
      if (child.namespaceURI !== svgSpace || hidden.has(child.localName) || !('getScreenCTM' in child)) {
        continue;
      }

      const element = child as SVGGraphicsElement;
      const style = view.getComputedStyle(element);
      if (style.display === 'none') {
        continue;
      }

      const own = multiplyMatrix(matrix, localMatrixOf(element));
      const outer = await clipAreaOf(element, style.clipPath, own, depth + 1);
      const changed = counts && (Number(style.opacity) < 1 || style.filter !== 'none' || style.mixBlendMode !== 'normal' || (style.mask && !style.mask.startsWith('none')));
      let area: ClipArea | 'picture' | undefined;
      if (outer === 'picture' || changed) {
        return 'picture';
      } else if (!counts && element.localName === 'g' && !element.hasAttribute(useName)) {
        // Only shapes may clip, and copies of them.
        continue;
      } else if (element.localName === 'g') {
        area = await areaOfChildren(element, own, depth, ruleOf, counts);
      } else if (style.visibility !== 'visible') {
        continue;
      } else if (!(element instanceof (view as unknown as typeof globalThis).SVGGeometryElement)) {
        return 'picture';
      } else if (counts && (!counts(style) || (style.stroke !== 'none' && lengthIn(style.strokeWidth, diagonalOf(element)) > 0))) {
        return 'picture';
      } else {
        const { outline } = geometryOf(element, style);
        const geometry = outline && (outline.geometry.kind === 'path' && ruleOf(style) === 'evenodd' ? await evenOddArea(outline.geometry) : outline.geometry);
        if (outline && geometry) {
          area = await coveredArea([{ id: '', geometry, matrix: multiplyMatrix(own, [1, 0, 0, 1, outline.x, outline.y]), fill: '#000000' }]);
        }
      }

      if (area === 'picture') {
        return area;
      }

      const left = area && await sharedArea(area, outer);
      if (left) {
        areas.push(left);
      }
    }

    return areas.length === 1 ? areas[0]! : areas.length ? coveredArea(areas.map(shapeOfArea)) : nothing;
  }

  /** The space that the units of what `element` names stand for; undefined for shares of a box without a size. */
  function unitsOf(element: SVGGraphicsElement | SVGClipPathElement, units: number, matrix: ShapeMatrix): ShapeMatrix | undefined {
    if (units !== SVGUnitTypes.SVG_UNIT_TYPE_OBJECTBOUNDINGBOX) {
      return matrix;
    }

    const { x, y, width, height } = 'getBBox' in element ? element.getBBox() : { x: 0, y: 0, width: 0, height: 0 };
    return width && height ? multiplyMatrix(matrix, [width, 0, 0, height, x, y]) : undefined;
  }

  /** The part of the page that a view within the file shows. */
  function viewAreaOf(element: SVGSVGElement): ClipArea {
    const parent = matrixOf(element.parentElement as unknown as SVGGraphicsElement);
    const matrix = multiplyMatrix(parent, localMatrixOf(element));
    const [x, y, w, h] = [element.x.baseVal.value, element.y.baseVal.value, element.width.baseVal.value, element.height.baseVal.value];
    return boxArea([[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([x, y]) => applyMatrix(matrix, { x: x!, y: y! })));
  }

  /** What `element` does to its own space, wherever that is said. */
  function localMatrixOf(element: SVGGraphicsElement | SVGClipPathElement): ShapeMatrix {
    return ownMatrixOf(view.getComputedStyle(element), element.transform) ?? [1, 0, 0, 1, 0, 0];
  }

  function blendOf(style: CSSStyleDeclaration): { blend?: string } {
    const { mixBlendMode: blend } = style;
    if (!blend || blend === 'normal') {
      return {};
    }

    const known = blend === 'plus-lighter' ? 'linear-dodge' : blend;
    if (!blendNames.has(known)) {
      missing.add('such blend modes');
      return {};
    }

    return { blend: known };
  }

  /** `nodes` with their parts painted, a few at a time. */
  async function painted(nodes: readonly SvgNode[]): Promise<SvgNode[]> {
    const parts = partsIn(nodes);
    const pictures = new Map<SvgNode, SvgNode | undefined>();
    let next = 0;
    const work = async () => {
      while (next < parts.length) {
        const node = parts[next++]!;
        pictures.set(node, await paintedPart(node));
      }
    };
    await Promise.all(Array.from({ length: paintersAtOnce }, work));
    return withPictures(nodes);

    function withPictures(nodes: readonly SvgNode[]): SvgNode[] {
      return nodes.flatMap((node): SvgNode[] => {
        if (node.kind === 'folder') {
          const inside = withPictures(node.nodes);
          return inside.length ? [{ ...node, nodes: inside }] : [];
        }

        return node.kind === 'part' ? [pictures.get(node)].filter((picture) => picture !== undefined) : [node];
      });
    }
  }

  async function paintedPart({ parts, behind, what, kind: _, ...look }: PartNode): Promise<SvgNode | undefined> {
    try {
      const picture = await painter.paint(parts, behind);
      if (!picture) {
        return undefined;
      }

      const { file, left, top, width, height, scale } = picture;
      what.forEach((name) => pictured.add(name));
      return { ...look, kind: 'picture', file, width, height, matrix: [1 / scale, 0, 0, 1 / scale, left, top] };
    } catch {
      (what.length ? what : ['cut pictures']).forEach((name) => missing.add(name));
      return undefined;
    }
  }
}

type PartNode = Extract<SvgNode, { kind: 'part' }>;

function partsIn(nodes: readonly SvgNode[]): PartNode[] {
  return nodes.flatMap((node) => (node.kind === 'part' ? [node] : node.kind === 'folder' ? partsIn(node.nodes) : []));
}

/** How many parts are painted at once: the pictures of a large file take many megabytes each. */
const paintersAtOnce = 4;

/** What an element gets from those it is in: the area they leave of it, and the paints its own may ask for. */
type Around = {
  clip: ClipArea | undefined;
  /** What masks leave of it, which `clip` is within; what the browser paints of it does not have those. */
  masked?: ClipArea | undefined;
  context: PaintContext | undefined;
  /** The marks it is in, which are not put on themselves. */
  marks?: readonly Element[];
};

/** What of an element comes first, bottom to top. */
function orderOf(style: CSSStyleDeclaration): ('fill' | 'stroke' | 'markers')[] {
  const all = ['fill', 'stroke', 'markers'] as const;
  const given = style.getPropertyValue('paint-order').split(/\s+/);
  return [...all].sort((a, b) => (given.includes(a) ? given.indexOf(a) : 3) - (given.includes(b) ? given.indexOf(b) : 3));
}

/** Whether `matrix` makes everything as much larger every way. */
function isEven([a, b, c, d]: ShapeMatrix) {
  const [x, y] = [Math.hypot(a, b), Math.hypot(c, d)];
  return Math.abs(x - y) <= 1e-4 * Math.max(x, y) && Math.abs(a * c + b * d) <= 1e-4 * x * y;
}

/** Marks a picture that is not in the file. */
const awayName = 'data-taper-away';
const nothing: ClipArea = { contours: [], box: { left: 0, top: 0, right: 0, bottom: 0 }, isBox: false };

function shapeOfArea({ contours }: ClipArea): VectorShape {
  return {
    id: '', matrix: [1, 0, 0, 1, 0, 0], fill: '#000000', geometry: {
      kind: 'path', subpaths: contours.map(({ start, curves }) => ({
        closed: true, nodes: [start, ...curves.map(([, , end]) => end)].map(({ x, y }, index) => {
          const [into, out] = [curves[index - 1]?.[1], curves[index]?.[0]];
          return { x, y, ...(into && { in: into }), ...(out && { out }) };
        })
      }))
    }
  };
}

const containers = new Set(['g', 'svg', 'a', 'switch']);
/** What is there to be used by other parts, or to be read, and shows nothing by itself. */
const hidden = new Set([
  'defs', 'symbol', 'clipPath', 'mask', 'pattern', 'marker', 'linearGradient', 'radialGradient', 'filter', 'style', 'script', 'title', 'desc',
  'metadata', 'animate', 'animateTransform', 'animateMotion', 'set', 'view'
]);
/** What an element takes over from the one it is in. */
const inherited = [
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin',
  'stroke-miterlimit', 'color', 'clip-rule', 'paint-order', 'visibility', 'font-family', 'font-size', 'font-style', 'font-weight', 'marker-start', 'marker-mid', 'marker-end',
  'color-interpolation'
];
const blendNames = new Set([
  'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation',
  'color', 'luminosity', 'linear-dodge'
]);
/** Marks in one file, and clips within clips, that are followed. */
const maxMarks = 20_000;
const maxDepth = 8;
