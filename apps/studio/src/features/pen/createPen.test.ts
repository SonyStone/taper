// @vitest-environment jsdom
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import type { VectorNode, VectorShape } from '@taperpaint/core/vectorShapes';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createShapes, type VectorCommand, type VectorLayerView } from '../shapes';
import { createPen } from './createPen';
import { openPath } from './pathEdit';
import { fullnessGrips } from './pathHit';

let dispose: (() => void) | undefined;
beforeEach(() => localStorage.clear());
afterEach(() => dispose?.());

const plain = { shiftKey: false };
const shift = { shiftKey: true };

it('draws a path point by point, each a step of its own, and closes it at its first point', async () => {
  const { pen, commands, tap, drag, nodes, line } = mount();
  await tap([0, 0]);
  expect(commands()).toEqual([]);
  expect(pen.drawing()).toBe(true);
  await tap([100, 0]);
  await drag([100, 100], [80, 100]);
  expect(commands()).toEqual(['add', 'put']);
  expect(nodes()).toEqual([
    { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100, in: { x: 120, y: 100 }, out: { x: 80, y: 100 }, smooth: true }
  ]);
  await tap([2, 1]);
  expect(line()).toMatchObject({ closed: true, nodes: { length: 3 } });
  expect(pen.drawing()).toBe(false);
  expect(commands()).toEqual(['add', 'put', 'put']);
});

it('keeps what is drawn while the first line is still on its way to its layer', async () => {
  const { tap, nodes, commands, settle } = mount([], true);
  await tap([0, 0]);
  await tap([100, 0]);
  await tap([100, 100]);
  await tap([0, 100]);
  expect(commands()).toEqual(['add']);
  await settle();
  await settle();
  expect(commands()).toEqual(['add', 'put']);
  expect(nodes()).toHaveLength(4);
});

it('ends a line at its last point, goes on from either end, and takes back a first point alone', async () => {
  const { pen, tap, nodes, shapes } = mount();
  await tap([0, 0]);
  expect(pen.step('undo')).toBe(true);
  flush();
  expect([pen.drawing(), pen.step('undo')]).toEqual([false, false]);

  await tap([0, 0]);
  await tap([100, 0]);
  await tap([100, 0]);
  expect(pen.drawing()).toBe(false);
  expect(shapes.selected()).toBeDefined();
  await tap([0, 0]);
  expect(pen.drawing()).toBe(true);
  await tap([0, 100]);
  expect(nodes()).toEqual([{ x: 100, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 100 }]);
  // With the line ended, a press beside it lets go of it, and the next one starts another.
  pen.finish();
  flush();
  await tap([200, 200]);
  expect(shapes.selected()).toBeUndefined();
  await tap([200, 200]);
  expect(pen.drawing()).toBe(true);
});

it('changes a rectangle by its points: the shape is a path then, and only if something changed', async () => {
  const { pen, tap, drag, commands, nodes, shapes } = mount([square], false, true);
  await tap([0, 0]);
  expect(commands()).toEqual([]);
  expect(shapes.selected()?.geometry.kind).toBe('rect');
  expect(pen.picked()).toMatchObject({ kind: 'sharp', slidable: false });

  await drag([0, 0], [-20, -10]);
  expect(nodes()?.[0]).toEqual({ x: -20, y: -10 });
  expect(nodes()).toHaveLength(4);
  // The side bends where it is held.
  await drag([100, 50], [130, 50]);
  expect(nodes()?.[1]!.out).toBeDefined();
  // A tap on a side puts a point there, which its removal takes away again.
  await tap([50, 100]);
  expect(nodes()).toHaveLength(5);
  expect(nodes()?.[3]).toEqual({ x: 50, y: 100 });
  pen.remove();
  await settled();
  expect(nodes()).toHaveLength(4);
});

it('pulls a handle out of a straight line, snaps it to where the line goes on, and keeps the point smooth from then on', async () => {
  const { pen, tap, drag, nodes } = mount([square], false, true);
  await tap([100, 0]);
  // A third of the way down the right side.
  await drag([100, 33.4], [160, 2]);
  expect(nodes()?.[1]).toEqual({ x: 100, y: 0, out: { x: 160, y: 0 }, smooth: true });
  expect(pen.picked()?.kind).toBe('smooth');
  // Pulled away from there it is a corner again.
  await drag([160, 0], [150, 50]);
  expect(nodes()?.[1]).toEqual({ x: 100, y: 0, out: { x: 150, y: 50 } });
});

