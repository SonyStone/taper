// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createNotifications, type Notifications } from './createNotifications';
import type { Notice } from './notice';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  dispose?.();
  dispose = undefined;
});

let dispose: (() => void) | undefined;

it('lets what needs no answer go by itself, and keeps an error until it is closed', () => {
  const { notifications, texts, wait } = make();
  const onDismiss = vi.fn();
  notifications.show({ id: 'copied', kind: 'brief', text: 'Picture copied.', onDismiss });
  notifications.show({ id: 'export', kind: 'error', text: 'Nothing to export.' });
  expect(texts()).toEqual(['Picture copied.', 'Nothing to export.']);
  wait(4900);
  expect(texts()).toHaveLength(2);
  wait(200);
  expect(texts()).toEqual(['Nothing to export.']);
  expect(onDismiss).toHaveBeenCalledOnce();
  wait(600_000);
  notifications.dismiss(notifications.entries()[0]!.key);
  expect(texts()).toEqual([]);
});

it('gives a long text more time than a short one', () => {
  const { notifications } = make();
  notifications.show({ id: 'short', kind: 'brief', text: 'Taper updated' });
  notifications.show({ id: 'long', kind: 'brief', text: 'word '.repeat(40) });
  flush();
  const [short, long] = notifications.entries();
  expect(long!.lasts).toBeGreaterThan(short!.lasts! * 2);
});

it('stops the time while someone is at the cards, and goes on with what was left', () => {
  const { notifications, texts, wait } = make();
  notifications.show({ id: 'deleted', kind: 'brief', text: 'Dry ink deleted' });
  wait(4000);
  notifications.setAttended(true);
  wait(60_000);
  expect(texts()).toEqual(['Dry ink deleted']);
  notifications.setAttended(false);
  wait(900);
  expect(texts()).toEqual(['Dry ink deleted']);
  wait(200);
  expect(texts()).toEqual([]);
});

it('has one hint: a repeat starts it over, and another takes its place and lets it know', () => {
  const { notifications, texts, wait } = make();
  const onDismiss = vi.fn();
  const hidden: Notice = { id: 'hidden-layer', kind: 'hint', text: '“Sketch” is hidden.', onDismiss };
  notifications.show(hidden);
  wait(4000);
  notifications.show(hidden);
  wait(4000);
  expect(texts()).toEqual(['“Sketch” is hidden.']);
  expect(onDismiss).not.toHaveBeenCalled();
  notifications.show({ id: 'outside', kind: 'hint', text: 'Strokes only paint inside the selection.' });
  expect(texts()).toEqual(['Strokes only paint inside the selection.']);
  expect(onDismiss).toHaveBeenCalledOnce();
});

it('follows a state for as long as it holds, and tells how it ended only if it showed', () => {
  const { notifications, texts, wait } = make();
  const [loading, setLoading] = createSignal(false);
  createRoot((end) => {
    dispose = end;
    notifications.follow(() => (loading() ? { id: 'file', kind: 'state', text: 'Loading…', after: 500 } : undefined));
  });
  const done: Notice = { id: 'opened', kind: 'brief', text: 'Opened', concludes: 'file', quiet: true };

  setLoading(true);
  wait(300);
  expect(texts()).toEqual([]);
  setLoading(false);
  flush();
  notifications.show(done);
  expect(texts()).toEqual([]);

  setLoading(true);
  wait(600);
  expect(texts()).toEqual(['Loading…']);
  notifications.show(done);
  setLoading(false);
  // The state gave way to its end, which stays although the state no longer holds.
  expect(texts()).toEqual(['Opened']);
  notifications.show(done);
  expect(notifications.entries()).toHaveLength(1);
});

it('shows a state at once when it goes on to something that does not wait', () => {
  const { notifications, texts, wait } = make();
  const [opened, setOpened] = createSignal(false);
  createRoot((end) => {
    dispose = end;
    notifications.follow(() => (opened()
      ? { id: 'contents', kind: 'state', text: 'Contents' } : { id: 'contents', kind: 'state', text: 'Opening…', after: 500 }));
  });
  wait(100);
  expect(texts()).toEqual([]);
  setOpened(true);
  expect(texts()).toEqual(['Contents']);
  wait(1000);
  expect(texts()).toEqual(['Contents']);
  expect(notifications.past().map(({ text }) => text)).toEqual(['Contents']);
});

