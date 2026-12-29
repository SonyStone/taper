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

it('rubs a line thicker and thinner, and smooths with Shift', async () => {
  const { tool, drag, shape, commands } = mount({ stroke: { color: '#000000', width: 10 } });
  tool.setKind('widen');
  flush();
  expect(covers(shape('a'), 208, 100)).toBe(false);
  await drag([200, 60], [200, 140]);
  expect([covers(shape('a'), 208, 100), covers(shape('a'), 100, -8)]).toEqual([true, false]);
  await drag([200, 60], [200, 140], true);
  expect(covers(shape('a'), 208, 100)).toBe(false);
  tool.setKind('push');
  flush();
  await drag([230, -30], [170, 30], true);
  expect([covers(shape('a'), 201, -1), covers(shape('a'), 100, 100)]).toEqual([false, true]);
  expect(commands()).toEqual(['put', 'put', 'put']);
});

it('turns the outline as a clock hand goes for a drag to the right, on a mirrored drawing too', async () => {
  // The square lies up and to the left of its corner: what turns it by a quarter puts it to the right of that, or under it.
  for (const [way, right, under] of [[1, true, false], [-1, false, true]] as const) {
    const { tool, drag, shape, commands } = mount({}, ({ x, y }) => ({ x: x * way, y }));
    tool.setKind('twirl');
    flush();
    await drag([200, 200], [200 + 60 * way, 200]);
    expect([covers(shape('a'), 207, 193), covers(shape('a'), 193, 207), covers(shape('a'), 193, 193)]).toEqual([right, under, false]);
    expect(commands()).toEqual(['put']);
    dispose!();
  }
});

it('blows the outline up for a drag to the right and draws it together to the left, the brush staying where it was pressed', async () => {
  const { tool, drag, shape } = mount();
  tool.setKind('pinch');
  flush();
  tool.canvasAction.run({ x: 180, y: 100 });
  tool.canvasAction.move({ x: 240, y: 100 });
  flush();
  expect(tool.view()?.circle).toEqual({ x: 180, y: 100 });
  tool.canvasAction.end(false);
  await settled();
  expect(covers(shape('a'), 212, 100)).toBe(true);
  await drag([180, 100], [60, 100]);
  expect(covers(shape('a'), 202, 100)).toBe(false);
});

it('leaves a shape without a line alone where lines are thickened', async () => {
  const { tool, drag, commands } = mount();
  tool.setKind('widen');
  flush();
  await drag([200, 60], [200, 140]);
  expect(commands()).toEqual([]);
});

const covers = (shape: VectorShape, x: number, y: number) => !!shapeAt([shape], { x, y }, 0);

/** The tool over two squares, the first of them selected, in a drawing that keeps every change at once. */
function mount(look: Partial<VectorShape> = {}, toScreen = (point: { x: number; y: number }) => point) {
  const [layers, setLayers] = createSignal<readonly VectorLayerView[]>([{ id: 'layer', shapes: [{ ...square('a', 0), ...look }, square('b', 400)] }]);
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
    return { shapes, tool: createReshape({ active: () => true, shapes, hovered: pointer, toScreen, scale: () => 1, canEdit: () => true }) };
  });
  shapes.update({ kind: 'reshape', reach: 60 });
  void shapes.select({ layerId: 'layer', shape: layers()[0]!.shapes[0]! });
  flush();
  return {
    tool, shapes, commands: () => commands.map(({ action }) => action),
    shape: (id: string) => layers()[0]!.shapes.find((shape) => shape.id === id)!,
    hover([x, y]: [number, number]) {
      setPointer({ x, y });
      flush();
    },
    async drag(from: [number, number], to?: [number, number], shiftKey = false) {
      tool.canvasAction.run({ x: from[0], y: from[1] }, { shiftKey });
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
