// @vitest-environment jsdom
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createShapes, type VectorCommand, type VectorLayerView } from '../shapes';
import { createLineWidth } from './createLineWidth';

let dispose: (() => void) | undefined;
beforeEach(() => localStorage.clear());
afterEach(() => dispose?.());

const line: VectorShape = {
  id: 'line', matrix: [1, 0, 0, 1, 0, 100], stroke: { color: '#112233', width: 20 },
  geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 300, y: 0 }] }] }
};

it('makes a line wider where it is dragged away from, and leaves its ends as they were', async () => {
  const { tool, drag, widths, commands } = mount(line);
  await drag([150, 105], [150, 115]);
  expect(widths()).toEqual([{ at: 0, left: 1, right: 1 }, { at: expect.closeTo(0.5), left: 2, right: 2 }, { at: 1, left: 1, right: 1 }]);
  expect(tool.picked()).toBeCloseTo(2);
  // Only the upper side, which is the left one of a line to the right.
  tool.setOneSided(true);
  flush();
  await drag([150, 80], [150, 95]);
  expect(widths()![1]).toEqual({ at: expect.closeTo(0.5), left: 0.5, right: 2 });
  // Near the line itself it snaps to nothing.
  await drag([150, 120], [150, 101]);
  expect(widths()![1]!.right).toBe(0);
  expect(commands()).toEqual(['put', 'put', 'put']);
});

it('picks a stop, sets its width, moves it along between the others and takes it away', async () => {
  const { tool, drag, widths, shapes } = mount(line);
  await drag([150, 100]);
  expect(widths()).toHaveLength(3);
  tool.setWidth(3);
  await settled();
  expect([tool.picked(), widths()![1]!.left]).toEqual([3, 3]);
  await drag([150, 100], [240, 103]);
  expect(widths()![1]!.at).toBeCloseTo(0.8);
  await drag([240, 100], [400, 100]);
  expect(widths()![1]!.at).toBeCloseTo(0.99);
  tool.remove();
  await settled();
  expect(widths()).toHaveLength(2);
  tool.shape(false);
  await settled();
  expect([widths(), tool.varies()]).toEqual([undefined, false]);
  await drag([150, 300]);
  expect(shapes.selected()).toBeUndefined();
});

it('tapers the ends of a line, and gives a rectangle a line of its own', async () => {
  const { tool, widths } = mount(line);
  tool.shape(true);
  await settled();
  expect(widths()!.map(({ left }) => left)).toEqual([0, 1, 1, 0]);
  dispose!();

  const rect: VectorShape = { ...line, geometry: { kind: 'rect', width: 100, height: 100 } };
  const other = mount(rect);
  await other.drag([50, 100], [50, 80]);
  // The first stop of a closed line has another opposite, where the line keeps its width.
  expect(other.widths()).toEqual([{ at: expect.closeTo(0.5), left: 3, right: 3 }, { at: expect.closeTo(2.5), left: 1, right: 1 }]);
});

it('drops a cancelled drag', async () => {
  const { tool, widths, commands, shapes } = mount(line);
  tool.canvasAction.run({ x: 150, y: 100 }, { shiftKey: false });
  tool.canvasAction.move({ x: 150, y: 130 });
  flush();
  expect(tool.view()?.stops).toHaveLength(3);
  tool.canvasAction.end(true);
  await settled();
  expect([widths(), commands(), tool.view()?.stops.length, shapes.selected() !== undefined]).toEqual([undefined, [], 0, true]);
});

/** The tool with `shape` selected, over a drawing that keeps every change at once. */
function mount(shape: VectorShape) {
  const [layers, setLayers] = createSignal<readonly VectorLayerView[]>([{ id: 'a', shapes: [shape] }]);
  const commands: VectorCommand[] = [];
  const { shapes, tool } = createRoot((stop) => {
    dispose = stop;
    const shapes = createShapes({
      active: () => true, colors: () => ({ foreground: '#112233', background: '#ffffff' }), layers, activeLayer: () => 'a',
      selectLayer: () => undefined, toScreen: (point) => point, toDocument: (point) => point, scale: () => 1, view: () => ({ left: -1000, top: -1000, right: 1000, bottom: 1000 }), frames: () => [], canEdit: () => true,
      async commit(command): Promise<OperationSettlement> {
        commands.push(command);
        if (command.action === 'put') {
          setLayers([{ id: 'a', shapes: command.shapes }]);
          flush();
        }

        return { status: 'committed' };
      },
      async preview() {}
    });
    return { shapes, tool: createLineWidth({ active: () => true, shapes, hovered: () => undefined, scale: () => 1, canEdit: () => true }) };
  });
  shapes.update({ kind: 'width' });
  void shapes.select({ layerId: 'a', shape });
  flush();
  return {
    tool, shapes, commands: () => commands.map(({ action }) => action),
    widths() {
      const { geometry } = layers()[0]!.shapes[0]!;
      return geometry.kind === 'path' ? geometry.subpaths[0]!.widths : undefined;
    },
    async drag(from: [number, number], to?: [number, number]) {
      tool.canvasAction.run({ x: from[0], y: from[1] }, { shiftKey: false });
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
