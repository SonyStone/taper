// @vitest-environment jsdom
import { defaultBrush } from '@taperpaint/core/brush';
import { emptySelection, summarizeSelection } from '@taperpaint/core/selectionMask';
import { createRoot, createSignal, flush } from 'solid-js';
import { expect, it } from 'vitest';
import { createSelectionGuard } from './createSelectionGuard';

it('warns when a brush stroke completely misses an active selection, and clears on hit or deselect', () => {
  let dispose!: () => void;
  const selected = summarizeSelection({
    outside: 0,
    tiles: new Map([['0,0', new Uint8Array(256 * 256).map((_, i) => (i % 256 < 20 && i < 20 * 256 ? 255 : 0))]])
  });
  const { guard, setSummary } = createRoot((stop) => {
    dispose = stop;
    const [summary, setSummary] = createSignal(selected);
    return { guard: createSelectionGuard({ summary }), setSummary };
  });

  try {
    const brush = { ...defaultBrush(), size: 10 };

    // Stroke completely outside (x = 180, y = 180) triggers the notice on end.
    guard.observe({ type: 'begin', brush, samples: [{ x: 180, y: 180, pressure: 1, time: 0 }] });
    guard.observe({ type: 'samples', samples: [{ x: 200, y: 180, pressure: 1, time: 16 }] });
    expect(guard.missed()).toBeUndefined();
    guard.observe({ type: 'end' });
    flush();
    expect(guard.missed()).toBe(1);

    // A stroke touching the selection dismisses the notice immediately.
    guard.observe({ type: 'begin', brush, samples: [{ x: 10, y: 10, pressure: 1, time: 32 }] });
    flush();
    expect(guard.missed()).toBeUndefined();
    guard.observe({ type: 'end' });

    // Trigger again, then deselect -> notice clears automatically.
    guard.observe({ type: 'begin', brush, samples: [{ x: 180, y: 180, pressure: 1, time: 64 }] });
    guard.observe({ type: 'end' });
    flush();
    expect(guard.missed()).toBe(1);
    setSummary(summarizeSelection(emptySelection));
    flush();
    expect(guard.missed()).toBeUndefined();
    // The next selection starts afresh.
    setSummary(selected);
    flush();
    expect(guard.missed()).toBeUndefined();
  } finally {
    dispose();
  }
});