it('picks points in a box, and handles where the box has none, and changes them together', async () => {
  const { pen, drag, tap, nodes } = mount([square], false, true);
  await drag([-20, -20], [120, 20]);
  expect(pen.view()?.picks).toEqual([{ line: 0, node: 0, part: 'point' }, { line: 0, node: 1, part: 'point' }]);
  await drag([100, 0], [100, -30]);
  expect(nodes()?.slice(0, 2)).toEqual([{ x: 0, y: -30 }, { x: 100, y: -30 }]);
  pen.setKind('smooth');
  await settled();
  const before = nodes()!;
  expect(pen.picked()?.kind).toBe('smooth');

  // The two handles between the points: pulled to twice the length, both are.
  const [left, right] = [before[0]!.out!, before[1]!.in!];
  await drag([Math.min(left.x, right.x) - 12, Math.min(left.y, right.y) - 12], [Math.max(left.x, right.x) + 12, Math.max(left.y, right.y) + 12]);
  expect(pen.view()?.picks.map(({ part }) => part)).toEqual(['out', 'in']);
  await drag([left.x, left.y], [2 * left.x - before[0]!.x, 2 * left.y - before[0]!.y]);
  expect(nodes()![1]!.in!.x).toBeCloseTo(2 * right.x - before[1]!.x);
  expect(nodes()![1]!.in!.y).toBeCloseTo(2 * right.y - before[1]!.y);

  await tap([0, 100]);
  await tap([100, 100], shift);
  pen.remove();
  await settled();
  expect(nodes()).toHaveLength(2);
});

it('moves a point along the line while sliding, and lets go of points before the shape', async () => {
  const { pen, tap, drag, nodes, shapes } = mount([{ ...square, geometry: { kind: 'ellipse', width: 100, height: 100 } }], false, true);
  await tap([100, 50]);
  expect(pen.picked()).toMatchObject({ kind: 'smooth', slidable: true });
  pen.setSlides(true);
  flush();
  await drag([100, 50], [110, 20]);
  const { x, y } = nodes()![0]!;
  expect(Math.hypot(x - 50, y - 50)).toBeCloseTo(50, 0);
  expect(y).toBeLessThan(30);
  expect(nodes()).toHaveLength(4);

  pen.release();
  flush();
  expect([pen.picked(), shapes.selected() !== undefined]).toEqual([undefined, true]);
});

it('rounds the picked bends with the grip inside of one of them, as far as there is room', async () => {
  const { pen, drag, nodes, commands } = mount([square], false, true);
  await drag([-20, -20], [120, 20]);
  expect(pen.picked()?.corner).toEqual({ radius: 0, kind: 'round' });
  // The grip starts 26 px inside; the center of the round goes along.
  const start = 26 * Math.SQRT1_2;
  await drag([start, start], [start + 20, start + 20]);
  expect(nodes()?.map(({ corner }) => corner?.radius)).toEqual([20, 20, undefined, undefined]);
  await drag([20, 20], [90, 90]);
  expect(nodes()?.[0]!.corner?.radius).toBe(50);
  pen.corner({ kind: 'cut' });
  await settled();
  expect(pen.picked()?.corner).toEqual({ radius: 50, kind: 'cut' });
  pen.corner({ radius: 0 });
  await settled();
  expect(nodes()?.some(({ corner }) => corner)).toBe(false);
  expect(commands()).toEqual(['put', 'put', 'put', 'put']);
});

it('makes the curve at the grip between two handles fuller, the ones between picked points with it, and evens it out', async () => {
  const { pen, tap, drag, nodes, commands } = mount([{ ...square, geometry: { kind: 'ellipse', width: 200, height: 200 } }], false, true);
  const pull = async (curve: number, dx: number, dy: number) => {
    const { x, y } = fullnessGrips(pen.view()!, 1).find((grip) => grip.curve === curve)!.point;
    await drag([x, y], [x + dx, y + dy]);
  };
  /** How far the handles of the four points reach. */
  const reaches = () => nodes()!.map(({ x, y, in: before, out: after }) => [before!, after!].map((handle) => Math.round(Math.hypot(handle.x - x, handle.y - y))));
  // From the right end of the circle to its lowest point.
  await tap([200, 100]);
  await pull(0, 10, 10);
  expect(reaches()).toEqual([[55, 75], [75, 55], [55, 55], [55, 55]]);
  // Without a turn, and sideways nothing.
  expect(nodes()![0]).toMatchObject({ x: 200, out: { x: 200 }, in: { x: 200 }, smooth: true });
  const kept = commands().length;
  await pull(0, 20, -20);
  expect(reaches()[0]).toEqual([55, 75]);

  // The curves on both sides of a point are apart, those between picked points go together.
  await drag([-20, -20], [220, 220]);
  await pull(0, -10, -10);
  expect(reaches()).toEqual([[41, 55], [55, 41], [41, 41], [41, 41]]);
  expect(commands().length - kept).toBe(2);

  await tap([200, 100]);
  await drag([200, nodes()![0]!.out!.y], [200, 130]);
  expect(reaches().slice(0, 2)).toEqual([[41, 30], [55, 41]]);
  const { x, y } = fullnessGrips(pen.view()!, 1).find((grip) => grip.curve === 0)!.point;
  await tap([x, y]);
  expect(reaches().slice(0, 2)).toEqual([[41, 43], [43, 41]]);
  expect(commands().length - kept).toBe(4);
});

