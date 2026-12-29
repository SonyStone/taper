// @vitest-environment jsdom
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import { placedOutline, type VectorShape } from '@taperpaint/core/vectorShapes';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createShapes, type VectorCommand, type VectorLayerView } from '../shapes';
import { createPencil } from './createPencil';

let dispose: (() => void) | undefined;
beforeEach(() => localStorage.clear());
afterEach(() => dispose?.());

it('makes a clean path of a line drawn by hand and selects it', async () => {
  const { draw, shapes, tool } = mount();
  await draw(...along([0, 0], [200, 0], 1.2));
  expect(shapes()).toMatchObject([{ stroke: { color: '#112233', width: 8 }, geometry: { subpaths: [{ closed: false, nodes: { length: 2 } }] } }]);
  expect(shapes()[0]!.fill).toBeUndefined();
  expect(tool.selected()?.id).toBe(shapes()[0]!.id);
  expect(tool.drawing()).toBeUndefined();
});

it('goes on with the selected line from its end, without a bend where the hand made none', async () => {
  const { draw, shapes, commands, pencil } = mount();
  await draw(...along([0, 0], [200, 0]));
  expect(pencil.view()?.ends).toHaveLength(2);
  await draw(...along([204, 3], [400, 10]));
  expect(commands()).toEqual(['add', 'put']);
  expect(ends(shapes()[0]!)).toEqual([[0, 0], [400, 10]]);
  // And from its start, which then is the one that moves on.
  await draw(...along([2, 0], [0, 150]));
  expect(shapes()).toHaveLength(1);
  expect(ends(shapes()[0]!)).toEqual([[400, 10], [0, 150]]);
  // Back to the other end it closes.
  await draw(...along([0, 150], [200, 300]), ...along([200, 300], [398, 14]));
  expect(shapes()).toMatchObject([{ geometry: { subpaths: [{ closed: true }] } }]);
  // Somewhere else is another line.
  await draw(...along([0, 500], [100, 500]));
  expect(shapes()).toHaveLength(2);
});

it('closes a line that comes back to its start, but not one that never left it', async () => {
  const { draw, shapes, pencil } = mount();
  const circle = Array.from({ length: 100 }, (_, index): [number, number] => [100 + Math.cos(index / 16) * 80, 100 + Math.sin(index / 16) * 80]);
  await draw(...circle);
  expect(shapes()).toMatchObject([{ geometry: { subpaths: [{ closed: true }] } }]);
  await draw([300, 300], [301, 301]);
  expect(shapes()).toHaveLength(1);
  await draw(...along([300, 300], [312, 300]), ...along([312, 300], [305, 304]));
  expect(shapes()).toMatchObject([{}, { geometry: { subpaths: [{ closed: false }] } }]);
  expect(pencil.view()?.closing).toBeUndefined();
});

it('cuts tails with a sweep or a tap, shows what goes, and joins the ends', async () => {
  const { draw, shapes, pencil, commands, settle } = mount();
  await draw(...along([0, 100], [230, 100]));
  await draw(...along([200, 0], [200, 160]));
  pencil.setCuts(true);
  flush();
  pencil.canvasAction.run({ x: 215, y: 80 }, contact([215, 80]));
  await vi.waitFor(() => {
    pencil.canvasAction.move({ x: 215, y: 120 }, contact([215, 120]));
    flush();
    expect(pencil.view()?.sweep?.picked).toHaveLength(1);
  });
  pencil.canvasAction.end(false);
  await settle();
  expect(pencil.view()?.sweep).toBeUndefined();
  expect(ends(shapes()[0]!)).toEqual([[0, 100], [200, 100]]);
  expect(shapes()).toHaveLength(2);
  await draw([200, 150]);
  await settle();
  expect(shapes()).toHaveLength(1);
  expect(ends(shapes()[0]!)).toEqual([[0, 100], [200, 0]]);
  expect(commands()).toEqual(['add', 'add', 'replace', 'replace']);
});

it('makes a line as wide as a pen presses, with few stops, and goes on with it', async () => {
  const { draw, shapes, tool } = mount();
  const press = (_: unknown, index: number) => Math.min(1, index / 20);
  await draw.pen(along([0, 0], [200, 0]), press);
  const widths = () => {
    const { geometry } = shapes()[0]!;
    return geometry.kind === 'path' ? geometry.subpaths[0]!.widths : undefined;
  };
  expect(widths()!.length).toBeLessThan(12);
  expect(widths()![0]!.left).toBeLessThan(0.2);
  expect(Math.max(...widths()!.map(({ left }) => left))).toBeCloseTo(1, 1);
  const count = widths()!.length;
  await draw.pen(along([200, 0], [300, 100]), press);
  expect(shapes()).toHaveLength(1);
  expect(widths()!.length).toBeGreaterThan(count);
  expect(widths()!.every(({ at }, index, all) => !index || at > all[index - 1]!.at)).toBe(true);

  tool.update({ pressure: false });
  flush();
  await draw.pen(along([0, 300], [200, 300]), press);
  expect(shapes()[1]!.geometry).toMatchObject({ subpaths: [{ nodes: { length: 2 } }] });
  expect(JSON.stringify(shapes()[1])).not.toContain('widths');
});

