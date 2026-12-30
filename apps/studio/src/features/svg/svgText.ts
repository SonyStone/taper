import type { Point } from '@taperpaint/core/camera';
import { isGradient, type Paint } from '@taperpaint/core/vectorPaint';
import { multiplyMatrix, placeShape, type ShapeMatrix, type VectorShape } from '@taperpaint/core/vectorShapes';
import { lineRuler } from '@taperpaint/core/vectorTextLine';
import type { ForeignText, TextSource } from '../text';
import { geometryOf } from './svgGeometry';
import { isSvg, target } from './svgPage';
import { lengthIn, matrixOf, NoSuchPaint, ownMatrixOf, type SvgPaint } from './svgPaint';

/** What the letters of a `text` element are painted with. */
type TextPaint = { fill: SvgPaint | undefined; stroke: NonNullable<VectorShape['stroke']> | undefined; alpha: number };

/** Letters that follow each other in one look. */
type Run = { text: string; from: Point; to: Point; look: Look; paint: TextPaint };
type Look = Required<Pick<TextSource, 'font' | 'size' | 'italic' | 'underline' | 'strike' | 'tracking'>> & { weight: number };
/** Runs on one baseline without a space between them. */
type Line = { runs: Run[]; align: TextSource['align']; at: Point };

/**
 * `element` as text of the drawing, a shape for all lines that belong together. The page tells which letters it has and where
 * they stand, and `text` sets them; one whose font is not to be had is in another, whose name `lacks` receives. Throws a
 * {@link NoSuchPaint} for text that would look different in more than that.
 */