it('has a pulled handle snap to the length with which the line bends evenly, only while the comb shows', async () => {
  const { pen, tap, drag, nodes, shapes } = mount([{ ...square, geometry: { kind: 'ellipse', width: 200, height: 200 } }], false, true);
  const reach = 100 * (4 / 3) * (Math.SQRT2 - 1);
  await tap([200, 100]);
  await drag([200, 100 + reach], [200, 180]);
  await drag([200, 180], [200, 100 + reach + 3]);
  expect(nodes()![0]!.out).toEqual({ x: 200, y: expect.closeTo(100 + reach + 3) });
  expect(pen.view()?.comb).toBe(false);

  shapes.update({ comb: true });
  flush();
  await drag([200, 100 + reach + 3], [200, 180]);
  expect(nodes()![0]!.out).toEqual({ x: 200, y: expect.closeTo(180) });
  pen.canvasAction.run({ x: 200, y: 180 }, plain);
  pen.canvasAction.move({ x: 200, y: 100 + reach - 3 }, plain);
  flush();
  expect(pen.view()).toMatchObject({ comb: true, note: { text: 'Even curvature' } });
  pen.canvasAction.end(false);
  await settled();
  expect(nodes()![0]).toMatchObject({ out: { x: expect.closeTo(200), y: expect.closeTo(100 + reach) }, smooth: true });
});

it('tells how full a curve becomes while its grip is dragged, and shows that one alone', async () => {
  const { pen, tap } = mount([{ ...square, geometry: { kind: 'ellipse', width: 200, height: 200 } }], false, true);
  await tap([200, 100]);
  const [{ point }] = fullnessGrips(pen.view()!, 1) as [ReturnType<typeof fullnessGrips>[number]];
  pen.canvasAction.run(point, plain);
  pen.canvasAction.move({ x: point.x + 50, y: point.y + 50 }, plain);
  flush();
  expect(pen.view()).toMatchObject({ busy: true, fills: { line: 0, curve: 0 }, note: { text: '100 %' } });
  pen.canvasAction.end(true);
  await settled();
  expect(pen.view()).toMatchObject({ busy: false, fills: undefined });
});

it('shows a line without the points it can do without, and keeps that as one step or brings them back', async () => {
  const { pen, tap, commands, nodes, undo } = mount([hedged], false, true);
  const clean = async () => {
    await tap([100, 0]);
    await pen.clean();
    flush();
  };
  await clean();
  expect(pen.cleaning()).toMatchObject({ before: 10, after: 4 });
  expect(pen.picked()).toBeUndefined();
  expect(pen.view()).toMatchObject({ lines: [{ nodes: { length: 4 } }], before: [{ nodes: { length: 10 } }] });
  // A press on the canvas changes nothing meanwhile.
  await tap([50, 0]);
  expect([pen.view()?.lines[0]!.nodes.length, commands()]).toEqual([4, []]);
  pen.release();
  flush();
  expect([pen.cleaning(), pen.view()?.lines[0]!.nodes.length, pen.picked() !== undefined]).toEqual([undefined, 10, true]);

  await clean();
  expect(pen.step('undo')).toBe(true);
  flush();
  expect([pen.cleaning(), commands()]).toEqual([undefined, []]);

  await clean();
  pen.finish();
  await settled();
  expect([pen.cleaning(), commands()]).toEqual([undefined, ['put']]);
  expect(nodes()).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]);
  undo();
  flush();
  expect(nodes()).toHaveLength(10);
  // With nothing to leave out there is nothing to keep.
  await tap([0, 100]);
  await tap([100, 100], shift);
  await pen.clean();
  flush();
  pen.setCleaning(0);
  flush();
  expect(pen.cleaning()).toMatchObject({ strength: 0, before: 10, after: 8 });
});

