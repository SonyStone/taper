// @vitest-environment jsdom
import type { VectorGeometry, VectorShape } from '@taperpaint/core/vectorShapes';
import { beforeAll, expect, it } from 'vitest';
import { ownShape } from './ownShape';
import { writeSvg } from './writeSvg';

let matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
beforeAll(() => {
  // jsdom lays nothing out.
  Object.assign(window.SVGElement.prototype, { getScreenCTM: () => matrix });
  globalThis.CSS ??= { escape: (text: string) => text } as typeof CSS;
});

const nodes = [{ x: 10, y: 10 }, { x: 90, y: 40 }];
const line: VectorShape = {
  id: 'line', matrix: [1, 0, 0, 1, 5, 6], soft: 3, opacity: 0.5, geometry: { kind: 'path', subpaths: [{ closed: false, nodes, widths: [{ at: 0.5, left: 2, right: 1 }] }] },
  fill: { kind: 'linear', matrix: [80, 0, 0, 80, 10, 10], stops: [{ at: 0, color: '#ff0000' }, { at: 1, color: '#0000ff' }] }, stroke: { color: '#102030', width: 8 }
};
const band: VectorGeometry = { kind: 'path', subpaths: [{ closed: true, nodes: [{ x: 10, y: 6 }, { x: 90, y: 36 }, { x: 90, y: 44 }, { x: 10, y: 14 }] }] };
const other: VectorShape = { id: 'other', matrix: [1, 0, 0, 1, 0, 0], geometry: { kind: 'rect', width: 9, height: 9 }, soft: 2, fill: { ...line.fill as object, matrix: [9, 0, 0, 9, 0, 0] } as VectorShape['fill'] };
const file = (shapes: VectorShape[] = [other, line]) => writeSvg([{ name: 'A "name"', opacity: 1, blend: 'normal', shapes }], undefined, new Map([[line, band]]));
const marked = (text: string) => new DOMParser().parseFromString(text, 'image/svg+xml').querySelector<SVGGraphicsElement>('[data-taper-shape]');

it('finds a shape of several outlines again, a new one that is otherwise the same', () => {
  const found = ownShape(marked(file())!)!;
  expect(found).toEqual({ ...line, id: expect.any(String) as string });
  expect(found.id).not.toBe('line');
  // A line made of a drawing, and one shape after another, whatever its gradients are called there.
  const art: VectorShape = { ...line, stroke: { color: '#102030', width: 8, art: { length: 1, parts: ['#ff0000', '#00ff00'].map((color) => ({ color, contours: [[0, -0.5, 1, -0.5, 1, 0.5, 0, 0.5]] })) } } };
  expect(ownShape(marked(file([art]))!)).toMatchObject({ stroke: art.stroke, soft: 3 });
  // Text of several colors stays text.
  const text: VectorShape = {
    id: 'text', matrix: [1, 0, 0, 1, 9, 9], fill: '#ff0000', soft: 2,
    geometry: {
      kind: 'text', text: 'A<', font: 'sans', size: 10, lineHeight: 1.2, align: 'left', width: 20, height: 12, outlines: [[[0, 0, 0.25, -0.5, 0.5, -1, 0.75, -0.5, 1, 0, 0.5, 0, 0, 0]]],
      letters: [[0, 0, 1], [0, 1, 1]], spans: [{ start: 1, end: 2, fill: '#0000ff' }], tints: [{ from: 1, to: 2, fill: '#0000ff' }]
    }
  };
  expect(ownShape(marked(file([text]))!)).toEqual({ ...text, id: expect.any(String) as string });
});

it('marks only what nothing else would tell to be one shape', () => {
  expect(marked(file([other]))).toBeNull();
  const { soft: _, ...sharp } = line;
  expect(marked(file([sharp]))).toBeNull();
});

it('is laid out with other spaces the same, and anything that shows otherwise is not that shape any more', () => {
  const text = file();
  expect(ownShape(marked(text.replaceAll('><', '>\n  <'))!)).toBeDefined();
  for (const [from, to] of [['#102030', '#102031'], ['stop-color="#ff0000"', 'stop-color="#ff0001"'], ['stdDeviation="3"', 'stdDeviation="4"'], ['opacity="0.5"', 'opacity="0.6"'], ['M10', 'M11']] as const) {
    // The first gradient and filter are those of the other shape.
    const at = text.lastIndexOf(from);
    expect(at, from).toBeGreaterThan(0);
    expect(ownShape(marked(text.slice(0, at) + to + text.slice(at + from.length))!), from).toBeUndefined();
  }

  // A file that names its own definitions in themselves is read to an end.
  expect(ownShape(marked(text.replaceAll('<stop ', '<stop fill="url(#gradient-1)" stroke="url(#gradient-2)" '))!)).toBeUndefined();
  expect(ownShape(marked(text.replace('data-taper-shape="{', 'data-taper-shape="{x'))!)).toBeUndefined();
  expect(ownShape(marked(text.replace('&quot;soft&quot;:3', '&quot;soft&quot;:-3'))!)).toBeUndefined();
});

it('lies where the page has it, unless that is skewed', () => {
  matrix = { a: 0, b: 2, c: -2, d: 0, e: 7, f: 8 };
  expect(ownShape(marked(file())!)).toMatchObject({ soft: 6, stroke: { width: 16 } });
  matrix = { a: 1, b: 0, c: 0, d: 2, e: 0, f: 0 };
  expect(ownShape(marked(file())!)).toBeUndefined();
  matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
});