export async function textOf(
  root: SVGSVGElement, element: SVGTextElement, view: Window, text: ForeignText,
  paintsOf: (element: SVGGraphicsElement, style: CSSStyleDeclaration) => TextPaint, lacks: (font: string) => void
): Promise<VectorShape[]> {
  const pixels = () => new NoSuchPaint('text');
  const letters = lettersOf(element, view);
  if (!letters.length) {
    return [];
  }

  if (letters.length !== element.getNumberOfChars()) {
    throw pixels();
  }

  const all = letters.map(({ letter }) => letter).join('');
  if (rightToLeft.test(all) || /\p{Emoji_Presentation}/u.test(all)) {
    throw pixels();
  }

  const path = pathUnder(element);
  const runs: Run[] = [];
  for (let start = 0; start < letters.length;) {
    const { parent } = letters[start]!;
    let end = start + 1;
    while (end < letters.length && letters[end]!.parent === parent && (path || goesOn(end))) {
      end++;
    }

    if (!path && Math.abs(element.getRotationOfChar(start)) > 0.01) {
      throw pixels();
    }

    const style = view.getComputedStyle(parent);
    if (style.visibility === 'visible') {
      runs.push({
        text: all.slice(start, end), from: pointOf(element.getStartPositionOfChar(start)), to: pointOf(element.getEndPositionOfChar(end - 1)),
        look: await lookOf(parent, style), paint: paintsOf(parent as SVGGraphicsElement, style)
      });
    }

    start = end;
  }

  if (!runs.length) {
    return [];
  }

  const matrix = matrixOf(element);
  if (path) {
    return [await onPath(path, runs, matrix)];
  }

  const shapes: VectorShape[] = [];
  for (const lines of blocksOf(linesOf(runs, (run) => alignOf(run)))) {
    shapes.push(await blockOf(lines, matrix));
  }

  return shapes;

  /** Whether the letter at `index` stands where the one before it ends. */
  function goesOn(index: number) {
    const [before, after] = [element.getEndPositionOfChar(index - 1), element.getStartPositionOfChar(index)];
    const size = parseFloat(view.getComputedStyle(letters[index]!.parent).fontSize);
    return Math.hypot(after.x - before.x, after.y - before.y) < size * slack && Math.abs(element.getRotationOfChar(index) - element.getRotationOfChar(index - 1)) < 0.01;
  }

  async function lookOf(parent: Element, style: CSSStyleDeclaration): Promise<Look> {
    const size = parseFloat(style.fontSize);
    const lines = new Set<string>();
    for (let at: Element | null = parent; at && at !== root.parentElement; at = at.parentElement) {
      view.getComputedStyle(at).textDecorationLine.split(' ').forEach((line) => lines.add(line));
    }

    const plain = [
      [style.fontVariantCaps, 'normal'], [style.fontFeatureSettings, 'normal'], [style.fontVariationSettings, 'normal'], [style.fontVariantNumeric, 'normal'],
      [style.fontStretch, '100%'], [style.wordSpacing, '0px'], [style.writingMode, 'horizontal-tb']
    ].every(([value, usual]) => !value || value === usual);
    if (!plain || !(size > 0) || lines.has('overline') || element.querySelector('[textLength], [rotate]') || element.hasAttribute('textLength') || element.hasAttribute('rotate')) {
      throw pixels();
    }

    const [weight, italic] = [Math.round(Number(style.fontWeight)) || 400, /^(?:italic|oblique)/.test(style.fontStyle)];
    const { font, lacks: lacking } = await text.fontFor(familiesOf(style.fontFamily), { weight, italic });
    if (lacking !== undefined) {
      lacks(lacking);
    }

    return {
      font, size, weight, italic, underline: lines.has('underline'), strike: lines.has('line-through'),
      tracking: style.letterSpacing === 'normal' ? 0 : Math.max(-1, Math.min(10, lengthIn(style.letterSpacing, size) / size))
    };
  }

  function alignOf(run: Run): TextSource['align'] {
    const index = runs.indexOf(run);
    const start = runs.slice(0, index).reduce((sum, { text }) => sum + text.length, 0);
    return aligns[view.getComputedStyle(letters[Math.min(start, letters.length - 1)]!.parent).getPropertyValue('text-anchor')] ?? 'left';
  }

  /** `lines` as one text whose first baseline is where the page has it. */
  async function blockOf(lines: readonly Line[], matrix: ShapeMatrix): Promise<VectorShape> {
    const [first, second] = lines as [Line, Line?];
    const [main] = first.runs as [Run];
    const { source, paint } = sourceOf(lines.flatMap(({ runs }, index) => [...(index ? [undefined] : []), ...runs]), first.align, second ? (second.at.y - first.at.y) / main.look.size : 1.2);
    const { geometry } = await text.set(source);
    const share = { left: 0, center: 0.5, right: 1 }[first.align];
    const corner: ShapeMatrix = [1, 0, 0, 1, first.at.x - geometry.width * share, first.at.y - geometry.typeset!.baseline * geometry.size];
    return placeShape({ id: crypto.randomUUID(), geometry, matrix: [1, 0, 0, 1, 0, 0], ...paint }, multiplyMatrix(matrix, corner));
  }

  /** The words of `runs`, where nothing stands for a new line, and their looks. */
  function sourceOf(runs: readonly (Run | undefined)[], align: TextSource['align'], lineHeight: number) {
    const main = runs.reduce((longest, run) => (run && run.text.length > (longest?.text.length ?? 0) ? run : longest), undefined)!;
    const { weight, italic, underline, strike, tracking, ...rest } = main.look;
    const color = (paint: TextPaint) => (paint.fill && !isGradient(paint.fill.color) ? paint.fill.color : null);
    const spans: NonNullable<TextSource['spans']> = [];
    let all = '';
    for (const run of runs) {
      if (!run) {
        all += '\n';
        continue;
      }

      const own = Object.fromEntries((Object.keys(run.look) as (keyof Look)[]).filter((key) => run.look[key] !== main.look[key]).map((key) => [key, run.look[key]]));
      const fill = color(run.paint) !== color(main.paint) ? { fill: color(run.paint) } : {};
      if (Object.keys({ ...own, ...fill }).length) {
        spans.push({ start: all.length, end: all.length + run.text.length, ...own, ...fill });
      }

      all += run.text;
    }

    const source: TextSource = {
      ...rest, text: all, align, width: 0, lineHeight: Math.max(0.1, Math.min(10, lineHeight)), ...(weight === 700 ? { bold: true } : weight !== 400 && { weight }),
      ...(italic && { italic }), ...(underline && { underline }), ...(strike && { strike }), ...(tracking && { tracking }), ...(spans.length && { spans })
    };
    const { fill, stroke, alpha } = main.paint;
    return { source, paint: { ...(fill && { fill: fill.color }), ...(stroke && { stroke }), ...(alpha < 1 && { opacity: alpha }) } };
  }

  /** The only `textPath` of a text that has nothing else, and the line it is on. */
  function pathUnder(element: SVGTextElement): { nodes: ReturnType<typeof nodesOf>; path: SVGTextPathElement } | undefined {
    const paths = element.querySelectorAll('textPath');
    if (!paths.length) {
      return undefined;
    }

    const [path] = paths as unknown as [SVGTextPathElement];
    const used = target(root, path);
    const nodes = used && nodesOf(used);
    if (paths.length > 1 || !nodes || path.getAttribute('side') === 'right' || path.hasAttribute('path') || letters.some(({ parent }) => !path.contains(parent)) ||
      element.querySelector('[x], [y], [dx], [dy]')) {
      throw pixels();
    }

    return { nodes, path };
  }

  function nodesOf(used: Element) {
    if (!(used instanceof (view as unknown as typeof globalThis).SVGGeometryElement)) {
      return undefined;
    }

    const style = view.getComputedStyle(used);
    const { outline } = geometryOf(used, style);
    const shape = outline && placeShape({ id: '', matrix: [1, 0, 0, 1, 0, 0], geometry: outline.geometry }, multiplyMatrix(ownMatrixOf(style, used.transform) ?? [1, 0, 0, 1, 0, 0], [1, 0, 0, 1, outline.x, outline.y]));
    const { geometry, matrix } = shape ?? {};
    // One line only, that nothing but its own points place.
    return geometry?.kind === 'path' && geometry.subpaths.length === 1 && matrix!.every((value, index) => Math.abs(value - [1, 0, 0, 1, 0, 0][index]!) < 1e-9)
      ? geometry.subpaths[0]
      : undefined;
  }

  async function onPath({ nodes, path }: NonNullable<ReturnType<typeof pathUnder>>, runs: readonly Run[], matrix: ShapeMatrix): Promise<VectorShape> {
    if (runs.slice(1).some((run) => !joins(runs[0]!, run))) {
      throw pixels();
    }

    const { closed, nodes: points } = nodes!;
    const { whole } = lineRuler({ closed, nodes: points });
    const { baseVal } = path.startOffset;
    const offset = baseVal.unitType === SVGLength.SVG_LENGTHTYPE_PERCENTAGE ? baseVal.valueInSpecifiedUnits / 100 : baseVal.value / whole;
    const align = alignOf(runs[0]!);
    const { source, paint } = sourceOf(runs, align, 1.2);
    const { geometry } = await text.set({ ...source, line: { closed, nodes: points, at: Math.max(0, Math.min(1, offset)) } });
    // Letters over the ends of the line are not shown, and would be here.
    const start = offset * whole - geometry.width * { left: 0, center: 0.5, right: 1 }[align];
    if (!(whole > 0) || offset < 0 || offset > 1 || (!closed && (start < -slack * geometry.size || start + geometry.width > whole + slack * geometry.size))) {
      throw pixels();
    }

    return placeShape({ id: crypto.randomUUID(), geometry, matrix: [1, 0, 0, 1, 0, 0], ...paint }, matrix);
  }
}

