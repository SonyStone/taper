import type { LineDash } from '@taperpaint/core/vectorDashes';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { expect, it } from 'vitest';
import { writeSvg } from './writeSvg';

const rect: VectorShape = { id: 'r', geometry: { kind: 'rect', width: 40, height: 20, radius: 50 }, matrix: [1, 0, 0, 1, 10, 5], fill: '#ff0000' };
const layer = { name: 'Icons & "more"', opacity: 1, blend: 'normal', shapes: [rect] };

it('writes shapes as what they are around what they paint, and lines with their ends', () => {
  const ellipse: VectorShape = {
    id: 'e', geometry: { kind: 'ellipse', width: 10, height: 10 }, matrix: [0.6, 0.8, -0.8, 0.6, 100, 50], stroke: { color: '#0000ff', width: 2, cap: 'butt', join: 'miter' }
  };
  const path: VectorShape = {
    id: 'p', geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 1 / 3, y: 9 }] }] }, matrix: [1, 0, 0, 1, 0, 0], stroke: { color: '#00ff00', width: 1 }
  };
  const written = writeSvg([{ ...layer, opacity: 0.5, blend: 'multiply', shapes: [rect, ellipse, path] }]);
  expect(written).toContain('<g id="Icons &amp; &quot;more&quot;" opacity="0.5" style="mix-blend-mode:multiply">');
  expect(written).toContain('<rect x="10" y="5" width="40" height="20" rx="10" fill="#ff0000"/>');
  expect(written).toContain('<ellipse cx="5" cy="5" rx="5" ry="5" transform="matrix(0.6 0.8 -0.8 0.6 100 50)" fill="none" stroke="#0000ff" stroke-width="2" stroke-linecap="butt" stroke-linejoin="miter" stroke-miterlimit="4"/>');
  expect(written).toContain('<path d="M0 0C0 0 0.333 9 0.333 9" fill="none" stroke="#00ff00" stroke-width="1" stroke-linecap="round" stroke-linejoin="round"/>');
  expect(writeSvg([layer])).toContain('width="40" height="20" viewBox="10 5 40 20"');
  expect(writeSvg([layer], { left: 0, top: 0, width: 100, height: 80 })).toContain('viewBox="0 0 100 80"');
});

