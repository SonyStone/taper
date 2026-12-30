// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAppUpdate } from './createAppUpdate';

const disposals: (() => void)[] = [];
let visibility: DocumentVisibilityState;
let container: EventTarget;

beforeEach(() => {
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  container = new EventTarget();
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { serviceWorker: container, locks: createLocks() }));
});
afterEach(() => {
  disposals.splice(0).forEach((dispose) => dispose());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

it('brings a downloaded version to a page not touched yet, after the drawing was handed over', async () => {
  const worker = createWorker();
  const { handOver, reload } = openTab(worker);
  await settle();
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'SKIP_WAITING' });
  expect(handOver).not.toHaveBeenCalled();

  let handedOver!: () => void;
  handOver.mockReturnValue(new Promise<void>((resolve) => (handedOver = resolve)));
  worker.become('activated');
  container.dispatchEvent(new Event('controllerchange'));
  await settle();
  expect(handOver).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
  handedOver();
  await settle();
  expect(reload).toHaveBeenCalledOnce();
});

it('waits until a page in use is hidden', async () => {
  const worker = createWorker();
  const tab = openTab();
  window.dispatchEvent(new Event('pointerdown'));
  tab.download(worker);
  await settle();
  expect(worker.postMessage).not.toHaveBeenCalled();
  hide();
  await settle();
  expect(worker.postMessage).toHaveBeenCalledOnce();
});

it('waits while a reload would lose something, also on a hidden page', async () => {
  const worker = createWorker();
  const { setHolding } = openTab(worker, true);
  hide();
  await settle();
  expect(worker.postMessage).not.toHaveBeenCalled();
  setHolding(false);
  await settle();
  expect(worker.postMessage).toHaveBeenCalledOnce();
});

it('waits for every tab, and the last one to be free brings the version to all', async () => {
  const worker = createWorker();
  const busy = openTab(worker, true);
  const free = openTab(worker);
  await settle();
  expect(worker.postMessage).not.toHaveBeenCalled();

  busy.setHolding(false);
  await settle();
  expect(worker.postMessage).toHaveBeenCalledOnce();
  worker.become('activated');
  container.dispatchEvent(new Event('controllerchange'));
  await settle();
  expect(busy.reload).toHaveBeenCalledOnce();
  expect(free.reload).toHaveBeenCalledOnce();
});

it('reloads although the drawing could not be handed over: it is saved already', async () => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  const worker = createWorker();
  const { handOver, reload } = openTab(worker);
  handOver.mockRejectedValue(new Error('Storage is full'));
  await settle();
  worker.become('activated');
  await settle();
  expect(reload).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledOnce();
});

it('reloads for a version that needs only that, once the page in use is hidden', async () => {
  const { update, handOver, reload } = openTab();
  window.dispatchEvent(new Event('pointerdown'));
  update.bring();
  await settle();
  expect(handOver).not.toHaveBeenCalled();
  hide();
  await settle();
  expect(handOver).toHaveBeenCalledOnce();
  expect(reload).toHaveBeenCalledOnce();
});

it('does not take the first version ever installed for an update', async () => {
  const worker = createWorker();
  const tab = openTab();
  tab.update.follow(Object.assign(new EventTarget(), { active: null, waiting: worker, installing: null }) as never);
  await settle();
  expect(worker.postMessage).not.toHaveBeenCalled();
});

it('tells of an update that left another build, until the page is touched', async () => {
  sessionStorage.setItem('taper:updated-from', '2020-01-01T00:00:00.000Z');
  const { update } = openTab();
  expect(update.updated()).toBe(true);
  window.dispatchEvent(new Event('pointerdown'));
  flush();
  expect(update.updated()).toBe(false);
  hide();
  flush();
  expect(update.updated()).toBe(false);
  // A page opened later is not the one after the update.
  expect(openTab().update.updated()).toBe(false);
});

/** A tab of its own; those of one test share the locks and the worker container. */
function openTab(worker?: ReturnType<typeof createWorker>, held = false) {
  const handOver = vi.fn(async (): Promise<unknown> => undefined);
  const reload = vi.fn();
  const registration = Object.assign(new EventTarget(), {
    active: {}, waiting: worker, installing: undefined as ReturnType<typeof createWorker> | undefined
  });
  const tab = createRoot((dispose) => {
    disposals.push(dispose);
    const [holding, setHolding] = createSignal(held);
    return { setHolding, update: createAppUpdate({ holding, handOver, reload }) };
  });
  flush();
  tab.update.follow(registration as never);
  flush();
  return {
    ...tab,
    handOver,
    reload,
    /** Downloads `next` as the browser does, from installing to waiting. */
    download(next: ReturnType<typeof createWorker>) {
      next.state = 'installing';
      registration.installing = next;
      registration.dispatchEvent(new Event('updatefound'));
      Object.assign(registration, { installing: undefined, waiting: next });
      next.become('installed');
    }
  };
}

function createWorker() {
  const worker = Object.assign(new EventTarget(), {
    state: 'installed',
    postMessage: vi.fn(),
    become(state: string) {
      worker.state = state;
      worker.dispatchEvent(new Event('statechange'));
    }
  });
  return worker;
}

/** One lock name with the browser's shared and exclusive holders; `ifAvailable` never waits. */
function createLocks() {
  let holders: { shared: boolean }[] = [];
  return {
    async request(_name: string, options: { mode?: string; ifAvailable?: boolean }, run: (lock: object | null) => unknown) {
      const shared = options.mode === 'shared';
      const open = () => (shared ? holders.every((other) => other.shared) : holders.length === 0);
      while (!open()) {
        if (options.ifAvailable) {
          return run(null);
        }

        await new Promise((resolve) => setTimeout(resolve));
      }

      const holder = { shared };
      holders.push(holder);
      try {
        return await run({});
      } finally {
        holders = holders.filter((other) => other !== holder);
      }
    }
  };
}

function hide() {
  visibility = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
}

async function settle() {
  for (let turn = 0; turn < 5; turn++) {
    flush();
    await new Promise((resolve) => setTimeout(resolve));
  }
}
