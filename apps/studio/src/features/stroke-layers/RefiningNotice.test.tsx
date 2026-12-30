// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RefiningNotice } from './RefiningNotice';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('comes up for strokes that take a while, counts them, and takes the change back', () => {
  const [refining, setRefining] = createSignal<{ left: number; most: number } | undefined>(undefined);
  const undo = vi.fn();
  const host = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => <RefiningNotice refining={refining()} right={500} top={10} canUndo onUndo={undo} />, host);
  const wait = (ms: number) => {
    flush();
    vi.advanceTimersByTime(ms);
    flush();
  };
  setRefining({ left: 3, most: 3 });
  wait(300);
  setRefining(undefined);
  wait(1000);
  expect(host.textContent).toBe('');
  // Every step taken meanwhile is told of, and does not start the wait anew.
  for (const left of [252, 240, 230, 220]) {
    setRefining({ left, most: 252 });
    wait(150);
  }

  setRefining({ left: 212, most: 252 });
  wait(0);
  expect(host.querySelector('[role=status]')?.textContent).toBe('Finishing strokes: 40 of 252');
  host.querySelector('button')!.click();
  expect(undo).toHaveBeenCalledOnce();
  setRefining(undefined);
  wait(0);
  expect(host.textContent).toBe('');
  dispose();
});
