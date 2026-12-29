// @vitest-environment jsdom
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import { gradientEnds, isGradient, type Gradient } from '@taperpaint/core/vectorPaint';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createShapes, type VectorCommand, type VectorLayerView } from '../shapes';
import { createShapeGradient } from './createShapeGradient';

let dispose: (() => void) | undefined;
beforeEach(() => localStorage.clear());
afterEach(() => dispose?.());

const rect: VectorShape = { id: 'rect', matrix: [1, 0, 0, 1, 100, 100], fill: '#ff0000', geometry: { kind: 'rect', width: 200, height: 100 } };
const round = ({ x, y }: { x: number; y: number }) => [Math.round(x), Math.round(y)];

it('paints a shape from its own color to the current one along a drag, and again along another', async () => {
  const { drag, gradient, ends, commands } = mount(rect);
  await drag([120, 150], [280, 150]);
  expect(gradient()).toMatchObject({ kind: 'linear', stops: [{ at: 0, color: '#ff0000' }, { at: 1, color: '#112233' }] });
  expect(ends()).toEqual([[120, 150], [280, 150]]);
  // Away from the line, so that it is drawn anew; with Shift on one of the eight directions.
  await drag([110, 110], [180, 184], true);
  expect(ends()).toEqual([[110, 110], [182, 182]]);
  expect(gradient()!.stops).toHaveLength(2);
  expect(commands()).toEqual(['put', 'put']);
});

it('drags the ends, and colors along the line between those beside them', async () => {
  const { tool, drag, gradient, ends } = mount(rect);
  await drag([100, 150], [300, 150]);
  await drag([300, 150], [300, 200]);
  expect([ends(), tool.picked()]).toEqual([[[100, 150], [300, 200]], { at: 1, color: '#112233', alpha: 1 }]);
  await drag([300, 200], [300, 150]);
  // A tap puts a color on the line that changes nothing yet.
  await drag([150, 150]);
  expect(gradient()!.stops[1]).toEqual({ at: 0.25, color: '#c4090d' });
  await drag([150, 150], [250, 190]);
  expect(gradient()!.stops.map(({ at }) => at)).toEqual([0, 0.75, 1]);
  await drag([200, 150], [290, 150]);
  // The new one stops at the one it was dragged against.
  expect(gradient()!.stops.map(({ at }) => at)).toEqual([0, 0.75, 0.75, 1]);
});

it('changes the picked color, turns the gradient round and takes colors away until two are left', async () => {
  const { tool, drag, gradient } = mount(rect);
  await drag([100, 150], [300, 150]);
  await drag([200, 150]);
  tool.setStop({ color: '#00ff00', alpha: 0.5 });
  await settled();
  expect(gradient()!.stops[1]).toEqual({ at: 0.5, color: '#00ff00', alpha: 0.5 });
  tool.setStop({ alpha: 1 });
  await settled();
  expect(gradient()!.stops[1]).toEqual({ at: 0.5, color: '#00ff00' });
  await drag([100, 150]);
  tool.reverse();
  await settled();
  expect([gradient()!.stops.map(({ color }) => color), tool.picked()?.color]).toEqual([['#112233', '#00ff00', '#ff0000'], '#ff0000']);
  expect(tool.canRemove()).toBe(true);
  tool.remove();
  await settled();
  expect([gradient()!.stops.length, tool.picked(), tool.canRemove()]).toEqual([2, undefined, false]);
});

it('runs across the box or from its middle, and one becomes the other and back', async () => {
  const { tool, drag, gradient, ends } = mount(rect);
  tool.setKind('linear');
  await settled();
  expect(ends()).toEqual([[100, 150], [300, 150]]);
  tool.setKind('radial');
  await settled();
  expect([gradient()!.kind, ends()]).toEqual(['radial', [[200, 150], [300, 150]]]);
  // The mark beside the middle makes the circle an ellipse, and the middle takes all of it along.
  await drag([200, 250], [200, 200]);
  await drag([200, 150], [210, 160]);
  expect([ends(), round(gradientEnds(gradient()!).side)]).toEqual([[[210, 160], [310, 160]], [210, 210]]);
  await drag([210, 210], [210, 210]);
  tool.setKind('linear');
  await settled();
  expect(ends()).toEqual([[110, 160], [310, 160]]);
});

it('works on the line of a shape that has only that, or that is chosen, and leaves the fill', async () => {
  const both: VectorShape = { ...rect, stroke: { color: '#0000ff', width: 10 } };
  const { tool, drag, shape } = mount(both);
  expect([tool.both(), tool.part()]).toEqual([true, 'fill']);
  tool.setPart('line');
  flush();
  await drag([100, 100], [300, 100]);
  expect(shape()).toMatchObject({ fill: '#ff0000', stroke: { width: 10, color: { stops: [{ color: '#0000ff' }, { color: '#112233' }] } } });
  dispose!();

  const { fill: _, ...hollow } = both;
  const other = mount(hollow);
  await other.drag([100, 100], [300, 100]);
  expect([other.tool.both(), other.shape().fill, isGradient(other.shape().stroke!.color)]).toEqual([false, undefined, true]);
});

it('drops a cancelled drag, and lets go of the shape with a tap beside it', async () => {
  const { tool, drag, shape, commands, shapes } = mount(rect);
  tool.canvasAction.run({ x: 120, y: 150 });
  tool.canvasAction.move({ x: 200, y: 150 }, { shiftKey: false });
  flush();
  expect(tool.view()?.gradient?.stops).toHaveLength(2);
  tool.canvasAction.end(true);
  await settled();
  expect([shape().fill, commands(), tool.view()?.gradient, tool.view()?.outline.length]).toEqual(['#ff0000', [], undefined, 1]);
  await drag([500, 500]);
  expect(shapes.selected()).toBeUndefined();
});

/** The tool with `shape` selected, over a drawing that keeps every change at once. */
function mount(shape: VectorShape) {
  const [layers, setLayers] = createSignal<readonly VectorLayerView[]>([{ id: 'a', shapes: [shape] }]);
  const commands: VectorCommand[] = [];
  const colors = () => ({ foreground: '#112233', background: '#ffffff' });
  const { shapes, tool } = createRoot((stop) => {
    dispose = stop;
    const shapes = createShapes({
      active: () => true, colors, layers, activeLayer: () => 'a',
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
    return { shapes, tool: createShapeGradient({ active: () => true, shapes, colors, hovered: () => undefined, scale: () => 1, canEdit: () => true }) };
  });
  shapes.update({ kind: 'gradient' });
  void shapes.select({ layerId: 'a', shape });
  flush();
  const current = () => layers()[0]!.shapes[0]!;
  const gradient = () => [current().fill, current().stroke?.color].find((paint): paint is Gradient => isGradient(paint));
  return {
    tool, shapes, shape: current, gradient, commands: () => commands.map(({ action }) => action),
    ends() {
      const { start, end } = gradientEnds(gradient()!);
      return [start, end].map(round);
    },
    async drag(from: [number, number], to?: [number, number], shiftKey = false) {
      tool.canvasAction.run({ x: from[0], y: from[1] });
      if (to) {
        tool.canvasAction.move({ x: to[0], y: to[1] }, { shiftKey });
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
