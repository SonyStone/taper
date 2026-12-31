import { expect, it } from 'vitest';
import { carriedNodes, carriedPlanes } from './carriedLayers';
import type { DocumentNode } from './document';
import { newMask } from './layerMask';

const layer = (id: string, keys: string[], more: object = {}) =>
  ({ id, name: id, visible: true, opacity: 1, blend: 'normal', tiles: new Map(keys.map((key) => [key, new Uint8Array(4)])), ...more }) as DocumentNode;
const folder = (id: string, more: object = {}) => ({ id, name: id, kind: 'group', visible: true, opacity: 1, blend: 'pass-through', ...more }) as DocumentNode;
const mask = (id: string, more: object = {}) => ({ ...newMask(id), ...more, tiles: new Map([['9,9', new Uint8Array(4)]]) });
const shadowOf = (id: string) => [id, [mask(`${id}:shadow`)]] as const;
const planesOf = (nodes: DocumentNode[], ids: string[], styled: string[] = []) => {
  const { planes, area } = carriedPlanes(nodes, new Map(styled.map(shadowOf)), carriedNodes(nodes, ids));
  return { planes: [...planes], area };
};

it('takes a layer with the mask that is linked to it, and leaves one that is not', () => {
  const nodes = [layer('a', ['0,0', '2,1'], { mask: mask('own') }), layer('b', ['-1,3'], { mask: mask('apart', { linked: false }) }), layer('c', ['5,5'])];
  expect(planesOf(nodes, ['a', 'b'])).toEqual({
    planes: ['a', 'own', 'b'], area: { minX: -256, minY: 0, maxX: 768, maxY: 1024 }
  });
});

it('takes the effects of a layer along, unless a mask that stays gives them their shape', () => {
  const styled = (more: object) => [layer('a', ['0,0'], more)];
  expect(planesOf(styled({}), ['a'], ['a'])).toEqual({ planes: ['a', 'a:shadow'], area: { minX: 0, minY: 0, maxX: 2560, maxY: 2560 } });
  expect(planesOf(styled({ mask: mask('own', { linked: false }) }), ['a'], ['a']).planes).toEqual(['a']);
  expect(planesOf(styled({ mask: mask('own', { linked: false, enabled: false }) }), ['a'], ['a']).planes).toEqual(['a', 'a:shadow']);
});

it('takes the effects of a folder along with all that paints in it, and only then', () => {
  const nodes = (more: object = {}) => [
    layer('a', ['0,0'], { parentId: 'inner' }), folder('inner', { parentId: 'outer' }), layer('empty', [], { parentId: 'outer' }),
    layer('b', ['1,0'], { parentId: 'outer' }), folder('outer', more), layer('c', ['2,0'])
  ];
  expect(planesOf(nodes(), ['a', 'b'], ['outer']).planes).toEqual(['a', 'b', 'outer:shadow']);
  expect(planesOf(nodes(), ['inner'], ['outer']).planes).toEqual(['a']);
  expect(planesOf(nodes(), ['c'], ['outer']).planes).toEqual(['c']);
  // The mask of the folder stays unless the folder itself is taken.
  expect(planesOf(nodes({ mask: mask('own') }), ['a', 'b'], ['outer']).planes).toEqual(['a', 'b']);
  expect(planesOf(nodes({ mask: mask('own') }), ['outer'], ['outer']).planes).toEqual(['a', 'empty', 'b', 'own', 'outer:shadow']);
});

it('takes no frame and nothing that is gone', () => {
  const nodes = [layer('a', ['0,0'], { parentId: 'board' }), folder('board', { frame: { left: 0, top: 0, width: 10, height: 10, clips: true } })];
  expect(carriedNodes(nodes, ['a']).map(({ id }) => id)).toEqual(['a']);
  expect(() => carriedNodes(nodes, ['board'])).toThrow('A frame moves by itself');
  expect(() => carriedNodes(nodes, ['a', 'b'])).toThrow('was deleted');
});