/** The letters an element shows, one for each unit of text, with the element each is in. Spaces are as the page has them. */
function lettersOf(element: Element, view: Window): { letter: string; parent: Element }[] {
  const letters: { letter: string; parent: Element; kept: boolean }[] = [];
  const visit = (parent: Element) => {
    const style = view.getComputedStyle(parent);
    const kept = /pre|break-spaces/.test(style.whiteSpace);
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
        for (const letter of (node.nodeValue ?? '').replace(/\r\n?/g, '\n').split('')) {
          const space = /[\t\n ]/.test(letter);
          const last = letters.at(-1);
          if (kept || !space || (last && !(last.letter === ' ' && !last.kept))) {
            letters.push({ letter: space ? ' ' : letter, parent, kept });
          }
        }
      } else if (node.nodeType === Node.ELEMENT_NODE && ['tspan', 'textPath', 'a'].includes((node as Element).localName) && view.getComputedStyle(node as Element).display !== 'none') {
        visit(node as Element);
      }
    }
  };
  visit(element);
  if (letters.at(-1)?.letter === ' ' && !letters.at(-1)!.kept) {
    letters.pop();
  }

  return letters;
}

/** Runs that go on from each other, in lines. */
function linesOf(runs: readonly Run[], alignOf: (run: Run) => TextSource['align']): Line[] {
  const lines: Line[] = [];
  for (const run of runs) {
    const last = lines.at(-1);
    const before = last?.runs.at(-1);
    if (last && before && Math.hypot(run.from.x - before.to.x, run.from.y - before.to.y) < slack * run.look.size && joins(last.runs[0]!, run)) {
      last.runs.push(run);
    } else {
      lines.push({ runs: [run], align: alignOf(run), at: run.from });
    }
  }

  return lines.map((line) => {
    const [{ from }, { to }] = [line.runs[0]!, line.runs.at(-1)!];
    const share = { left: 0, center: 0.5, right: 1 }[line.align];
    return { ...line, at: { x: from.x + (to.x - from.x) * share, y: from.y } };
  });
}

