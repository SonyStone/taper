// @vitest-environment jsdom
import type { Point } from '@taperpaint/core/camera';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import type { AreaUse, VectorCommand, VectorLayerView } from '../shapes';
import { createAreas } from './createAreas';
import { divideHere } from './divideHere';

let dispose: (() => void) | undefined;
afterEach(() => dispose?.());

const box = (id: string, x: number, y: number, size: number, paint: Partial<VectorShape> = { fill: '#ff0000' }): VectorShape => ({
  id, geometry: { kind: 'rect', width: size, height: size }, matrix: [1, 0, 0, 1, x, y], ...paint
});
const lined = { stroke: { color: '#000000', width: 4 } };

it('shows the area under the pointer and fills it on the active layer, which may be another than that of the lines', async () => {
  const { areas, commands, hover, tap, known } = mount({ layers: [{ id: 'colors', shapes: [] }, { id: 'lines', shapes: [box('ring', 0, 0, 100, lined)] }], active: 'colors' });
  await known();
  expect(areas.view()?.outline).toEqual([]);
  hover({ x: 50, y: 50 });
  expect(areas.view()?.outline).toHaveLength(1);
  await tap({ x: 50, y: 50 });
  expect(commands()).toMatchObject([{ action: 'insert', layerId: 'colors', place: 0, shape: { fill: '#112233' } }]);
  // Beside it there is nothing to fill.
  await tap({ x: 500, y: 50 });
  expect(commands()).toHaveLength(1);
});

it('takes a tap before the areas are known, and goes over all that a quick sweep passed', async () => {
  const row = [0, 1, 2, 3].map((index) => box(`ring ${index}`, index * 100, 0, 100, lined));
  const { areas, commands, tap } = mount({ layers: [{ id: 'lines', shapes: row }], active: 'lines' });
  await tap({ x: 50, y: 50 }, { x: 350, y: 50 });
  expect(commands()).toMatchObject([{ action: 'insert', place: 0 }]);
  expect(commands()).toMatchObject([{ shape: { geometry: { subpaths: [{ nodes: { length: 4 } }] } } }]);
  expect(areas.view()?.outline).toEqual([]);
});

it('joins the selected shapes, or unless there are several those of the active layer, and keeps them selected', async () => {
  const shapes = [box('low', 0, 0, 60), box('high', 40, 40, 60), box('over', 0, 0, 60)];
  const { commands, tap, choose, setChosen } = mount({ layers: [{ id: 'a', shapes }], active: 'a', use: 'join' });
  setChosen(['low', 'high']);
  await tap({ x: 50, y: 50 }, { x: 90, y: 90 });
  expect(commands()).toMatchObject([{ action: 'replace', layerId: 'a', ids: ['low', 'high'], shapes: { length: 2 } }]);
  expect(choose).toHaveBeenCalledExactlyOnceWith('a', ['low', expect.any(String)]);
  setChosen(['over']);
  await tap({ x: 50, y: 50 });
  expect(commands().at(-1)).toMatchObject({ ids: ['low', 'high', 'over'] });
  expect(choose).toHaveBeenCalledOnce();
});

it('drops a cancelled sweep and what was begun before the drawing changed', async () => {
  const { areas, commands, known, setLayers, press } = mount({ layers: [{ id: 'a', shapes: [box('ring', 0, 0, 100, lined)] }], active: 'a' });
  await known();
  press({ x: 50, y: 50 });
  expect(areas.view()?.outline).toHaveLength(1);
  areas.canvasAction.end(true);
  flush();
  expect(areas.view()?.outline).toEqual([]);
  press({ x: 50, y: 50 });
  setLayers([{ id: 'a', shapes: [] }]);
  flush();
  areas.canvasAction.end(false);
  await known();
  expect(commands()).toEqual([]);
});

function mount(options: { layers: VectorLayerView[]; active: string; use?: AreaUse }) {
  const [layers, setLayers] = createSignal<readonly VectorLayerView[]>(options.layers);
  const [chosen, setChosen] = createSignal<readonly string[]>([]);
  const [hovered, setHovered] = createSignal<Point>();
  const commit = vi.fn(async (_: VectorCommand) => ({ status: 'committed' as const }));
  const divide = vi.fn(divideHere);
  const choose = vi.fn();
  const areas = createRoot((stop) => {
    dispose = stop;
    return createAreas({
      active: () => true,
      shapes: {
        settings: () => ({ areas: options.use ?? 'fill', gap: 0 }) as never,
        chosen: () => layers().flatMap(({ shapes }) => shapes.filter(({ id }) => chosen().includes(id))),
        choose,
        canvasAction: { enabled: () => true }
      },
      layers, activeLayer: () => options.active, color: () => '#112233', hovered, scale: () => 1, canEdit: () => true, commit, divide,
      onError: (error) => { throw new Error(error.kind, { cause: error }); }
    });
  });
  flush();
  /** Once the areas looked for are found, and all that waited for them has run. */
  const known = async () => {
    await Promise.all(divide.mock.results.map(({ value }) => value));
    await new Promise((resolve) => setTimeout(resolve));
    flush();
  };
  const press = (...way: Point[]) => {
    areas.canvasAction.run(way[0]!);
    way.slice(1).forEach((point) => areas.canvasAction.move(point));
    flush();
  };
  return {
    areas, choose, press, known, commands: () => commit.mock.calls.map(([command]) => command),
    hover: (point: Point) => {
      setHovered(point);
      flush();
    },
    setLayers, setChosen: (ids: string[]) => {
      setChosen(ids);
      flush();
    },
    async tap(...way: Point[]) {
      press(...way);
      areas.canvasAction.end(false);
      await known();
    }
  };
}
