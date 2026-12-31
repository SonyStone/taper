// @vitest-environment jsdom
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { engineError, type PaintError } from '../../shared/errors';
import { gpuError } from '@taperpaint/solid-gpu/errors';
import { createNotifications, type CommandOutcome, type Notifications } from '../notifications';
import { createSessionErrors } from './createSessionErrors';
import { tellSessionNotices } from './sessionNotices';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('comes up for strokes that take a while, counts them, and takes the change back', () => {
  const { set, shown, wait, dispatch, act } = make();
  set({ refining: { left: 3, most: 3 } });
  wait(300);
  set({ refining: undefined });
  wait(1000);
  expect(shown()).toEqual([]);
  // Every step taken meanwhile is told of, and does not start the wait anew.
  for (const left of [252, 240, 230, 220]) {
    set({ refining: { left, most: 252 } });
    wait(150);
  }

  set({ refining: { left: 212, most: 252 } });
  expect(shown()).toMatchObject([{ kind: 'state', text: 'Finishing strokes', progress: { done: 40, of: 252 } }]);
  act('Undo');
  expect(dispatch).toHaveBeenCalledWith('history.undo');
  set({ refining: undefined });
  expect(shown()).toEqual([]);
});

it('goes from reading a PSD to what is missing in it, told once', () => {
  const { set, shown, wait } = make();
  set({ opening: true });
  expect(shown()).toMatchObject([{ kind: 'state', text: 'Loading the layers…' }]);
  set({ restored: { psdOpened: { notShown: 2, flattened: 0 } } });
  set({ opening: false });
  expect(shown()).toMatchObject([{ kind: 'brief', concludes: 'psd-opening', text: expect.stringContaining('2 layers have effects') }]);
  wait(60_000);
  expect(shown()).toEqual([]);

  // A file that could not be opened after it says nothing of the document that stays.
  set({ opening: true });
  set({ opening: false });
  expect(shown()).toEqual([]);
});

it('says that a whole PSD is loaded only if it showed that it was being read', () => {
  const { set, shown } = make();
  set({ restored: { psdOpened: { notShown: 0, flattened: 0 } } });
  expect(shown()).toEqual([]);
  set({ opening: true });
  set({ restored: { psdOpened: { notShown: 0, flattened: 0 } }, opening: true });
  set({ opening: false });
  expect(shown()).toMatchObject([{ kind: 'brief', text: 'All layers are loaded.' }]);
});

it('goes from the open contents of a smart object to the drawing they are back in', () => {
  const { set, shown, act, command, dispatch } = make();
  set({ switching: 'opening' });
  set({ switching: undefined, contents: { name: 'Logo', inPlace: true } });
  expect(shown()).toMatchObject([{ kind: 'state', text: 'Contents of “Logo”' }]);
  act('Back');
  expect(dispatch).toHaveBeenCalledWith('smartObject.closeContents');
  // Contents in contents lead back to those around them.
  command({ id: 'smartObject.closeContents', outcome: { status: 'committed' } });
  expect(shown()).toMatchObject([{ kind: 'state' }]);
  set({ contents: undefined });
  command({ id: 'smartObject.closeContents', outcome: { status: 'committed' } });
  expect(shown()).toMatchObject([{ kind: 'brief', text: 'Back in the drawing' }]);
  set({ contents: { name: 'Logo', inPlace: true } });
  set({ switching: 'closing' });
  expect(shown()[1]).toMatchObject({ text: 'Putting the contents back into the drawing…' });
});

it('asks what to do about a stopped engine, and lets the other errors stand as they are', () => {
  const { errors, shown, restart, act } = make();
  const report = (error: PaintError) => {
    errors.report(error);
    return shown().map(({ kind, title }) => `${kind}: ${title}`);
  };
  expect(report(engineError('unsaved', 'No room.'))).toEqual(['error: The drawing is not saved']);
  expect(report(gpuError('lost', 'Lost.'))).toEqual(['error: The drawing is not saved', 'error: Canvas paused']);
  // Without a renderer nothing can be drawn, so there is only the way on.
  expect(shown()[1]).toMatchObject({ closable: false, actions: [{ label: 'Restore renderer' }] });
  expect(report(engineError('stopped', 'Boom'))).toEqual(['error: The drawing is not saved', 'decision: Drawing engine stopped']);
  expect(shown()[1]!.text).toBe('Boom. Restarting opens the drawing as it was last saved.');
  act('Restart engine');
  expect(restart).toHaveBeenCalledOnce();
  errors.engineStarts();
  expect(shown()).toEqual([]);
});

