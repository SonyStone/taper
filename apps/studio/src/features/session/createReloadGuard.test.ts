// @vitest-environment jsdom
import { createRoot } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createReloadGuard } from './createReloadGuard';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it('holds nothing on a saved drawing nothing is done with, whatever its undo history', () => {
  expect(mount().guard.holding()).toBe(false);
});

it.each<[string, (state: ReturnType<typeof idle>) => void]>([
  ['unsaved changes', (s) => { s.engine.saveState = () => 'saving'; }],
  ['a stroke', (s) => { s.engine.isDrawing = () => true; }],
  ['an export or import', (s) => { s.engine.awaitsReply = () => true; }],
  ['a preview', (s) => { s.engine.transaction = () => ({}); }],
  ['a transform', (s) => { s.transform.active = () => true; }],
  ['the local undo', (s) => { s.localUndo.open = () => true; }],
  ['a selection', (s) => { s.selection.selected = () => true; }],
  ['copied pixels', (s) => { s.selection.hasClipboard = () => true; }],
  ['text being written', (s) => { s.text.isWriting = () => true; }],
  ['brushes on their way to the engine', (s) => { s.uploads.isBusy = () => true; }],
  ['a running command', (s) => { s.operators.isRunning = () => true; }],
  ['live viewers', (s) => { s.live.viewers = () => 1; }]
])('holds %s', (_name, change) => {
  const { guard, state } = mount();
  change(state);
  expect(guard.holding()).toBe(true);
});

it('holds nothing of a drawing that belongs to another tab', () => {
  const { guard, state } = mount();
  state.engine.saveState = () => 'unsaved';
  state.engine.storageLock = () => 'lost';
  expect(guard.holding()).toBe(false);
});

it.each(['change', 'cancel'])('holds while a file is being chosen, until its %s', (outcome) => {
  const { guard } = mount();
  const input = document.createElement('input');
  input.type = 'file';
  document.body.append(input);
  input.click();
  expect(guard.holding()).toBe(true);
  // The menu the input is in closes meanwhile.
  input.remove();
  input.dispatchEvent(new Event(outcome));
  expect(guard.holding()).toBe(false);
});

it('hands the drawing over once its picture for the gallery is made', async () => {
  const { guard, state } = mount();
  let pictured!: () => void;
  state.gallery.refresh.mockReturnValue(new Promise<void>((resolve) => (pictured = resolve)));
  const handed = guard.handOver();
  await Promise.resolve();
  expect(state.engine.moveOut).not.toHaveBeenCalled();
  pictured();
  expect(await handed).toBe(true);
  expect(state.engine.moveOut).toHaveBeenCalledExactlyOnceWith('updating');
});

it('leaves the drawing to the tab that has it, and goes on only once it is shown', async () => {
  let visibility: DocumentVisibilityState = 'hidden';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  const { guard, state } = mount();
  state.engine.storageLock = () => 'busy';
  const done = vi.fn();
  void guard.handOver().then(done);
  await new Promise((resolve) => setTimeout(resolve));
  expect(done).not.toHaveBeenCalled();
  visibility = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.waitFor(() => expect(done).toHaveBeenCalledExactlyOnceWith(false));
  expect(state.engine.moveOut).not.toHaveBeenCalled();
});

function mount() {
  const state = idle();
  const guard = createRoot((stop) => {
    dispose = stop;
    return createReloadGuard(state as never);
  });
  return { guard, state };
}

function idle() {
  const no = (): boolean => false;
  return {
    engine: {
      saveState: () => 'saved', storageLock: (): string | undefined => undefined, switching: no, isDrawing: no,
      transaction: (): object | undefined => undefined, awaitsReply: no, moveOut: vi.fn(async () => true)
    },
    transform: { active: no },
    localUndo: { open: no },
    selection: { selected: no, hasClipboard: no, busy: no, drawing: no },
    text: { isWriting: no },
    uploads: { isBusy: no },
    live: { viewers: () => 0 },
    operators: { isRunning: no },
    gallery: { refresh: vi.fn(async () => {}) }
  };
}
