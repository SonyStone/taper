import type { BrushResource } from '@taperpaint/abr-paint/resources';
import { defaultBrush } from '@taperpaint/core/brush';
import { err, ok } from 'neverthrow';
import { expect, it } from 'vitest';
import { brushError } from '../../shared/errors';
import { paintTools } from '../../shared/paintTools';
import type { BrushPreset } from '../brush-library';
import { createStrokeBrushes } from './createStrokeBrushes';
import { toolRefusal } from './toolRefusal';

const image = (id: string): BrushResource => ({ id, width: 1, height: 1, format: 'r8unorm', pixels: Uint8Array.of(255) });
const abr = (type: string, settings = {}) => ({ id: 'abr', settings: { tipId: 'tip', dualId: 'dual', values: { tool: { type } }, ...settings } });

const presets: BrushPreset[] = [
  { id: 'round', name: 'Round', settings: { size: 20, flow: 0.5 }, resourceIds: [] },
  { id: 'chalk', name: 'Chalk', settings: { size: 60, engine: abr('PbTl') }, resourceIds: ['tip', 'dual'] },
  { id: 'smudge', name: 'Smudge', settings: { engine: abr('SmTl') }, resourceIds: ['tip'] },
  { id: 'history', name: 'History', settings: { tool: 'eraser', engine: { id: 'abr', settings: { values: { tool: { type: 'ErTl', eraseToHistory: true } } } } }, resourceIds: [] },
  { id: 'eraser', name: 'Eraser', settings: { tool: 'eraser' }, resourceIds: [] }
];

function setup(stored = ['tip', 'dual']) {
  const resident = new Set<string>();
  const read = (ids: readonly string[]) => ids.filter((id) => stored.includes(id)).map(image);
  const brushes = createStrokeBrushes({
    tools: {
      preset: () => 'round',
      presets: () => [presets[0]!],
      slotBrush: () => ({ ...defaultBrush(), color: '#112233', size: 33, flow: 0.7 }),
      asDrawn: (preset) => preset,
      editedResources: () => undefined
    },
    library: {
      find: (id) => presets.find((preset) => preset.id === id),
      resources: async ({ resourceIds }) =>
        read(resourceIds).length === resourceIds.length ? ok(read(resourceIds)) : err(brushError('storage', 'The images are missing.'))
    },
    recent: () => ['smudge', 'chalk', 'gone', 'history', 'eraser'],
    engine: {
      async putResources(images) {
        images.forEach(({ id }) => resident.add(id));
        return ok(undefined);
      }
    }
  });
  return { brushes, resident };
}

it('offers the brush in use and those before it, without the ones whose strokes cannot be kept', () => {
  expect(setup().brushes.choices()).toEqual([{ id: 'round', name: 'Round' }, { id: 'smudge', name: 'Smudge' }, { id: 'chalk', name: 'Chalk' }, { id: 'eraser', name: 'Eraser' }]);
});

it('takes the brush in use as it is now, and another one as its preset has it, with its images in the engine', async () => {
  const { brushes, resident } = setup();
  const { color: _color, size: _size, ...settings } = defaultBrush();
  expect((await brushes.choose('round'))._unsafeUnwrap()).toEqual({ name: 'Round', settings: { ...settings, flow: 0.7 }, images: [], size: 33 });
  expect(resident.size).toBe(0);
  expect((await brushes.choose('chalk'))._unsafeUnwrap()).toMatchObject({ name: 'Chalk', settings: { engine: abr('PbTl') }, images: ['tip', 'dual'], size: 60 });
  expect([...resident]).toEqual(['tip', 'dual']);
  expect((await setup([]).brushes.choose('chalk')).isErr()).toBe(true);
  expect(brushes.inUse()).toMatchObject({ name: 'Round', size: 33 });
});

it('says which tools do nothing on a layer of shapes, on one of strokes and on a smart object, and lets all of them work on a mask', () => {
  const nodes = [{ id: 'pixels' }, { id: 'shapes', shapes: [] }, { id: 'strokes', shapes: [], strokes: true as const }, { id: 'smart', smartObject: {} }];
  const refused = (activeId: string, type = 'pixels') => paintTools.filter((tool) => toolRefusal(tool, { nodes, activeId, activeTarget: { type } }));
  expect(refused('pixels')).toEqual([]);
  expect(refused('shapes')).toEqual(['brush', 'eraser', 'fill', 'gradient', 'local-undo']);
  expect(refused('strokes')).toEqual(['fill', 'gradient', 'local-undo']);
  expect(refused('smart')).toEqual(['brush', 'eraser', 'fill', 'gradient', 'local-undo']);
  expect(refused('shapes', 'mask')).toEqual([]);
  expect(refused('smart', 'mask')).toEqual([]);
});