/** Lines under each other, as far apart and held at the same place, in one block. */
function blocksOf(lines: readonly Line[]): Line[][] {
  const blocks: Line[][] = [];
  for (const line of lines) {
    const block = blocks.at(-1);
    const last = block?.at(-1);
    const { size } = line.runs[0]!.look;
    const step = last && line.at.y - last.at.y;
    const steps = block && block.length > 1 ? block[1]!.at.y - block[0]!.at.y : step;
    const even = [...(block ?? []), line].every(({ runs }) => runs.every(({ look }) => look.size === size));
    if (last && step! > size * 0.1 && step! <= size * 10 && Math.abs(step! - steps!) < slack * size && Math.abs(line.at.x - last.at.x) < slack * size &&
      line.align === last.align && even && joins(block![0]!.runs[0]!, line.runs[0]!)) {
      block!.push(line);
    } else {
      blocks.push([line]);
    }
  }

  return blocks;
}

/** Whether two runs can be one text, whose parts differ in color but in no other paint. */
function joins({ paint: a }: Run, { paint: b }: Run): boolean {
  const plain = (paint: Paint | undefined) => !isGradient(paint);
  return a.alpha === b.alpha && JSON.stringify(a.stroke) === JSON.stringify(b.stroke) && !!a.fill === !!b.fill &&
    ((plain(a.fill?.color) && plain(b.fill?.color)) || JSON.stringify(a.fill) === JSON.stringify(b.fill));
}

function familiesOf(list: string): string[] {
  return [...list.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^,]+)/g)].map(([, double, single, bare]) => (double ?? single ?? bare!).trim()).filter(Boolean);
}

function pointOf({ x, y }: DOMPoint): Point {
  return { x, y };
}

const aligns: Record<string, TextSource['align']> = { start: 'left', middle: 'center', end: 'right' };
/** How far from where it would go on a letter may stand, as a share of its size: less than can be seen. */
const slack = 0.02;
const rightToLeft = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
