import { expect, it } from 'vitest';
import { createSmoothnessWatch, wasSlow, type Movement } from './createSmoothnessWatch';

/** Moves every 8 ms over `ms` with a frame at each of `frames`, and what came of it. */
function watched(ms: number, frames: readonly number[], activity: Movement['activity'] = 'view', behind = 10) {
  const ended: Movement[] = [];
  const watch = createSmoothnessWatch((movement) => ended.push(movement));
  const events = [
    ...Array.from({ length: Math.floor(ms / 8) + 1 }, (_, index) => ({ at: index * 8, act: () => watch.moved(activity, index * 8) })),
    ...frames.map((arrived) => ({ at: arrived, act: () => watch.frame({ arrived, renderMs: 4, queueWaitMs: 6, processedInputTime: arrived - behind }) }))
  ].sort((a, b) => a.at - b.at);
  events.forEach(({ act }) => act());
  watch.settle(ms + 200);
  expect(ended).toEqual([]);
  watch.settle(ms + 300);
  return ended;
}
const every = (step: number, ms: number, without: (at: number) => boolean = () => false) =>
  Array.from({ length: Math.floor(ms / step) }, (_, index) => (index + 1) * step + 1).filter((at) => !without(at));

it('has nothing to say of a picture that follows the hand', () => {
  const [movement, ...others] = watched(800, every(16, 800));
  expect(others).toEqual([]);
  expect(movement).toMatchObject({ activity: 'view', ms: 800, frames: 50, startMs: 17, waits: [49, 0, 0, 0, 0, 0, 0] });
  expect(wasSlow(movement!)).toBe(false);
});

it('finds the longest time the picture stood still under a moving hand, and what the engine did then', () => {
  const [movement] = watched(800, every(16, 800, (at) => at > 300 && at < 450));
  expect(movement!.worst).toEqual({ afterMs: 465, waitMs: 169, renderMs: 4, queueWaitMs: 6 });
  expect(movement!.waits).toEqual([38, 0, 0, 0, 1, 0, 0]);
  expect(wasSlow(movement!)).toBe(true);
});

it('counts a slow start, a line that lags and a picture that stays as slow, each for itself', () => {
  const [late] = watched(600, every(16, 600, (at) => at < 200));
  expect([late!.startMs, wasSlow(late!)]).toEqual([209, true]);
  const [lagging] = watched(400, every(16, 400), 'stroke', 95);
  expect([lagging!.behindMs, wasSlow(lagging!)]).toEqual([95, true]);
  const [stuck] = watched(2000, every(16, 400));
  expect([stuck!.stuck, wasSlow(stuck!)]).toEqual([true, true]);
});

it('takes a rest for the end of a movement, and does not count the frames after it', () => {
  const ended: Movement[] = [];
  const watch = createSmoothnessWatch((movement) => ended.push(movement));
  const frame = (arrived: number) => watch.frame({ arrived, renderMs: 1, queueWaitMs: 1 });
  watch.moved('view', 0);
  watch.moved('view', 10);
  frame(20);
  // The exact picture of the view at rest.
  frame(400);
  watch.moved('view', 2000);
  watch.moved('view', 2010);
  frame(2015);
  watch.moved('stroke', 2020);
  watch.moved('stroke', 2025);
  watch.stop();
  // A view that is put somewhere at once is no movement, however long it takes to show.
  watch.moved('view', 5000);
  frame(5200);
  watch.stop();
  expect(ended.map(({ activity, frames, ms }) => [activity, frames, ms])).toEqual([['view', 1, 10], ['view', 1, 10], ['stroke', 0, 5]]);
  expect(ended.some(wasSlow)).toBe(false);
});

it('does not take a hand that holds still for a picture that stands still', () => {
  const ended: Movement[] = [];
  const watch = createSmoothnessWatch((movement) => ended.push(movement));
  watch.moved('stroke', 0);
  watch.frame({ arrived: 10, renderMs: 1, queueWaitMs: 1 });
  watch.moved('stroke', 220);
  watch.frame({ arrived: 230, renderMs: 1, queueWaitMs: 1 });
  watch.stop();
  expect(wasSlow(ended[0]!)).toBe(false);
});
