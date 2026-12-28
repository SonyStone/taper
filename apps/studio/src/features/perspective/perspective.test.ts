import type { Sample } from '@taperpaint/core/brush';
import { defaultBrush } from '@taperpaint/core/brush';
import type { CanvasStrokeCommand } from '@taperpaint/core/input';
import { createRoot, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { createPerspective } from './createPerspective';
import { createStrokeGuide } from './createStrokeGuide';
import { guideAngles, perspectiveDirection, type Perspective } from './perspective';

it('takes the line a stroke sets out on: to a point, level, or upright, as the number of points has it', () => {
  const one = [{ x: 100, y: 0 }];
  const start = { x: 0, y: 100 };
  const towards = expect.closeTo(Math.SQRT1_2, 6);
  expect(perspectiveDirection(one, start, { x: 5, y: -4 })).toEqual({ x: towards, y: expect.closeTo(-Math.SQRT1_2, 6) });
  // Away from the point is along the same line.
  expect(perspectiveDirection(one, start, { x: -5, y: 4 })).toEqual({ x: expect.closeTo(-Math.SQRT1_2, 6), y: towards });
  expect(perspectiveDirection(one, start, { x: -9, y: 1 })).toEqual({ x: -1, y: expect.closeTo(0) });
  expect(perspectiveDirection(one, start, { x: 1, y: 9 })).toEqual({ x: expect.closeTo(0), y: 1 });

  // Two points on a tilted horizon: uprights stand square to it, and nothing is level.
  const two = [{ x: 0, y: 0 }, { x: 300, y: 400 }];
  expect(perspectiveDirection(two, { x: 150, y: -500 }, { x: -8, y: 6 })).toEqual({ x: expect.closeTo(-0.8), y: expect.closeTo(0.6) });

  // Three points leave nothing parallel: an upright heading takes the nearest of their lines.
  const three = [{ x: -1000, y: 0 }, { x: 1000, y: 0 }, { x: 50, y: 900 }];
  const down = perspectiveDirection(three, { x: 0, y: 0 }, { x: 0, y: 10 })!;
  expect(down.x / down.y).toBeCloseTo(50 / 900, 6);

  // On the point itself its line has no direction.
  expect(perspectiveDirection(one, one[0]!, { x: 5, y: 4 })).toEqual({ x: 1, y: 0 });
});

it('draws lines at angles that stay as the view moves, enough of them for a far point too', () => {
  const view = (left: number, top: number, size: number) => [
    { x: left, y: top }, { x: left + size, y: top }, { x: left + size, y: top + size }, { x: left, y: top + size }
  ];
  expect(guideAngles({ x: 50, y: 50 }, view(0, 0, 100))).toHaveLength(48);
  const near = guideAngles({ x: -100, y: 50 }, view(0, 0, 100));
  const shifted = guideAngles({ x: -100, y: 50 }, view(0, 20, 100));
  expect(near.length).toBeGreaterThanOrEqual(9);
  expect(shifted.filter((angle) => near.some((other) => Math.abs(other - angle) < 1e-9)).length).toBeGreaterThan(5);

  const far = guideAngles({ x: 50, y: -40_000 }, view(0, 0, 100));
  expect(far.length).toBeGreaterThanOrEqual(8);
  for (const angle of far) {
    expect(Math.abs(angle - Math.PI / 2)).toBeLessThan(0.002);
  }
});

it('keeps a stroke on its line once the pen has gone far enough to tell it, there and back', () => {
  const { guide, sent } = strokes({ on: true, snap: true, points: [{ x: 1000, y: 0 }] });
  guide.guide(begin(0, 0, 2));
  expect(guide.guiding()).toBe(true);
  // At twice the zoom, 10 CSS pixels are 5 of the drawing.
  guide.guide(samples([3, 1]));
  expect(sent).toHaveLength(1);
  guide.guide({ ...samples([6, 2]), predicted: [sample(9, 3)] });
  expect(placed(sent[1])).toEqual([[3, 0], [6, 0]]);
  expect(sent[1]).toMatchObject({ predicted: [{ x: 9, y: 0 }] });
  // Whatever the hand does then, across the line or back.
  guide.guide(samples([20, 40], [-4, 3]));
  expect(placed(sent[2])).toEqual([[20, 0], [-4, 0]]);
  guide.guide({ type: 'end' });
  expect(sent.at(-1)).toEqual({ type: 'end' });
  expect(guide.guiding()).toBe(false);
});

it('leaves a small mark as drawn, and every stroke while the guide is off or not followed', () => {
  const { guide, sent } = strokes({ on: true, snap: true, points: [{ x: 1000, y: 0 }] });
  guide.guide(begin(0, 0));
  guide.guide(samples([2, 3]));
  guide.guide({ type: 'end' });
  expect(sent.map(({ type }) => type)).toEqual(['begin', 'samples', 'end']);
  expect(placed(sent[1])).toEqual([[2, 3]]);

  for (const perspective of [{ on: false, snap: true }, { on: true, snap: false }]) {
    const free = strokes({ ...perspective, points: [{ x: 1000, y: 0 }] });
    free.guide.guide(begin(0, 0));
    expect(free.guide.guiding()).toBe(false);
    free.guide.guide(samples([20, 40]));
    expect(placed(free.sent[1])).toEqual([[20, 40]]);
  }
});

it('places points in the view and keeps those there are', () => {
  createRoot((dispose) => {
    const send = vi.fn();
    const view = { center: { x: 100, y: 50 }, width: 1000, height: 800 };
    const guide = createPerspective({ features: () => undefined, canUpdate: () => true, send, view: () => view });
    guide.toggle();
    flush();
    expect(guide.perspective()).toEqual({ on: true, snap: true, points: [{ x: 100, y: 50 }] });
    guide.setCount(3);
    flush();
    expect(guide.perspective().points).toEqual([{ x: 100, y: 50 }, { x: 400, y: 50 }, { x: 250, y: 330 }]);
    // Fewer points drop the last ones, and the guide keeps them while it is off.
    guide.setCount(2);
    guide.toggle();
    flush();
    expect(guide.perspective()).toMatchObject({ on: false, points: [{ x: 100, y: 50 }, { x: 400, y: 50 }] });
    dispose();
  });
});

function strokes(perspective: Perspective) {
  const sent: CanvasStrokeCommand[] = [];
  return { guide: createStrokeGuide({ perspective: () => perspective, send: (command) => sent.push(command) }), sent };
}

function begin(x: number, y: number, zoom = 1): CanvasStrokeCommand {
  return { type: 'begin', brush: defaultBrush(), zoom, samples: [sample(x, y)] };
}

function samples(...points: [number, number][]) {
  return { type: 'samples' as const, samples: points.map(([x, y]) => sample(x, y)) };
}

function sample(x: number, y: number): Sample {
  return { x, y, pressure: 0.5, time: 0 };
}

function placed(command: CanvasStrokeCommand | undefined) {
  return command?.type === 'samples' ? command.samples.map(({ x, y }) => [Math.round(x), Math.round(y)].map((value) => value + 0)) : undefined;
}
