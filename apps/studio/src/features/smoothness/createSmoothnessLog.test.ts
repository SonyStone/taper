// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSmoothnessLog, createSmoothnessSwitch } from './createSmoothnessLog';
import { createSmoothnessStorage } from './smoothnessStorage';

let dispose: (() => void) | undefined;
beforeEach(() => localStorage.clear());
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.useRealTimers();
});

let names = 0;
function start(name = `log-${++names}`, on = true) {
  const [view, setView] = createSignal(0);
  const [ready, setReady] = createSignal(false);
  const [hand, setHand] = createSignal<'stroke' | 'drag'>();
  const storage = createSmoothnessStorage(name);
  const saved: Blob[] = [];
  const switched = createSmoothnessSwitch();
  if (on !== switched.on()) {
    switched.toggle();
    flush();
  }

  const log = createRoot((end) => {
    dispose = end;
    return createSmoothnessLog({
      switched, build: 'abc', observe: () => ({ layers: 3 }), view, hand, ready, saving: () => false, save: (blob) => saved.push(blob), storage
    });
  });
  flush();
  return { log, name, storage, saved, setView, setReady, setHand };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 30));
const slowFrame = { renderMs: 90, queueWaitMs: 40 };

it('keeps a pan that jerked with the weight of the drawing, and only counts one that did not', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const { log, storage, setView } = start();
  let view = 0;
  const pan = (wait: number) => {
    for (let step = 0; step < 6; step++) {
      setView(++view);
      flush();
      vi.advanceTimersByTime(wait);
      log.frame(slowFrame);
    }

    vi.advanceTimersByTime(4000);
  };
  pan(10);
  pan(140);
  vi.useRealTimers();
  await settled();
  const { sessions, moments } = await storage.read();
  expect(moments).toEqual([expect.objectContaining({ kind: 'movement', drawing: { layers: 3 }, session: sessions[0]!.started })]);
  expect(moments[0]).toMatchObject({ movement: { activity: 'view', frames: 6, worst: { waitMs: 140, ...slowFrame } } });
  expect(sessions).toMatchObject([{ build: 'abc', activities: { view: { movements: 2, slow: 1, frames: 12 } } }]);
});

it('keeps long commands by name, and what the user says lagged with the latest movements', async () => {
  const { log, storage, setView } = start();
  log.command('layer.add', 20);
  log.command('file.import', 2300);
  [1, 2].forEach((view) => {
    setView(view);
    flush();
  });
  log.frame({ renderMs: 1, queueWaitMs: 1 });
  await log.mark();
  await settled();
  expect((await storage.read()).moments).toMatchObject([
    { kind: 'command', by: 'file.import', ms: 2300 }, { kind: 'mark', recent: [{ activity: 'view', frames: 1 }] }
  ]);
});

it('does nothing while it is off, and forgets all when it is cleared', async () => {
  const off = start(undefined, false);
  off.log.command('file.import', 2300);
  await off.log.mark();
  expect(await off.storage.read()).toEqual({ sessions: [], moments: [] });
  dispose!();
  const { log, storage, saved } = start();
  log.command('file.import', 2300);
  await log.export();
  expect(JSON.parse(await saved[0]!.text())).toMatchObject({ version: 1, moments: [{ by: 'file.import' }] });
  await log.clear();
  expect(await storage.read()).toEqual({ sessions: [], moments: [] });
});

it('tells that the session before was gone while it was on the screen', async () => {
  const { name } = start();
  await settled();
  // It went without leaving: nothing of it ran any more.
  const shown = { ...localStorage };
  dispose!();
  Object.entries(shown).forEach(([key, value]) => localStorage.setItem(key, value));
  const { storage } = start(name);
  await settled();
  expect((await storage.read()).sessions.map(({ after }) => after)).toEqual([undefined, 'vanished']);
  dispose!();
  start(name);
  await settled();
  expect((await storage.read()).sessions.at(-1)!.after).toBeUndefined();
});
