// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { PaintApp } from './PaintApp';

const editor = vi.hoisted(() => ({ fails: false, update: undefined as (() => unknown) | undefined }));

vi.mock('../features/gallery', () => ({ openGallery: async () => ({ current: 'paint-studio', index: undefined }) }));
vi.mock('../features/live', () => ({ liveRelayUrl: () => '', LiveViewer: () => null, watchedRoom: () => undefined }));
vi.mock('../variants/lego/LegoStudio', () => ({
  LegoStudio() {
    const [updates, setUpdates] = createSignal(0);
    editor.update = () => setUpdates((count) => count + 1);
    const content = () => {
      void updates();
      if (editor.fails) {
        throw new Error('The board is gone');
      }

      return 'The editor';
    };
    return <p>{content()}</p>;
  }
}));

// jsdom lacks what the cards are measured with.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  editor.fails = false;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it.each(['at the start', 'later'])('asks what to do when the editor fails %s, and starts it again', async (when) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  editor.fails = when === 'at the start';
  dispose = render(() => <PaintApp />, document.body);
  const question = () => document.querySelector('[role="alertdialog"]');
  if (when === 'later') {
    await vi.waitFor(() => expect(document.body.textContent).toContain('The editor'));
    expect(question()).toBeNull();
    editor.fails = true;
    editor.update!();
  }

  await vi.waitFor(() => {
    flush();
    expect(question()?.textContent).toContain('Taper could not start');
  });
  expect(question()!.textContent).toContain('The board is gone. The drawing stays as it was last saved.');

  editor.fails = false;
  [...document.querySelectorAll('button')].find(({ textContent }) => textContent === 'Try again')!.click();
  await vi.waitFor(() => {
    flush();
    expect(document.body.textContent).toContain('The editor');
  });
  expect(question()).toBeNull();
});