it('writes dashes in pixels, and where they fit each line on its own as each has them', () => {
  const stroke = { color: '#0000ff', width: 2, dash: { pattern: [3, 1.5], offset: 0.5 } };
  const [first, second] = [[{ x: 0, y: 0 }, { x: 20, y: 0 }], [{ x: 0, y: 9 }, { x: 33, y: 9 }]].map((nodes) => ({ closed: false, nodes }));
  const lines = (subpaths: { closed: boolean; nodes: { x: number; y: number }[] }[], dash: LineDash) => writeSvg([{ ...layer, shapes: [
    { id: 'p', matrix: [1, 0, 0, 1, 0, 0], geometry: { kind: 'path', subpaths }, stroke: { ...stroke, dash } }
  ] }]);
  expect(writeSvg([{ ...layer, shapes: [{ ...rect, stroke }] }])).toContain('stroke-linejoin="round" stroke-dasharray="6 3" stroke-dashoffset="1"/>');
  expect(lines([first!, second!], stroke.dash).match(/<path/g)).toHaveLength(1);
  // Ends with a dash: 20 is 6 + 8 + 6 with a gap of 8 between dashes, and 33 has two gaps.
  const fitting: LineDash = { pattern: [3, 4], fits: true };
  expect(lines([first!], fitting)).toContain('stroke-dasharray="6 8"');
  expect(lines([first!, second!], fitting).match(/stroke-dasharray="[^"]+"/g)).toEqual(['stroke-dasharray="6 8"', 'stroke-dasharray="5.823529 7.764706"']);
});

it('writes soft edges as a blur with room for all of it, around the shape with its opacity', () => {
  const written = writeSvg([{ ...layer, shapes: [{ ...rect, soft: 5, opacity: 0.5 }, rect] }]);
  expect(written).toContain('<defs><filter id="soft-1" filterUnits="userSpaceOnUse" x="-6" y="-11" width="72" height="52" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="5"/></filter></defs>');
  expect(written).toContain('<g filter="url(#soft-1)"><rect x="10" y="5" width="40" height="20" rx="10" fill="#ff0000" opacity="0.5"/></g><rect x="10"');
  expect(written).toContain('viewBox="-6 -11 72 52"');
});

it('writes a skewed box as a path, so that its line keeps its width', () => {
  expect(writeSvg([{ ...layer, shapes: [{ ...rect, matrix: [1, 0, 0.5, 1, 0, 0] }] }])).toContain('<path d="M');
});

it('writes letters of several colors as paths under one line', () => {
  const contour = [0, 0, 1, 0, 1, 1, 0, 1, 0, 0];
  const text: VectorShape = {
    id: 't', matrix: [1, 0, 0, 1, 0, 0], fill: '#111111', stroke: { color: '#222222', width: 1 },
    geometry: {
      kind: 'text', text: 'ab', font: 'sans', size: 10, lineHeight: 1, align: 'left', width: 20, height: 10,
      outlines: [[contour]], letters: [[0, 0, 0], [0, 1, 0]], tints: [{ from: 1, to: 2, fill: '#333333' }]
    }
  };
  const written = writeSvg([{ ...layer, shapes: [text] }]);
  expect(written.match(/fill="[^"]+"/g)).toEqual(['fill="#111111"', 'fill="#333333"', 'fill="none"']);
  // Letters without a color are not filled, whether some of them or all.
  const hollow = (from: number) => writeSvg([{ ...layer, shapes: [{ ...text, geometry: { ...text.geometry, tints: [{ from, to: 2, fill: null }] } as VectorShape['geometry'] }] }]).match(/fill="[^"]+"/g);
  expect([hollow(1), hollow(0)]).toEqual([['fill="#111111"', 'fill="none"'], ['fill="none"']]);
});

it('writes gradients in plain numbers where they are neither slanted nor stretched, and under the transform of what they paint', () => {
  const stops = [{ at: 0, color: '#ff0000' }, { at: 1, color: '#0000ff', alpha: 0.5 }];
  const colors = '<stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff" stop-opacity="0.5"/>';
  const gradients = (shape: VectorShape) => /<defs>(.*)<\/defs>/.exec(writeSvg([{ ...layer, shapes: [shape] }]))?.[1];
  expect(gradients({ ...rect, fill: { kind: 'linear', matrix: [0, 40, -40, 0, 10, 5], stops } }))
    .toBe(`<linearGradient id="gradient-1" gradientUnits="userSpaceOnUse" x1="10" y1="5" x2="10" y2="45">${colors}</linearGradient>`);
  expect(gradients({ ...rect, fill: { kind: 'radial', matrix: [30, 0, 0, 10, 10, 5], focus: { x: 0.5, y: 0 }, stops } }))
    .toBe(`<radialGradient id="gradient-1" gradientUnits="userSpaceOnUse" gradientTransform="matrix(30 0 0 10 10 5)" cx="0" cy="0" r="1" fx="0.5" fy="0">${colors}</radialGradient>`);
  // A quarter turned box has its own space, where what runs down on the drawing runs to the right.
  const turned = { ...rect, matrix: [0, 1, -1, 0, 50, 0] as VectorShape['matrix'], fill: { kind: 'linear' as const, matrix: [0, 40, -40, 0, 50, 0] as VectorShape['matrix'], stops } };
  expect(gradients(turned)).toContain('x1="0" y1="0" x2="40" y2="0"');
  expect(writeSvg([{ ...layer, shapes: [turned] }])).toContain('fill="url(#gradient-1)"');
});

it('writes pictures where they lie, and shows all of them', () => {
  const written = writeSvg([{ name: 'Photo', opacity: 1, blend: 'normal', shapes: [], picture: { href: 'data:image/png;base64,AA==', width: 10, height: 20, matrix: [2, 0, 0, 0.5, 30, 40] } }]);
  expect(written).toContain('viewBox="30 40 20 10"');
  expect(written).toContain('<image width="10" height="20" preserveAspectRatio="none" transform="matrix(2 0 0 0.5 30 40)" href="data:image/png;base64,AA=="/>');
});
