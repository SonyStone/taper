import { transformShape, vectorShapeSchema, type VectorShape } from '@taperpaint/core/vectorShapes';
import { matrixOf } from './svgPaint';

/**
 * Attributes for `drawn`, the element that shows `shape`, by which {@link ownShape} finds the shape again: the shape
 * itself, and a print of what is drawn, so that a file which was changed elsewhere is read as what it shows. `defined` are
 * the elements it may name, such as gradients.
 */
export function shapeMarks(shape: VectorShape, drawn: string, defined: readonly string[]): Record<string, string> {
  const { id: _, ...kept } = shape;
  const definitions = new Map(defined.flatMap((markup) => {
    const id = /^<[\w:-]+[^>]*? id="([^"]*)"/.exec(markup)?.[1];
    return id === undefined ? [] : [[id, markup] as const];
  }));
  return { [shapeName]: JSON.stringify(kept), [printName]: printOf(told(drawn, (id) => definitions.get(id))) };
}

/**
 * The shape that `element` was written for by {@link shapeMarks}, as a new one where the element lies on the page.
 * Undefined for an element without such marks, for one that shows something else by now, and where the page skews it or
 * stretches it more one way than the other, which would not make it that shape.
 */
export function ownShape(element: SVGGraphicsElement): VectorShape | undefined {
  const written = element.getAttribute(shapeName);
  if (written === null || element.getAttribute(printName) !== printOf(toldElement(element))) {
    return undefined;
  }

  const matrix = matrixOf(element);
  const [a, b, c, d] = matrix;
  const [wide, high] = [Math.hypot(a, b), Math.hypot(c, d)];
  if (!wide || Math.abs(wide - high) > 1e-4 * wide || Math.abs(a * c + b * d) > 1e-4 * wide ** 2) {
    return undefined;
  }

  const { data } = vectorShapeSchema.safeParse({ ...parsed(written), id: crypto.randomUUID() });
  // The images of brushes are not in the file.
  return data && !data.stroke?.brush ? transformShape(data, matrix) : undefined;
}

function parsed(text: string): object {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? value : {};
  } catch {
    return {};
  }
}

/** What markup of `writeSvg` draws, in a form that {@link toldElement} has for the same elements on a page. */
function told(markup: string, definition: (id: string) => string | undefined): string {
  return markup.replace(/<(\/?)([\w:-]+)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>/g, (_, closes: string, name: string, list: string, empty: string) => {
    if (closes) {
      return `</${name}>`;
    }

    const attributes = [...list.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, key, value]) => [key!, unescaped(value!)] as const);
    return toldTag(name, attributes, (id) => told(definition(id) ?? '', () => undefined)) + (empty ? `</${name}>` : '');
  });
}

/** What `element` draws; `defines` leaves out what a definition names, which none of ours does and a file could do without end. */
function toldElement(element: Element, defines = false): string {
  const definition = (id: string) => {
    const found = defines ? null : (element.getRootNode() as Document | Element).querySelector(`[id="${CSS.escape(id)}"]`);
    return found ? toldElement(found, true) : '';
  };
  const attributes = [...element.attributes].map(({ name, value }) => [name, value] as const);
  return `${toldTag(element.localName, attributes, definition)}${[...element.children].map((child) => toldElement(child, defines)).join('')}</${element.localName}>`;
}

/** An opening tag, its attributes in order. Names of definitions differ from file to file, so what they stand for is in their place. */
function toldTag(name: string, attributes: readonly (readonly [string, string])[], definition: (id: string) => string): string {
  const own = attributes.filter(([key]) => key !== 'id' && key !== shapeName && key !== printName && !key.startsWith('xmlns'))
    .map(([key, value]) => `${key}=${value.replace(/url\(["']?#([^"')]+)["']?\)/g, (_, id: string) => `url(${definition(id)})`)}`);
  return `<${name} ${own.sort().join(' ')}>`;
}

function unescaped(text: string) {
  return text.replace(/&(amp|lt|gt|quot);/g, (_, name: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"' })[name]!);
}

/** A short print of `text`, that of another text being another one but for chance; after the cyrb53 hash of bryc. */
function printOf(text: string): string {
  let [first, second] = [0xdeadbeef, 0x41c6ce57];
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 2654435761);
    second = Math.imul(second ^ code, 1597334677);
  }

  first = Math.imul(first ^ (first >>> 16), 2246822507) ^ Math.imul(second ^ (second >>> 13), 3266489909);
  second = Math.imul(second ^ (second >>> 16), 2246822507) ^ Math.imul(first ^ (first >>> 13), 3266489909);
  return (4294967296 * (2097151 & second) + (first >>> 0)).toString(36);
}

const shapeName = 'data-taper-shape';
const printName = 'data-taper-drawn';