it('tells how many layers a command grouped, and that a picture was copied', () => {
  const { shown, command } = make();
  command({ id: 'layer.action', params: { type: 'group', ids: ['a', 'b'] }, outcome: { status: 'committed' } });
  command({ id: 'layer.action', params: { type: 'group', ids: ['a'] }, outcome: { status: 'committed' } });
  command({ id: 'file.copyPicture', outcome: { status: 'committed' } });
  command({ id: 'file.copyPicture', outcome: { status: 'refused' } });
  expect(shown().map(({ text }) => text)).toEqual(['Grouped 2 layers', 'Picture copied']);
});

it('stands while others watch, and says when they no longer can', () => {
  const { set, shown } = make();
  set({ live: true });
  expect(shown()).toMatchObject([{ kind: 'state', text: 'Live · 2 watching' }]);
  set({ live: false, stopped: true });
  expect(shown()).toMatchObject([{ kind: 'brief', text: 'No longer live' }]);
  set({ live: true, stopped: false, refused: 'The room is taken.' });
  expect(shown().map(({ kind, text }) => [kind, text])).toContainEqual(['error', 'The room is taken.']);
});

it('explains a tab that has not got the drawing, with the gallery as a way out where there is one', () => {
  const { set, shown } = make();
  set({ lock: 'busy' });
  expect(shown()).toMatchObject([{ kind: 'decision', actions: [{ label: 'Gallery' }, { label: 'Draw here', primary: true }] }]);
  set({ lock: 'updating' });
  expect(shown()).toMatchObject([{ kind: 'decision', title: 'Updating Taper', actions: [] }]);
});

type Context = Parameters<typeof tellSessionNotices>[1];

/** The notices of a session made of plain values, and what they lead to. */
function make() {
  type Values = {
    refining?: { left: number; most: number }; opening?: boolean; restored?: ReturnType<Context['engine']['restored']>;
    switching?: 'opening' | 'closing'; contents?: { name: string; inPlace: boolean }; lock?: ReturnType<Context['engine']['storageLock']>;
    live?: boolean; stopped?: boolean; refused?: string;
  };
  const [values, setValues] = createSignal<Values>({});
  const dispatch = vi.fn();
  const restart = vi.fn();
  let notifications!: Notifications;
  let errors!: ReturnType<typeof createSessionErrors>;
  let tell!: (command: CommandOutcome) => void;
  const never = () => undefined;
  createRoot(() => {
    notifications = createNotifications();
    errors = createSessionErrors();
    tellSessionNotices(notifications, {
      engine: {
        refining: () => values().refining, state: () => ({ canUndo: true, contents: values().contents }),
        opening: () => !!values().opening, restored: () => values().restored, switchingContents: () => values().switching,
        shadesAround: () => true, storageLock: () => values().lock, missingTiles: () => 0
      },
      errors, dispatch, restart, restore: vi.fn(), takeOver: vi.fn(), openGallery: vi.fn(),
      drawingFolder: { status: never }, hiddenLayer: { notice: never, dismiss: vi.fn() },
      selectionGuard: { missed: never, dismiss: vi.fn() },
      freshTab: { offered: () => false, blocked: () => false, move: vi.fn(), dismiss: vi.fn() },
      live: {
        session: () => (values().live ? { room: 'room', key: 'key' } : undefined), status: () => 'open', viewers: () => 2,
        error: () => values().refused, stopped: () => !!values().stopped, stop: vi.fn()
      },
      recorder: { status: () => 'idle', saved: never } as unknown as Context['recorder']
    }, (listener) => {
      const before = tell as typeof tell | undefined;
      tell = (command) => {
        before?.(command);
        listener(command);
      };
    });
  });
  flush();
  const shown = () => {
    flush();
    return notifications.entries().map(({ notice }) => notice);
  };
  return {
    dispatch, restart, errors, shown,
    set: (next: Values) => {
      setValues((before) => ({ ...before, ...next }));
      flush();
    },
    command: (command: CommandOutcome) => {
      tell(command);
      flush();
    },
    wait: (ms: number) => {
      flush();
      vi.advanceTimersByTime(ms);
      flush();
    },
    act: (label: string) => {
      flush();
      for (const { key, notice } of notifications.entries()) {
        const action = notice.actions?.find((other) => other.label === label);
        if (action) {
          notifications.act(key, action);
          return;
        }
      }

      throw new Error(`Nothing offers ${label}.`);
    }
  };
}