it('wipes away the points that the brush passes, one use of it after another', async () => {
  const { pen, tap, drag, commands, nodes } = mount([hedged], false, true);
  await tap([100, 0]);
  await pen.clean();
  pen.setCleanBrush(true);
  flush();
  expect(pen.cleaning()).toMatchObject({ brush: 'ready', before: 10, after: 10 });
  // Over the lower side and its corner, which stays.
  await drag([110, 105], [60, 105]);
  expect(pen.cleaning()).toMatchObject({ brush: 'used', after: 9 });
  expect(pen.view()?.lines[0]!.nodes).toContainEqual({ x: 100, y: 100 });
  // Where there is nothing, nothing is used.
  await drag([300, 300], [320, 300]);
  await tap([40, 10]);
  expect(pen.cleaning()?.after).toBe(8);
  pen.step('undo');
  flush();
  expect(pen.cleaning()?.after).toBe(9);
  pen.canvasAction.run({ x: 0, y: 50 }, plain);
  flush();
  expect(pen.view()).toMatchObject({ brush: { at: { x: 0, y: 50 } }, lines: [{ nodes: { length: 8 } }] });
  pen.canvasAction.end(true);
  flush();
  expect(pen.cleaning()?.after).toBe(9);
  // Without the brush it is all of the line again.
  pen.setCleanBrush(false);
  flush();
  expect(pen.cleaning()?.after).toBe(4);
  pen.setCleanBrush(true);
  flush();
  await drag([110, 105], [30, 105]);
  pen.finish();
  await settled();
  expect(commands()).toEqual(['put']);
  expect(nodes()).toHaveLength(8);
});

it('stops cleaning when the drawing changes by itself', async () => {
  const { pen, tap, undo, drag } = mount([hedged], false, true);
  await drag([100, 0], [110, -10]);
  await pen.clean();
  flush();
  expect(pen.cleaning()).toBeDefined();
  undo();
  flush();
  expect(pen.cleaning()).toBeUndefined();
  await tap([100, 0]);
  expect(pen.picked()).toBeDefined();
});

it('forgets what was picked when the drawing changes the points by itself', async () => {
  const { pen, tap, undo, nodes } = mount([square], false, true);
  await tap([50, 0]);
  expect(nodes()).toHaveLength(5);
  expect(pen.view()?.picks).toHaveLength(1);
  undo();
  flush();
  expect(pen.view()?.picks).toEqual([]);
});

it('drops a cancelled drag, and takes the outline of another shape only', async () => {
  const other = { ...square, id: 'other', matrix: [1, 0, 0, 1, 300, 0] } satisfies VectorShape;
  const { pen, tap, commands, shapes, nodes } = mount([square, other], false, true);
  pen.canvasAction.run({ x: 0, y: 0 }, plain);
  pen.canvasAction.move({ x: 50, y: 50 }, plain);
  flush();
  expect(pen.view()?.lines[0]!.nodes[0]).toMatchObject({ x: 50, y: 50 });
  pen.canvasAction.end(true);
  await settled();
  expect(pen.view()?.lines[0]!.nodes[0]).toMatchObject({ x: 0, y: 0 });
  expect([commands(), nodes()]).toEqual([[], undefined]);

  await tap([300, 50]);
  expect(shapes.selected()?.id).toBe('other');
  // In the middle of its fill a new path starts, once the shape is let go.
  await tap([350, 50]);
  await tap([350, 50]);
  expect(shapes.selected()).toBeUndefined();
  expect(pen.drawing()).toBe(true);
});

it('works on the points of all selected shapes together, and leaves out a shape without any', async () => {
  const row = (id: string, y: number): VectorShape => ({
    id, matrix: [1, 0, 0, 1, 0, y], stroke: { color: '#000000', width: 4 },
    geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }] }
  });
  const { pen, shapes, tap, drag, commands, layers } = mount([row('low', 0), row('middle', 50), row('high', 200)], false, true);
  await tap([50, 50], shift);
  await tap([50, 200], shift);
  expect(shapes.chosen().map(({ id }) => id)).toEqual(['low', 'middle', 'high']);
  expect(pen.view()!.lines).toHaveLength(3);

  await drag([90, -20], [120, 70]);
  expect(pen.picked()?.points).toHaveLength(2);
  expect(pen.atHand().map(({ id }) => id)).toEqual(['low', 'middle']);
  await drag([100, 50], [100, 80]);
  const ends = () => layers()[0]!.shapes.map((shape) => { const { x, y } = openPath(shape)!.lines[0]!.nodes.at(-1)!; return [shape.id, x, y]; });
  expect(ends()).toEqual([['low', 100, 30], ['middle', 100, 80], ['high', 100, 200]]);
  expect(commands()).toEqual(['put']);

  // Both points of one line and one of another: a line needs two.
  await drag([-20, 40], [120, 90]);
  pen.remove();
  await settled();
  expect(layers()[0]!.shapes.map(({ id }) => id)).toEqual(['low', 'high']);
  expect(shapes.chosen().map(({ id }) => id)).toEqual(['low', 'high']);
  expect(commands()).toEqual(['put', 'replace']);
});

