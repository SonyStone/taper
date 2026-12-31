import { createPageVisibility } from '@solid-primitives/page-utilities';
import { makeTimer } from '@solid-primitives/timer';
import { createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import { goesWithAnswer, isUrgent, runsOut, type Notice, type NoticeAction, type NoticeFamily } from './notice';

/**
 * All that the editor tells the user, in one place, so that toasts, errors, loading and questions know of one another.
 * It only keeps them: `NotificationLayer` shows `entries`.
 *
 * A notice is either shown once (`show`), or follows a source and stands as long as that gives it (`follow`), which is
 * the way for whatever can stop being true. One that runs out does so only while someone could be reading it: time
 * stands still while the page is hidden, the pen draws or a pointer is on the cards. While the pen draws nothing comes,
 * changes or goes but errors and decisions; the rest catches up as it is lifted.
 *
 * Must be created within a Solid owner, one that outlives the editor if it is to tell that the editor failed.
 */
export function createNotifications() {
  /** Entries as last changed, also within the event that changed them. */
  let entries: readonly Entry[] = [];
  const [published, publish] = createSignal<readonly Entry[]>([], { ownedWrite: true });
  const [past, setPast] = createSignal<readonly PastNotice[]>([], { ownedWrite: true });
  const [drawing, setDrawing] = createSignal(false, { ownedWrite: true });
  const [attended, setAttended] = createSignal(false);
  const visible = createPageVisibility();
  let lastKey = 0;
  /** States that showed and whose end was not told yet, by `id`. */
  const unconcluded = new Set<string>();
  /** Of the entries that wait to show or to go. */
  const clocks = new Map<number, ReturnType<typeof createClock> & { readable: boolean }>();

  const flowing = createMemo(() => visible() && !drawing() && !attended());
  createEffect(flowing, (on) => clocks.forEach((clock) => {
    if (clock.readable) {
      (on ? clock.start : clock.stop)();
    }
  }));
  onCleanup(() => clocks.forEach((clock) => clock.stop()));

  const shown = createMemo<readonly NoticeEntry[]>((before) => {
    const now = published().filter((entry) => !entry.waits);
    return drawing() && before ? urgentOnly(before, now) : now;
  });

  return {
    /** What to show now, oldest first. */
    entries: shown,
    /** Whether the time of the notices that run out is running. */
    flowing,
    /** The pen, or a finger, is on the drawing. */
    drawing,
    setDrawing: (on: boolean) => void setDrawing(on),
    /** Whether someone is at the cards, reading or about to press one. */
    setAttended: (on: boolean) => void setAttended(on),
    /** Tells `notice`, until it runs out, is closed or another takes its place. */
    show: (notice: Notice) => put(notice, undefined),
    follow,
    followFamilies,
    /** Closes the notice of `key`, for the user. */
    dismiss: (key: number) => end(key, true),
    /** Runs an action of the notice of `key`, which goes with it unless it stands for something that goes on. */
    act(key: number, action: NoticeAction) {
      const entry = entries.find((other) => other.key === key);
      action.run();
      if (entry && (action.closes ?? goesWithAnswer(entry.notice))) {
        end(key, true);
      }
    },
    /** What was told since the page opened, the latest first. */
    past,
    forget: () => setPast([])
  };

  /**
   * Keeps the notices that `source` gives, and takes each away once it is no longer given. One that was closed or ran
   * out stays away until `source` stops giving it, or gives it with another `occasion`. Belongs to the calling owner.
   */
  function follow(source: () => Notice | readonly Notice[] | undefined) {
    const follower: Follower = { ended: new Map() };
    let given: ReadonlySet<string> = new Set();
    createEffect(
      () => asList(source()),
      (notices) => {
        const ids = new Set(notices.map(({ id }) => id));
        for (const id of given) {
          if (!ids.has(id)) {
            follower.ended.delete(id);
            withdraw(id, follower);
          }
        }

        given = ids;
        for (const notice of notices) {
          if (!follower.ended.has(notice.id) || follower.ended.get(notice.id) !== notice.occasion) {
            follower.ended.delete(notice.id);
            put(notice, follower);
          }
        }
      }
    );
    onCleanup(() => given.forEach((id) => withdraw(id, follower)));
  }

  /** Follows what `families` have to tell of `context`, and tells what they say about ended commands. */
  function followFamilies<Context>(
    families: readonly NoticeFamily<Context>[],
    context: Context,
    observe: (listener: (command: Parameters<NonNullable<NoticeFamily<Context>['after']>>[0]) => void) => unknown
  ) {
    for (const { now, after } of families) {
      if (now) {
        follow(() => now(context));
      }

      if (after) {
        observe((command) => {
          const notice = after(command, context);
          if (notice) {
            put(notice, undefined);
          }
        });
      }
    }
  }

  function put(notice: Notice, follower: Follower | undefined) {
    if (notice.quiet && !unconcluded.has(notice.concludes ?? '')) {
      return;
    }

    const replaced = entries.filter(({ notice: other }) =>
      other.id === notice.id || other.id === notice.concludes || (other.kind === 'hint' && notice.kind === 'hint'));
    const old = replaced.find((entry) => entry.notice.id === notice.id);
    if (
      old && follower && old.follower === follower &&
      old.notice.kind === notice.kind && old.notice.occasion === notice.occasion
    ) {
      const next: Entry = { ...old, notice, waits: notice.after ? old.waits : undefined };
      if (old.waits && !next.waits) {
        stopClock(old);
      }

      set(entries.map((entry) => (entry === old ? next : entry)));
      if (old.waits) {
        if (!next.waits) {
          came(next);
        }
      } else if (old.notice.text !== notice.text || old.notice.title !== notice.title) {
        setPast((list) => list.map((item) => (item.key === old.key ? { ...item, ...wordsOf(notice) } : item)));
      }

      return;
    }

    const entry: Entry = {
      key: ++lastKey, notice, follower,
      ...(runsOut(notice) ? { lasts: readingMs(notice) } : {}),
      ...(notice.after ? { waits: true } : {})
    };
    replaced.forEach(stopClock);
    set([...entries.filter((other) => !replaced.includes(other)), entry]);
    unconcluded.delete(notice.concludes ?? notice.id);
    if (notice.after) {
      runClock(entry.key, notice.after, false, () => {
        set(entries.map((other) => (other.key === entry.key ? { ...other, waits: undefined } : other)));
        came(entries.find(({ key }) => key === entry.key)!);
      });
    } else {
      came(entry);
    }

    for (const other of replaced) {
      if (other !== old) {
        markEnded(other);
        other.notice.onDismiss?.();
      }
    }
  }

  /** `entry` shows from now on. */
  function came(entry: Entry) {
    const { notice, lasts, key } = entry;
    if (notice.kind === 'state') {
      unconcluded.add(notice.id);
    }

    if (lasts !== undefined) {
      runClock(key, lasts, true, () => end(key, true));
    }

    setPast((list) => [
      { key, id: notice.id, kind: notice.kind, tone: notice.tone, at: Date.now(), ...wordsOf(notice) },
      // One line for a thing: how a state ended in place of the state, and the same words not twice.
      ...list.filter((item) => item.id !== notice.concludes && (item.id !== notice.id || item.text !== notice.text))
    ].slice(0, pastLimit));
  }

  function end(key: number, dismissed: boolean) {
    const entry = entries.find((other) => other.key === key);
    if (!entry) {
      return;
    }

    stopClock(entry);
    set(entries.filter((other) => other !== entry));
    if (dismissed) {
      markEnded(entry);
      entry.notice.onDismiss?.();
    }
  }

  /** What `follower` gave for `id` no longer holds; a notice of another origin that took its place stays. */
  function withdraw(id: string, follower: Follower) {
    const entry = entries.find((other) => other.follower === follower && other.notice.id === id);
    if (entry) {
      end(entry.key, false);
    }
  }

  function markEnded({ follower, notice }: Entry) {
    follower?.ended.set(notice.id, notice.occasion);
  }

  function set(next: readonly Entry[]) {
    entries = next;
    publish(next);
  }

  /** Runs `done` after `ms`, for `readable` ones of the time that runs only while `flowing`. */
  function runClock(key: number, ms: number, readable: boolean, done: () => void) {
    const clock = createClock(ms, () => {
      clocks.delete(key);
      done();
    });
    clocks.set(key, { ...clock, readable });
    if (!readable || untrack(flowing)) {
      clock.start();
    }
  }

  function stopClock({ key }: Entry) {
    clocks.get(key)?.stop();
    clocks.delete(key);
  }
}

/** See {@link createNotifications}. */
export type Notifications = ReturnType<typeof createNotifications>;

/** A notice that shows. */
export type NoticeEntry = {
  /** Another one for each time something is told, also about the same thing. */
  readonly key: number;
  readonly notice: Notice;
  /** How long it stays, in milliseconds of time in which it could be read. */
  readonly lasts?: number;
};

/** A line of the list of what was told. */
export type PastNotice = Pick<Notice, 'id' | 'kind' | 'tone' | 'title' | 'text' | 'icon'> & {
  readonly key: number;
  /** When, as `Date.now()`. */
  readonly at: number;
};

type Entry = NoticeEntry & {
  readonly follower?: Follower;
  /** It has not held long enough to show; see `Notice.after`. */
  readonly waits?: true;
};

/** A source that is followed, with the occasions of its notices that were closed or ran out. */
type Follower = { ended: Map<string, unknown> };

/** Counts `ms` down while it runs, then calls `done`. */
function createClock(ms: number, done: () => void) {
  let left = ms;
  let running: { since: number; cancel: () => void } | undefined;
  return {
    start() {
      running ??= { since: performance.now(), cancel: makeTimer(done, left, setTimeout) };
    },
    stop() {
      if (running) {
        running.cancel();
        left = Math.max(0, left - (performance.now() - running.since));
        running = undefined;
      }
    }
  };
}

function wordsOf({ title, text, icon }: Notice) {
  return { title, text, icon };
}

/** `before`, with the errors and decisions of `now`. */
function urgentOnly(before: readonly NoticeEntry[], now: readonly NoticeEntry[]) {
  const urgent = now.filter(({ notice }) => isUrgent(notice));
  const replaced = before.map((entry) =>
    urgent.find(({ notice }) => notice.id === entry.notice.id || notice.concludes === entry.notice.id) ?? entry);
  return [...replaced, ...urgent.filter((entry) => !replaced.includes(entry))];
}

function asList(given: Notice | readonly Notice[] | undefined): readonly Notice[] {
  return given === undefined ? [] : 'id' in given ? [given] : given;
}

/** Time to notice a card and read it at about 200 words a minute, with room to reach a button. */
function readingMs({ title = '', text }: Notice) {
  return Math.max(leastMs, 1500 + 55 * (title.length + text.length));
}

const leastMs = 5000;

/** Lines the list of what was told keeps. */
const pastLimit = 100;
