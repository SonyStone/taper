// @vitest-environment jsdom
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import { shapeAt, type VectorShape } from '@taperpaint/core/vectorShapes';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createShapes, type VectorCommand, type VectorLayerView } from '../shapes';
import { createReshape } from './createReshape';

let dispose: (() => void) | undefined;
beforeEach(() => localStorage.clear());
afterEach(() => dispose?.());

const square = (id: string, x: number): VectorShape => ({ id, geometry: { kind: 'rect', width: 200, height: 200 }, matrix: [1, 0, 0, 1, x, 0], fill: '#ff0000' });

it('pushes the outline of the selected shape as one step, and shows what goes along', async () => {
  const { tool, drag, shape, commands, hover } = mount();
  hover([200, 100]);
  expect(tool.view()).toMatchObject({ reach: 60, circle: { x: 200, y: 100 }, stretches: { length: 1 }, outline: { length: 1 } });
  await drag([200, 100], [240, 100]);
  expect(commands()).toEqual(['put']);
  expect([covers(shape('a'), 235, 100), covers(shape('a'), 235, 150), covers(shape('a'), 195, 195)]).toEqual([true, false, true]);
  // Back in from the same place.
  await drag([240, 100], [200, 100]);
  expect(covers(shape('a'), 215, 100)).toBe(false);
});

it('takes a shape that was not selected along with the drag, and selects with a tap', async () => {
  const { drag, shape, shapes, commands } = mount();
  await drag([400, 100], [370, 100]);
  expect(shapes.selected()?.id).toBe('b');
  expect(covers(shape('b'), 380, 100)).toBe(true);
  await drag([100, 100]);
  expect(shapes.selected()?.id).toBe('a');
  await drag([100, 500]);
  expect(shapes.selected()).toBeUndefined();
  expect(commands()).toEqual(['put']);
});

it('drops a cancelled push, and leaves the shape what it was where nothing is reached', async () => {
  const { tool, drag, shape, commands } = mount();
  tool.canvasAction.run({ x: 200, y: 100 });
  tool.canvasAction.move({ x: 260, y: 100 });
  flush();
  tool.canvasAction.end(true);
  await settled();
  await drag([100, 100], [120, 100]);
  expect([shape('a').geometry.kind, commands()]).toEqual(['rect', []]);
});

const covers = (shape: VectorShape, x: number, y: number) => !!shapeAt([shape], { x, y }, 0);

/** The tool over two squares, the first of them selected, in a drawing that keeps every change at once. */
function mount() {
  const [layers, setLayers] = createSignal<readonly VectorLayerView[]>([{ id: 'layer', shapes: [square('a', 0), square('b', 400)] }]);
  const [pointer, setPointer] = createSignal<{ x: number; y: number }>();
  const commands: VectorCommand[] = [];
  const { shapes, tool } = createRoot((stop) => {
    dispose = stop;
    const shapes = createShapes({
      active: () => true, colors: () => ({ foreground: '#112233', background: '#ffffff' }), layers, activeLayer: () => 'layer',
      selectLayer: () => undefined, toScreen: (point) => point, toDocument: (point) => point, scale: () => 1, view: () => ({ left: -1000, top: -1000, right: 1000, bottom: 1000 }), frames: () => [], canEdit: () => true,
      async commit(command): Promise<OperationSettlement> {
        commands.push(command);
        if (command.action === 'put') {
          setLayers(([layer]) => [{ id: 'layer', shapes: layer!.shapes.map((shape) => command.shapes.find(({ id }) => id === shape.id) ?? shape) }]);
          flush();
        }

        return { status: 'committed' };
      },
      async preview() {}
    });
    return { shapes, tool: createReshape({ active: () => true, shapes, hovered: pointer, scale: () => 1, canEdit: () => true }) };
  });
  shapes.update({ kind: 'reshape', reach: 60 });
  void shapes.select({ layerId: 'layer', shape: square('a', 0) });
  flush();
  return {
    tool, shapes, commands: () => commands.map(({ action }) => action),
    shape: (id: string) => layers()[0]!.shapes.find((shape) => shape.id === id)!,
    hover([x, y]: [number, number]) {
      setPointer({ x, y });
      flush();
    },
    async drag(from: [number, number], to?: [number, number]) {
      tool.canvasAction.run({ x: from[0], y: from[1] });
      flush();
      if (to) {
        tool.canvasAction.move({ x: to[0], y: to[1] });
      }

      flush();
      tool.canvasAction.end(false);
      await settled();
    }
  };
}

async function settled() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  flush();
}