/** The square with more points on its sides, three of them on the lower one. */
const hedged: VectorShape = {
  id: 'hedged', matrix: [1, 0, 0, 1, 0, 0], fill: '#ff0000',
  geometry: { kind: 'path', subpaths: [{ closed: true, nodes: [
    { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 70, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 100, y: 100 }, { x: 80, y: 100 }, { x: 40, y: 100 }, { x: 0, y: 100 }, { x: 0, y: 50 }
  ] }] }
};
const square: VectorShape = { id: 'square', geometry: { kind: 'rect', width: 100, height: 100 }, matrix: [1, 0, 0, 1, 0, 0], fill: '#ff0000' };

/** The pen over a drawing with `shapes` on one layer, the first of them selected on demand. `held` keeps changes until `settle`. */
function mount(shapes: VectorShape[] = [], held = false, select = false) {
  const [layers, setLayers] = createSignal<readonly VectorLayerView[]>([{ id: 'a', shapes }]);
  const past: (readonly VectorLayerView[])[] = [];
  const commands: VectorCommand[] = [];
  const waiting: (() => void)[] = [];
  const own = createRoot((stop) => {
    dispose = stop;
    const tool = createShapes({
      active: () => true,
      colors: () => ({ foreground: '#112233', background: '#ffffff' }),
      layers,
      activeLayer: () => 'a',
      selectLayer: () => undefined,
      toScreen: (point) => point, toDocument: (point) => point,
      scale: () => 1,
      view: () => ({ left: -1000, top: -1000, right: 1000, bottom: 1000 }), frames: () => [], canEdit: () => true,
      async commit(command): Promise<OperationSettlement> {
        commands.push(command);
        await new Promise<void>((resolve) => (held ? void waiting.push(resolve) : resolve()));
        past.push(layers());
        setLayers(applied(command));
        flush();
        return { status: 'committed' };
      },
      async preview() {}
    });
    const pen = createPen({
      active: () => true, shapes: tool, hovered: () => undefined, toScreen: (point) => point, toDocument: (point) => point,
      scale: () => 1, comb: () => tool.settings().comb, canEdit: () => true
    });
    return { tool, pen };
  });
  own.tool.update({ kind: 'pen' });
  flush();
  if (select) {
    void own.tool.select({ layerId: 'a', shape: shapes[0]! });
    flush();
  }

  const press = async (contact: { shiftKey: boolean }, from: [number, number], ...to: [number, number][]) => {
    own.pen.canvasAction.run({ x: from[0], y: from[1] }, contact);
    for (const [x, y] of to) {
      own.pen.canvasAction.move({ x, y }, contact);
      flush();
    }
    own.pen.canvasAction.end(false);
    await settled();
  };
  const line = () => {
    const shape = layers()[0]!.shapes[0];
    // Where the points lie on the drawing, whatever the shape is placed with.
    return shape?.geometry.kind === 'path' ? openPath(shape)?.lines[0] : undefined;
  };
  return {
    pen: own.pen, shapes: own.tool, layers,
    commands: () => commands.map(({ action }) => action),
    tap: (at: [number, number], contact = plain) => press(contact, at),
    drag: (from: [number, number], to: [number, number], contact = plain) => press(contact, from, to),
    line, nodes: (): readonly VectorNode[] | undefined => line()?.nodes,
    undo: () => setLayers(past.pop()!),
    async settle() {
      waiting.shift()?.();
      await settled();
    }
  };

  function applied(command: VectorCommand) {
    return ([layer]: readonly VectorLayerView[]): readonly VectorLayerView[] => {
      const { id, shapes } = layer!;
      switch (command.action) {
        case 'add':
          return [{ id, shapes: [...shapes, command.shape] }];
        case 'put':
          return [{ id, shapes: shapes.map((shape) => command.shapes.find(({ id }) => id === shape.id) ?? shape) }];
        case 'replace':
          return [{ id, shapes: shapes.flatMap((shape) => command.shapes.find(({ id }) => id === shape.id) ?? (command.ids.includes(shape.id) ? [] : shape)) }];
        case 'remove':
          return [{ id, shapes: shapes.filter(({ id }) => !command.ids.includes(id)) }];
        default:
          return [layer!];
      }
    };
  }
}

async function settled() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  flush();
}
