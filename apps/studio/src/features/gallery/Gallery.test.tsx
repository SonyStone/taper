// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { GalleryPage } from './Gallery';
import type { GalleryEntry } from './galleryIndex';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

it('keeps a half-typed name while the drawing gets a new picture, and gives it on Enter', () => {
  const entry: GalleryEntry = { id: 'a', created: 1, modified: 1 };
  const [drawings, setDrawings] = createSignal<readonly GalleryEntry[]>([entry]);
  const rename = vi.fn();
  const nothing = () => {};
  dispose = render(
    () => (
      <GalleryPage
        drawings={drawings()}
        currentId="a"
        onOpen={nothing}
        onNew={nothing}
        onRename={rename}
        onDuplicate={nothing}
        onDelete={nothing}
      />
    ),
    document.body
  );
  const press = (label: string) => {
    document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click();
    flush();
  };
  press('More about Untitled');
  press('Rename');
  const field = document.querySelector<HTMLInputElement>('[aria-label="Drawing name"]')!;
  field.focus();
  field.value = 'Lighthouse';

  setDrawings([{ ...entry, modified: 2 }]);
  flush();
  expect(document.querySelector('[aria-label="Drawing name"]')).toBe(field);
  expect(field.value).toBe('Lighthouse');

  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  expect(rename).toHaveBeenCalledExactlyOnceWith('a', 'Lighthouse');
});
