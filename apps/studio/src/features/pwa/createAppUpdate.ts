import { createEventListener } from '@solid-primitives/event-listener';
import { createPageVisibility } from '@solid-primitives/page-utilities';
import { createEffect, onCleanup, untrack } from 'solid-js';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import { paintBuild } from './buildInfo';

/**
 * Brings the page to a downloaded new version by itself, at a moment that disturbs nobody: nothing would be lost
 * (`holding`), and the page is hidden or was not touched since it opened or was last shown.
 *
 * One service worker serves every tab, and the new one removes the files of the version before, so all tabs change
 * together. A tab that must not reload now holds a shared lock (`updateLock`); the tab that gets the lock for itself
 * activates the new worker. Every tab then hands its drawing over and reloads. Must be created within a Solid owner.
 */
export function createAppUpdate(options: {
  /** Whether reloading now would lose something. */
  holding: () => boolean;
  /** Keeps what the page after the reload continues with. The page reloads also when it rejects. */
  handOver: () => Promise<unknown>;
  /** Reloads the page; replaced in tests. */
  reload?: () => void;
}) {
  const { reload = () => location.reload() } = options;
  const visible = createPageVisibility();
  const store = createTransactionalStore<{
    touched: boolean;
    /** The downloaded version, in a box: a store would wrap the browser's object. */
    waiting: { worker: ServiceWorker } | undefined;
    /** The next load of the page brings a new version; see `bring`. */
    loadable: boolean;
    updated: boolean;
  }>({ touched: false, waiting: undefined, loadable: false, updated: takeUpdateMark() }, { shallow: true });
  let restarting = false;
  let disposed = false;
  /** Settles once this tab's hold on the lock has ended. */
  let released: Promise<unknown> = Promise.resolve();
  onCleanup(() => {
    disposed = true;
  });

  createEventListener(window, ['pointerdown', 'keydown', 'wheel'], () => {
    if (!store.peek((s) => s.touched)) {
      store.transact((s) => {
        s.touched = true;
        s.updated = false;
      });
    }
  }, { capture: true, passive: true });
  createEventListener(document, 'visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      store.transact((s) => { s.touched = false; });
    }
  });
  if ('serviceWorker' in navigator) {
    // A page without a worker of its own version cannot load the rest of its files.
    createEventListener(navigator.serviceWorker, 'controllerchange', restart);
  }

  const mayReload = () => !options.holding() && (!visible() || !store.read((s) => s.touched));
  createEffect(mayReload, (free) => {
    if (free || !('locks' in navigator)) {
      return;
    }

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    released = navigator.locks.request(updateLock, { mode: 'shared' }, () => held);
    return release;
  });
  createEffect(
    () => (mayReload() ? store.read((s) => s.waiting)?.worker : undefined),
    (worker) => {
      if (worker) {
        void activate(worker);
      }
    }
  );
  createEffect(
    () => mayReload() && store.read((s) => s.loadable),
    (go) => {
      if (go) {
        void restart();
      }
    }
  );

  return {
    /** Follows the page's registration for new versions, now that it is known. */
    follow,
    /**
     * Brings a version that needs only a reload, as in the Android app: it has this one page, and serves the version it
     * downloaded from the next load on.
     */
    bring() {
      store.transact((s) => { s.loadable = true; });
    },
    /** Whether this page is the one after an update, until it is touched. */
    updated: () => store.read((s) => s.updated),
    restart
  };

  function follow(registration: ServiceWorkerRegistration) {
    const check = () => {
      // The first version ever installed also waits for an instant; it replaces nothing.
      const worker = registration.active ? registration.waiting : null;
      if (worker) {
        // Also without `controllerchange`: a page loaded past the worker has no controller.
        worker.addEventListener('statechange', () => {
          if (worker.state === 'activated') {
            restart();
          }
        });
      }

      store.transact((s) => { s.waiting = worker ? { worker } : undefined; });
    };
    const watch = () => registration.installing?.addEventListener('statechange', check);
    registration.addEventListener('updatefound', watch);
    watch();
    check();
  }

  /** Lets `worker` take over, unless a tab holds the lock; that one tries again when it lets go. */
  async function activate(worker: ServiceWorker) {
    await released;
    await navigator.locks.request(updateLock, { ifAvailable: true }, async (lock) => {
      if (!lock || disposed || worker.state !== 'installed' || !untrack(mayReload)) {
        return;
      }

      // Until the worker has taken over or was replaced itself, no tab starts anything that a reload would lose.
      const settled = new Promise<void>((resolve) => {
        worker.addEventListener('statechange', () => {
          if (worker.state === 'activated' || worker.state === 'redundant') {
            resolve();
          }
        });
      });
      worker.postMessage({ type: 'SKIP_WAITING' });
      await settled;
    });
  }

  /** Hands the drawing over and reloads, once. */
  async function restart() {
    if (restarting) {
      return;
    }

    restarting = true;
    try {
      await options.handOver();
    } catch (cause) {
      // The drawing is saved already; only its undo history is lost.
      console.error('Taper could not hand the drawing to its new version', cause);
    }

    leaveUpdateMark();
    reload();
  }
}

/** Held shared by every tab that must not reload now, and alone by the one that brings the new version. */
const updateLock = 'taper:update';

/** Names the build that a reload for an update left, for the page after it. */
const updateMark = 'taper:updated-from';

function leaveUpdateMark() {
  try {
    sessionStorage.setItem(updateMark, paintBuild?.builtAt ?? '');
  } catch {
    // Without storage the page after the reload does not mention the update.
  }
}

/** Whether this page is one that reloaded by itself for an update, also after the mark of that was taken. */
export function arrivedByUpdate() {
  try {
    return marked || sessionStorage.getItem(updateMark) !== null;
  } catch {
    return false;
  }
}

/** `takeUpdateMark` found the mark in this page. */
let marked = false;

/** Whether the page before this one was another build that reloaded for an update. */
function takeUpdateMark() {
  try {
    const from = sessionStorage.getItem(updateMark);
    sessionStorage.removeItem(updateMark);
    marked = from !== null;
    return from !== null && from !== paintBuild?.builtAt;
  } catch {
    return false;
  }
}