it('does not bring a state back that was told to have ended, though its source has yet to hear of it', () => {
  const { notifications, texts } = make();
  const [contents, setContents] = createSignal<string | undefined>('Logo');
  createRoot((end) => {
    dispose = end;
    notifications.follow(() => (contents() ? { id: 'contents', kind: 'state', text: contents()! } : undefined));
  });
  expect(texts()).toEqual(['Logo']);
  notifications.show({ id: 'back', kind: 'brief', text: 'Back in the drawing.', concludes: 'contents', quiet: true });
  setContents('Logo, closing');
  expect(texts()).toEqual(['Back in the drawing.']);
  setContents(undefined);
  flush();
  setContents('Logo');
  expect(texts()).toEqual(['Back in the drawing.', 'Logo']);
});

it('keeps a followed notice closed until it is told anew', () => {
  const { notifications, texts } = make();
  const [missing, setMissing] = createSignal(3);
  const [other, setOther] = createSignal(0);
  createRoot((end) => {
    dispose = end;
    notifications.follow(() => (void other(), missing() ? { id: 'missing', kind: 'error', text: `${missing()} pieces are missing.`, occasion: missing() } : undefined));
  });
  expect(texts()).toEqual(['3 pieces are missing.']);
  notifications.dismiss(notifications.entries()[0]!.key);
  // Given again for another reason, it is still the one that was closed.
  setOther(1);
  expect(texts()).toEqual([]);
  setMissing(4);
  expect(texts()).toEqual(['4 pieces are missing.']);
  setMissing(0);
  expect(texts()).toEqual([]);
  setMissing(4);
  expect(texts()).toEqual(['4 pieces are missing.']);
});

it('takes what an owner told away with that owner', () => {
  const { notifications, texts } = make();
  const end = createRoot((end) => {
    notifications.follow(() => ({ id: 'live', kind: 'state', text: 'Live' }));
    return end;
  });
  expect(texts()).toEqual(['Live']);
  end();
  expect(texts()).toEqual([]);
});

it('holds everything but errors and decisions back while the pen draws', () => {
  const { notifications, texts, wait } = make();
  notifications.show({ id: 'copied', kind: 'brief', text: 'Picture copied.' });
  flush();
  notifications.setDrawing(true);
  notifications.show({ id: 'updated', kind: 'brief', text: 'Taper updated' });
  notifications.show({ id: 'save', kind: 'error', text: 'Not saved.' });
  expect(texts()).toEqual(['Picture copied.', 'Not saved.']);
  wait(60_000);
  expect(texts()).toEqual(['Picture copied.', 'Not saved.']);
  notifications.setDrawing(false);
  expect(texts()).toEqual(['Picture copied.', 'Taper updated', 'Not saved.']);
});

it('closes a notice with its action, but not one that stands for something that goes on', () => {
  const { notifications, texts } = make();
  const run = vi.fn();
  const actions = [{ label: 'Do', run }];
  notifications.show({ id: 'deleted', kind: 'brief', text: 'Deleted', actions });
  notifications.show({ id: 'contents', kind: 'state', text: 'Contents', actions });
  flush();
  for (const { key } of notifications.entries()) {
    notifications.act(key, actions[0]!);
  }

  expect(run).toHaveBeenCalledTimes(2);
  expect(texts()).toEqual(['Contents']);
});

it('remembers what was told: the end of a state in its place, and the same words once', () => {
  const { notifications, wait } = make();
  const past = () => {
    flush();
    return notifications.past().map(({ text }) => text);
  };
  notifications.show({ id: 'file', kind: 'state', text: 'Loading…' });
  notifications.show({ id: 'opened', kind: 'brief', text: 'Opened', concludes: 'file' });
  notifications.show({ id: 'copied', kind: 'brief', text: 'Picture copied.' });
  wait(10_000);
  notifications.show({ id: 'copied', kind: 'brief', text: 'Picture copied.' });
  notifications.show({ id: 'file', kind: 'error', text: 'Broken.psd is no drawing.' });
  expect(past()).toEqual(['Broken.psd is no drawing.', 'Picture copied.', 'Opened']);
  notifications.forget();
  expect(past()).toEqual([]);
});

function make() {
  let notifications!: Notifications;
  createRoot(() => {
    notifications = createNotifications();
  });
  flush();
  return {
    notifications,
    texts: () => {
      flush();
      return notifications.entries().map(({ notice }) => notice.text);
    },
    wait: (ms: number) => {
      flush();
      vi.advanceTimersByTime(ms);
      flush();
    }
  };
}
