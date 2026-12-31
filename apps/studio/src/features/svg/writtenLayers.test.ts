import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { expect, it } from 'vitest';
import { writeSvg } from './writeSvg';
import { writtenLayers, type LayerNode, type WrittenFiles } from './writtenLayers';

const box = (x: number, size = 10): VectorShape => ({ id: `${x}`, geometry: { kind: 'rect', width: size, height: size }, matrix: [1, 0, 0, 1, x, 0], fill: '#ff0000' });
const layer = (id: string, rest: Partial<LayerNode> = {}): LayerNode => ({ id, name: id, kind: 'raster', visible: true, opacity: 1, blend: 'normal', shapes: [box(0)], ...rest });
const folder = (id: string, rest: Partial<LayerNode> = {}): LayerNode => ({ ...layer(id), kind: 'group', shapes: undefined, blend: 'pass-through', ...rest } as LayerNode);
const none: WrittenFiles = { pictures: new Map(), masks: new Map() };
const write = (nodes: LayerNode[], files = none, area?: Parameters<typeof writeSvg>[1]) => {
  const { items, lacks } = writtenLayers(nodes);
  return { text: writeSvg(items(files), area), lacks: [...lacks] };
};

it('writes the background of a frame under what it holds, whatever the frame does to that', () => {
  const frame = { left: 5, top: 5, width: 20, height: 10, clips: true, background: [255, 128, 0] as [number, number, number] };
  const nodes = (more: object) => [layer('a', { parentId: 'frame', shapes: [box(0, 100)] }), folder('frame', { frame, ...more }), layer('c', { shapes: [box(50)] })];
  const paper = '<rect x="5" y="5" width="20" height="10" fill="#ff8000"/>';
  const plain = write(nodes({ blend: 'pass-through' })).text;
  expect(plain).toMatch(new RegExp(`<g id="frame" clip-path="[^"]+"><g>${paper}</g><g id="a">`));
  // Half of the layers shows, and all of the background.
  expect(write(nodes({ blend: 'normal', opacity: 0.5 })).text).toMatch(new RegExp(`<g id="frame"><g>${paper}</g><g opacity="0.5" clip-path="[^"]+"><g id="a">`));
  // A file of nothing else is not offered.
  expect(writtenLayers([folder('frame', { frame })]).hasShapes()).toBe(false);
});

it('writes folders as groups, and what a frame shows', () => {
  const { text, lacks } = write([
    layer('a', { parentId: 'frame', shapes: [box(0, 100)] }), layer('b', { parentId: 'inner', blend: 'multiply' }), folder('inner', { parentId: 'frame', blend: 'normal', opacity: 0.5 }),
    folder('frame', { frame: { left: 5, top: 5, width: 20, height: 10, clips: true } }), layer('hidden', { visible: false })
  ]);
  expect(lacks).toEqual([]);
  // The edges of the file are those of the frame, and hide the same.
  expect(text).toContain('viewBox="5 5 20 10"');
  expect(text).not.toContain('clipPath');
  expect(text).toContain('<g id="inner" opacity="0.5" style="isolation:isolate"><g id="b" style="mix-blend-mode:multiply">');
  expect(text).not.toContain('hidden');

  const beside = write([layer('a', { parentId: 'frame', shapes: [box(0, 100)] }), folder('frame', { frame: { left: 5, top: 5, width: 20, height: 10, clips: true } }), layer('c', { shapes: [box(50)] })]).text;
  expect(beside).toContain('viewBox="5 0 55 15"');
  expect(beside).toContain('<clipPath id="clip-1"><rect x="5" y="5" width="20" height="10"/></clipPath>');
  expect(beside).toContain('<g id="frame" clip-path="url(#clip-1)">');
});

it('writes masks as pictures in gray, light outside where they show that', () => {
  const nodes = [layer('a', { mask: { id: 'm', enabled: true } }), layer('b', { mask: { id: 'off', enabled: false } })];
  expect(writtenLayers(nodes).needs).toEqual({ pictures: [], masks: ['m'] });
  const mask = (outside: number) => ({ pictures: new Map(), masks: new Map([['m', { href: 'data:,', width: 4, height: 4, matrix: [1, 0, 0, 1, 2, 2] as [number, number, number, number, number, number], outside }]]) });
  const { text } = write(nodes, mask(0));
  expect(text).toContain('<g id="a" mask="url(#mask-1)">');
  expect(text).toMatch(/<mask id="mask-1" maskUnits="userSpaceOnUse"[^>]*><image /);
  expect(write(nodes, mask(1)).text).toMatch(/<mask [^>]*><rect [^>]*fill="rgb\(255,255,255\)"\/><image /);
  const { items, lacks } = writtenLayers(nodes);
  items(none);
  expect([...lacks]).toEqual(['masks']);
});

it('has clipped layers show within the one below, and blends them as one', () => {
  const { text, lacks } = write([layer('base', { blend: 'multiply', opacity: 0.5 }), layer('over', { clipping: true, shapes: [box(5)] }), layer('more', { clipping: true })]);
  expect(lacks).toEqual([]);
  expect(text).toContain('<g id="base" opacity="0.5" style="mix-blend-mode:multiply"><g id="base-1"><g>');
  expect(text.match(/<use href="#base-1"\/>/g)).toHaveLength(2);
  expect(write([layer('base', { visible: false }), layer('over', { clipping: true })]).text).not.toContain('over');
  // The lowest one of a folder has nothing to be clipped to.
  expect(write([layer('only', { clipping: true })]).text).not.toContain('mask');
});

it('names what the file does not have', () => {
  expect(write([
    layer('a', { effects: [{ kind: 'stroke' } as never], blend: 'dissolve' }), layer('paint', { shapes: undefined, tileCount: 3 } as never), layer('empty', { shapes: undefined, tileCount: 0 } as never),
    layer('strokes', { strokes: true, tileCount: 1 }), layer('clipped', { clipping: true }), layer('curves', { shapes: undefined, isAdjustment: true } as never)
  ]).lacks).toEqual(['layer effects', 'the blend mode of “a”', 'painted layers', 'clipping to painted layers', 'adjustments']);
});
