import { createRoot } from 'solid-js';
import { expect, it } from 'vitest';
import { createDivider, type DivideRequest } from './createDivider';

it('answers each call with its own areas, and fails those under way with the thread, which the next call starts anew', async () => {
  const workers: (EventTarget & { asked: DivideRequest[]; terminated: boolean })[] = [];
  const { divide, dispose } = createRoot((dispose) => ({
    dispose,
    divide: createDivider(() => {
      const worker = Object.assign(new EventTarget(), {
        asked: [] as DivideRequest[], terminated: false,
        postMessage(request: DivideRequest) { this.asked.push(request); },
        terminate() { this.terminated = true; }
      });
      workers.push(worker);
      return worker as unknown as Worker;
    })
  }));
  expect(workers).toHaveLength(0);
  const answer = (data: unknown) => workers.at(-1)!.dispatchEvent(new MessageEvent('message', { data }));
  const [one, other] = [divide([], 0), divide([], 5)];
  expect(workers.map(({ asked }) => asked.map(({ gap }) => gap))).toEqual([[0, 5]]);
  answer({ id: 2, map: 'second' });
  answer({ id: 1, error: 'No areas.' });
  await expect(other).resolves.toBe('second');
  await expect(one).rejects.toThrow('No areas.');

  const lost = divide([], 1);
  workers[0]!.dispatchEvent(new Event('error'));
  await expect(lost).rejects.toThrow('failed');
  const closed = divide([], 2);
  expect(workers.map(({ terminated }) => terminated)).toEqual([true, false]);
  dispose();
  await expect(closed).rejects.toThrow('closed');
  expect(workers[1]!.terminated).toBe(true);
});
