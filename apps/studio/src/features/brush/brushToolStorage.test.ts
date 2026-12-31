import { expect, it, vi } from 'vitest';
import { paintTools } from '../../shared/paintTools';
import { builtInPresets } from '../brush-library';
import { initialState } from './brushToolState';
import { readBrushTools, storedBrushTools } from './brushToolStorage';

it('restores published slot settings without loading presets used only by remembered changes', async () => {
  const state = initialState();
  state.slots.brush.brush.size = 37;
  state.changes.unused = { size: 52 };
  const find = (id: string) => builtInPresets.find((preset) => preset.id === id);
  const load = vi.fn(async (id: string) => find(id));
  const saved = storedBrushTools(state, {}, find);

  const { restored } = await readBrushTools({
    library: { find, load },
    storage: { readState: async () => saved }
  });

  expect(load.mock.calls.map(([id]) => id).sort()).toEqual([state.slots.brush.preset, state.slots.eraser.preset].sort());
  expect(restored?.published.brush?.size).toBe(37);
  expect(restored?.state.changes.unused).toEqual({ size: 52 });
});

it.each([...paintTools, 'unknown-tool'])('has %s back where the work goes on, and on a new start only what paints with a brush', async (tool) => {
  const find = (id: string) => builtInPresets.find((preset) => preset.id === id);
  const saved = { ...storedBrushTools(initialState(), {}, find), tool };
  const restored = async (goesOn: boolean) => (await readBrushTools({
    library: { find, load: async (id) => find(id) },
    storage: { readState: async () => saved },
    goesOn
  })).restored?.state.tool;

  expect(await restored(true)).toBe(tool === 'unknown-tool' ? 'select' : tool);
  expect(await restored(false)).toBe(tool === 'brush' || tool === 'eraser' ? tool : 'select');
});
