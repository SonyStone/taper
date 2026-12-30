// @vitest-environment jsdom
import type { Point } from '@taperpaint/core/camera';
import { applyMatrix, type ShapeMatrix, type VectorShape } from '@taperpaint/core/vectorShapes';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { between, createTwoLines } from './createTwoLines';

let dispose: (() => void) | undefined;
afterEach(() => dispose?.());

const box: VectorShape = { id: 'box', geometry: { kind: 'rect', width: 60, height: 60 }, matrix: [1, 0, 0, 1, 0, 0], fill: '#000000' };

function mount(snap: (point: Point, own: boolean) => Point | undefined = () => undefined) {
  const [chosen, choose] = createSignal<readonly VectorShape[]>([box]);
  let shown: ShapeMatrix | undefined;
  const putPlaced = vi.fn((_: ShapeMatrix) => undefined);
  const lines = createRoot((stop) => {
    dispose = stop;
    return createTwoLines({
      active: () => true, scale: () => 1, canEdit: () => true,
      shapes: {
        chosen, nearOutline: snap, showPlaced: (matrix) => { shown = matrix; }, putPlaced, revert: async () => { shown = undefined; }, canvasAction: { enabled: () => true }
      }
    });
  });
  flush();
  return {
    lines, choose, putPlaced, shown: () => shown,
    start() {
      lines.start();
      flush();
    },
    draw([x, y]: [number, number], [u, v]: [number, number], end: 'ends' | 'cancelled' | 'goes on' = 'ends') {
      lines.canvasAction.run({ x, y });
      lines.canvasAction.move({ x: u, y: v });
      if (end !== 'goes on') {
        lines.canvasAction.end(end === 'cancelled');
      }

      flush();
    }
  };
}

it('takes the first line onto the second, turned and scaled, or only turned', () => {
  const [first, second] = [[{ x: 10, y: 0 }, { x: 30, y: 0 }], [{ x: 100, y: 50 }, { x: 100, y: 90 }]] as const;
  const matrix = between(first, second, false)!;
  expect([applyMatrix(matrix, first[0]), applyMatrix(matrix, first[1])]).toEqual(second);
  const sized = between(first, second, true)!;
  expect([applyMatrix(sized, first[0]), applyMatrix(sized, first[1])]).toEqual([{ x: 100, y: 50 }, { x: 100, y: 70 }]);
  expect(between([first[0], first[0]], second, false)).toBeUndefined();
});

it('shows where the shapes go while the second line is drawn, and keeps that as it ends', () => {
  const { lines, start, draw, shown, putPlaced } = mount();
  expect(lines.canvasAction.enabled({ altKey: false, pointerType: 'pen' })).toBe(false);
  start();
  expect(lines.view()).toMatchObject({ places: false, keepsSize: false });
  // A tap is no line.
  draw([5, 5], [6, 5]);
  expect(lines.view()).toMatchObject({ places: false, first: undefined });
  draw([0, 0], [20, 0]);
  expect(lines.view()).toMatchObject({ places: true, first: [{ x: 0, y: 0 }, { x: 20, y: 0 }], second: undefined });
  expect(shown()).toBeUndefined();

  draw([100, 100], [100, 140], 'cancelled');
  expect([lines.view()?.places, lines.view()?.second, shown()]).toEqual([true, undefined, undefined]);
  draw([100, 100], [100, 140], 'goes on');
  expect(applyMatrix(shown()!, { x: 20, y: 0 })).toEqual({ x: 100, y: 140 });
  lines.canvasAction.end(false);
  flush();
  expect(putPlaced.mock.calls).toEqual([[shown()]]);
  expect(lines.view()).toBeUndefined();

  lines.setKeepsSize(true);
  start();
  draw([0, 0], [20, 0]);
  draw([100, 100], [100, 140]);
  expect(applyMatrix(putPlaced.mock.calls[1]![0], { x: 20, y: 0 })).toEqual({ x: 100, y: 120 });
});

it('snaps the first line to the shapes themselves and the second one to the others', () => {
  const { lines, start, draw, shown } = mount(({ x, y }, own) => (own ? (x < 5 ? { x: 0, y: 0 } : undefined) : { x: Math.round(x / 50) * 50, y: Math.round(y / 50) * 50 }));
  start();
  draw([3, 2], [20, 1], 'goes on');
  expect(lines.view()).toMatchObject({ first: [{ x: 0, y: 0 }, { x: 20, y: 1 }], snaps: [{ x: 0, y: 0 }] });
  lines.canvasAction.end(false);
  draw([98, 103], [204, 97], 'goes on');
  expect(lines.view()).toMatchObject({ second: [{ x: 100, y: 100 }, { x: 200, y: 100 }], snaps: [{ x: 100, y: 100 }, { x: 200, y: 100 }] });
  expect(applyMatrix(shown()!, { x: 0, y: 0 })).toEqual({ x: 100, y: 100 });
});

it('goes back by one line and then ends, as it does when other shapes are selected', () => {
  const { lines, start, draw, choose, shown } = mount();
  start();
  draw([0, 0], [20, 0]);
  expect(lines.step('undo')).toBe(true);
  flush();
  expect(lines.view()).toMatchObject({ places: false, first: undefined });
  expect([lines.step('undo'), lines.step('undo')]).toEqual([true, false]);
  flush();
  expect(lines.view()).toBeUndefined();

  start();
  choose([structuredClone(box)]);
  flush();
  expect(lines.view()).toBeDefined();
  choose([{ ...box, id: 'other' }]);
  flush();
  expect([lines.view(), shown()]).toEqual([undefined, undefined]);
});
