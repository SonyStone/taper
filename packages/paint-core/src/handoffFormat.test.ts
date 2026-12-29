import { expect, it } from 'vitest';
import { createDocument } from './document';
import { restoreHandoff } from './storage';

/**
 * Undo steps as Taper stored them in version 1 of `EngineHandoff`: a stroke, a new layer, and an undone stroke on it.
 * They are plain data on purpose. When the code can no longer read them, raise the version there and store new ones here
 * instead of adapting these: people who update would otherwise undo to a broken drawing.
 */
const stored: unknown = {
  version: 1,
  history: {
    checkpoint: new Map([['layer-1', new Map([['0,0', tile(1)]])], ['layer-2', new Map()]]),
    undo: [
      step(1, { before: [layer(1)], after: [layer(1)] }, { layerId: 'layer-1', key: '0,0', before: undefined, after: tile(1) }),
      { ...step(2, { before: [layer(1)], after: [layer(1), layer(2)] }), activeAfter: 'layer-2' }
    ],
    redo: [
      {
        ...step(3, { before: [layer(1), layer(2)], after: [layer(1), layer(2)] },
          { layerId: 'layer-2', key: '1,0', before: undefined, after: tile(2) }),
        activeBefore: 'layer-2', activeAfter: 'layer-2'
      }
    ],
    nextId: 3,
    baseId: 0,
    bytes: 524288,
    source: { id: 0, label: 'Opened document', layers: [{ ...layer(1), tiles: new Map() }] }
  }
};

it('goes on with the undo steps an earlier Taper stored in this version', () => {
  const document = createDocument();
  const opened = [{ ...layer(1), tiles: new Map([['0,0', tile(1)]]) }, { ...layer(2), tiles: new Map() }];
  document.replace(opened, 'layer-2');
  document.restoreHistory(restoreHandoff(stored)!.history);
  const drawing = () => document.layers.map(({ id, tiles }) => [id, Object.fromEntries(tiles)]);

  document.redo();
  expect(drawing()).toEqual([['layer-1', { '0,0': tile(1) }], ['layer-2', { '1,0': tile(2) }]]);
  document.undo();
  document.undo();
  expect(drawing()).toEqual([['layer-1', { '0,0': tile(1) }]]);
  document.undo();
  expect(drawing()).toEqual([['layer-1', {}]]);
  expect(document.state()).toMatchObject({ canUndo: false, canRedo: true });
});

it('leaves out the steps of another version', () => {
  expect(restoreHandoff({ ...(stored as object), version: 2 })).toBeUndefined();
});

function step(id: number, nodes: { before: object[]; after: object[] }, ...tiles: object[]) {
  return {
    id, ...nodes, activeBefore: 'layer-1', activeAfter: 'layer-1', maskBefore: false, maskAfter: false, tiles,
    bytes: tiles.length * 262144
  };
}

function layer(number: number) {
  return { id: `layer-${number}`, name: `Layer ${number}`, visible: true, opacity: 1, blend: 'normal' as const };
}

function tile(number: number) {
  return { storageId: `00000000-0000-4000-8000-00000000000${number}`, byteLength: 262144 };
}
