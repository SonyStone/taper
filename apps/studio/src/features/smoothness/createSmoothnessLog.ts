import { createEventListener } from '@solid-primitives/event-listener';
import { createEffect, createSignal, onCleanup, untrack, type Accessor } from 'solid-js';
import { settingsKeys, settingsStore, textSetting } from '../../shared/settings/settingsStore';
import { createSmoothnessWatch, waitSteps, wasSlow, type Activity, type Movement, type SeenFrame } from './createSmoothnessWatch';
import { createSmoothnessStorage } from './smoothnessStorage';

/**
 * Notes, while it is `switched` on, when the drawing did not keep up: movements whose picture lagged or stood still, commands,
 * openings and saves that took long, and long work of the page. Everything stays on this device. Of the drawing it keeps
 * numbers only, those of `observe`, and never what is on it, its name or its words.
 *
 * Between movements it writes to storage; within them it only counts. Must be created within a Solid owner.
 */
export function createSmoothnessLog(options: {
  switched: ReturnType<typeof createSmoothnessSwitch>;
  /** The build this is, by its commit. */
  build: string | undefined;
  /** How heavy the drawing is and what it is worked with, read as something slow is noted. */
  observe: () => Record<string, unknown>;
  /** The view, which changes with every step of a pan, a zoom or a turn. */
  view: Accessor<unknown>;
  /** What a hand that moves over the drawing does, if it does anything that shows there. */
  hand: () => 'stroke' | 'drag' | undefined;
  /** Whether the drawing can be worked on, and whether it is being written. */
  ready: Accessor<boolean>;
  saving: Accessor<boolean>;
  save: (file: Blob, name: string) => unknown;
  storage?: ReturnType<typeof createSmoothnessStorage>;
}) {
  const storage = options.storage ?? createSmoothnessStorage();
  const session: SmoothnessSession = {
    started: Date.now(), build: options.build, device: deviceNow(), activities: {}, ...(settingsStore.read(openSession) && { after: 'vanished' })
  };
  const { on } = options.switched;
  const enabled = () => untrack(on);
  /** The latest movements, slow or not, for `mark`. */
  const recent: Movement[] = [];
  let unwritten: SlowMoment[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watch = createSmoothnessWatch((movement) => {
    count(movement);
    recent.push(movement);
    if (recent.length > 8) {
      recent.shift();
    }

    if (wasSlow(movement)) {
      note({ kind: 'movement', movement });
    }
  });

  createEffect(options.view, (_view, before) => {
    if (before !== undefined && enabled()) {
      moved('view', performance.now());
    }
  });
  createEventListener(window, 'pointermove', (event) => {
    const activity = enabled() && event.buttons ? untrack(options.hand) : undefined;
    if (activity) {
      moved(activity, event.timeStamp);
    }
  }, { capture: true, passive: true });

  const opened = performance.now();
  let opening = true;
  createEffect(options.ready, (ready) => {
    if (ready && opening) {
      opening = false;
      took('opening', performance.now() - opened);
    }
  });
  let savingSince: number | undefined;
  createEffect(options.saving, (saving) => {
    if (saving) {
      savingSince ??= performance.now();
    } else if (savingSince !== undefined) {
      took('saving', performance.now() - savingSince);
      savingSince = undefined;
    }
  });
  createEffect(on, (enabled) => {
    if (!enabled) {
      return;
    }

    const seen = observePage((ms, by) => took('page', ms, by));
    const shown = () => settingsStore.write(openSession, document.visibilityState === 'visible' ? 'yes' : '');
    const left = () => {
      watch.stop();
      void flush();
      settingsStore.write(openSession, '');
    };
    const changed = () => (document.visibilityState === 'visible' ? shown() : left());
    shown();
    document.addEventListener('visibilitychange', changed);
    window.addEventListener('pagehide', left);
    void flush();
    return () => {
      seen?.disconnect();
      document.removeEventListener('visibilitychange', changed);
      window.removeEventListener('pagehide', left);
      settingsStore.write(openSession, '');
    };
  });
  onCleanup(() => clearTimeout(timer));

  return {
    enabled: on,
    /** Turns it on or off, which this device remembers. What it has stays until it is cleared. */
    toggle: options.switched.toggle,
    /** Takes a frame the engine showed. */
    frame(frame: Omit<SeenFrame, 'arrived'>) {
      if (enabled()) {
        watch.frame({ ...frame, arrived: performance.now() });
      }
    },
    /** Takes how long a command took. */
    command(id: string, ms: number) {
      took('command', ms, id);
    },
    /** Notes that the user felt something, with the latest movements, whatever they look like in numbers. */
    async mark() {
      watch.stop();
      note({ kind: 'mark', recent: [...recent] });
      await flush();
    },
    /** Hands all that is kept to the user as a file. */
    async export() {
      await flush();
      const text = JSON.stringify({ version: 1, waitSteps, ...await storage.read() }, undefined, 1);
      await options.save(new Blob([text], { type: 'application/json' }), 'Taper smoothness.json');
    },
    async clear() {
      unwritten = [];
      session.activities = {};
      await storage.clear();
    }
  };

  function moved(activity: Activity, at: number) {
    watch.moved(activity, at);
    schedule();
  }

  function took(kind: keyof typeof longerThan, ms: number, by?: string) {
    if (enabled() && ms > longerThan[kind]) {
      note({ kind, ms, ...(by !== undefined && { by }) });
    }
  }

  function note(what: SlowEvent) {
    unwritten.push({ ...what, at: Date.now(), session: session.started, drawing: untrack(options.observe) });
    schedule();
  }

  function count({ activity, ms, frames, waits, ...movement }: Movement) {
    const total = (session.activities[activity] ??= { movements: 0, slow: 0, ms: 0, frames: 0, waits: waits.map(() => 0) });
    total.movements++;
    total.slow += Number(wasSlow({ activity, ms, frames, waits, ...movement }));
    total.ms += ms;
    total.frames += frames;
    waits.forEach((each, step) => { total.waits[step]! += each; });
  }

  /** Looks after the movement and writes once nothing goes on any more. */
  function schedule() {
    timer ??= setTimeout(() => {
      timer = undefined;
      watch.settle(performance.now());
      if (untrack(options.hand)) {
        schedule();
      } else {
        void flush();
      }
    }, 2000);
  }

  async function flush() {
    if (!enabled()) {
      return;
    }

    const moments = unwritten;
    unwritten = [];
    try {
      await storage.write(structuredClone(session), moments);
    } catch (cause) {
      // The log is not worth interrupting anybody for.
      console.warn('What was slow could not be kept.', cause);
    }
  }
}

/** Whether this device keeps the log, as it does until that is turned off. The engine has to know before the log is there. */
export function createSmoothnessSwitch() {
  const [on, setOn] = createSignal(settingsStore.read(keepsLog) !== 'no');
  return {
    on,
    toggle() {
      const next = !untrack(on);
      setOn(next);
      settingsStore.write(keepsLog, next ? 'yes' : 'no');
    }
  };
}

export type SmoothnessLog = ReturnType<typeof createSmoothnessLog>;

/** One stretch of work with Taper, from a start of it to its end. */
export type SmoothnessSession = {
  /** Milliseconds since the epoch; the name of the session, too. */
  started: number;
  build: string | undefined;
  device: Record<string, unknown>;
  /** The session before it was over while it was on the screen: Taper crashed, or the device took its memory. */
  after?: 'vanished';
  /** All movements by what they were, for how rare the slow ones are; `waits` as in {@link Movement}. */
  activities: Partial<Record<Activity, { movements: number; slow: number; ms: number; frames: number; waits: number[] }>>;
};

type SlowEvent =
  | { kind: 'movement'; movement: Movement }
  /** Something that took `ms`: a command by its id, or work of the page by where its script is. */
  | { kind: keyof typeof longerThan; ms: number; by?: string }
  | { kind: 'mark'; recent: Movement[] };

export type SlowMoment = SlowEvent & { at: number; session: number; drawing: Record<string, unknown> };

/** Milliseconds from which on something is long. */
const longerThan = { command: 400, opening: 3000, saving: 3000, page: 100 };

/** Tells of work that kept the page from answering, by the script that did most of it where the browser says so. */
function observePage(report: (ms: number, by?: string) => void): PerformanceObserver | undefined {
  const type = ['long-animation-frame', 'longtask'].find((type) => typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes(type));
  if (!type) {
    return undefined;
  }

  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as (PerformanceEntry & { blockingDuration?: number; scripts?: { duration: number; invoker: string; sourceURL: string; sourceFunctionName: string }[] })[]) {
      const longest = entry.scripts?.toSorted((a, b) => b.duration - a.duration)[0];
      report(entry.blockingDuration ?? entry.duration, longest && `${longest.sourceFunctionName || longest.invoker} ${longest.sourceURL.split('/').at(-1) ?? ''}`.trim());
    }
  });
  observer.observe({ type });
  return observer;
}

function deviceNow() {
  const { hardwareConcurrency, userAgent } = navigator;
  return {
    userAgent, cores: hardwareConcurrency, memory: (navigator as { deviceMemory?: number }).deviceMemory,
    screen: [Math.round(screen.width * devicePixelRatio), Math.round(screen.height * devicePixelRatio)], pixelRatio: devicePixelRatio
  };
}

const keepsLog = textSetting(settingsKeys.prefs.smoothnessLog, 'yes', (raw) => (raw === 'no' ? 'no' : 'yes'), (value) => value);
/** Says that Taper is on the screen, at once and also if nothing comes after it. Of two tabs it knows only one. */
const openSession = textSetting(settingsKeys.prefs.smoothnessShown, '', (raw) => (raw === 'yes' ? 'yes' : ''), (value) => value);