it('drops a cancelled line', async () => {
  const { pencil, shapes, tool } = mount();
  pencil.canvasAction.run({ x: 0, y: 0 }, contact([0, 0]));
  pencil.canvasAction.move({ x: 50, y: 0 }, contact([50, 0]));
  flush();
  expect(tool.drawing()).toBeDefined();
  pencil.canvasAction.end(true);
  flush();
  expect([tool.drawing(), shapes()]).toEqual([undefined, []]);
});

let time = 0;
function contact([x, y]: [number, number], pressure = 1, pointerType = 'mouse') {
  time += 8;
  return { shiftKey: false, samples: [{ x, y, pressure, time, pointerType }] };
}

/** Points on the way from one place to another, off it by up to `shake`. */
function along(from: [number, number], to: [number, number], shake = 0): [number, number][] {
  return Array.from({ length: 41 }, (_, index) => {
    const share = index / 40;
    return [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share + (index % 40 ? Math.sin(index * 2.4) * shake : 0)];
  });
}

/** Where the only line of `shape` starts and ends, rounded. */
function ends(shape: VectorShape) {
  const [{ start, curves }] = placedOutline(shape) as [ReturnType<typeof placedOutline>[number]];
  return [start, curves.at(-1)![2]].map(({ x, y }) => [Math.round(x) + 0, Math.round(y) + 0]);
}

/** The pencil over a drawing with one vector layer that keeps every change at once. */
function mount() {
  const [layers, setLayers] = createSignal<readonly VectorLayerView[]>([{ id: 'a', shapes: [] }]);
  const commands: VectorCommand[] = [];
  const { tool, pencil } = createRoot((stop) => {
    dispose = stop;
    const tool = createShapes({
      active: () => true, colors: () => ({ foreground: '#112233', background: '#ffffff' }), layers, activeLayer: () => 'a',
      selectLayer: () => undefined, toScreen: (point) => point, toDocument: (point) => point, scale: () => 1, view: () => ({ left: -1000, top: -1000, right: 1000, bottom: 1000 }), frames: () => [], canEdit: () => true,
      async commit(command): Promise<OperationSettlement> {
        commands.push(command);
        setLayers(([layer]) => [{ id: 'a', shapes: applied(layer!.shapes, command) }]);
        flush();
        return { status: 'committed' };
      },
      async preview() {}
    });
    const pencil = createPencil({ active: () => true, shapes: tool, layers, activeLayer: () => 'a', hovered: () => undefined, scale: () => 1, canEdit: () => true });
    return { tool, pencil };
  });
  tool.update({ kind: 'pencil', smoothing: 4 });
  flush();
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    flush();
  };
  const stroke = async (points: [number, number][], pressure: (point: unknown, index: number) => number, pointerType: string) => {
    points.forEach(([x, y], index) => {
      const at = contact([x, y], pressure(undefined, index), pointerType);
      if (index) {
        pencil.canvasAction.move({ x, y }, at);
      } else {
        pencil.canvasAction.run({ x, y }, at);
      }
    });
    flush();
    pencil.canvasAction.end(false);
    await settle();
  };
  return {
    tool, pencil, settle, shapes: () => layers()[0]!.shapes, commands: () => commands.map(({ action }) => action),
    draw: Object.assign((...points: [number, number][]) => stroke(points, () => 1, 'mouse'), {
      pen: (points: [number, number][], pressure: (point: unknown, index: number) => number) => stroke(points, pressure, 'pen')
    })
  };
}

function applied(shapes: readonly VectorShape[], command: VectorCommand): readonly VectorShape[] {
  switch (command.action) {
    case 'add': return [...shapes, command.shape];
    case 'put': return shapes.map((shape) => command.shapes.find(({ id }) => id === shape.id) ?? shape);
    case 'replace': return [...shapes.flatMap((shape) => {
      const kept = command.shapes.find(({ id }) => id === shape.id);
      return kept ? [kept] : command.ids.includes(shape.id) ? [] : [shape];
    }), ...command.shapes.filter(({ id }) => !shapes.some((shape) => shape.id === id))];
    default: return shapes;
  }
}
