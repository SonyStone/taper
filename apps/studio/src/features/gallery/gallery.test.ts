// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, expect, it } from 'vitest';
import { changed } from './Gallery';
import { firstDrawing, openGalleryIndex } from './galleryIndex';
import { openGallery, rememberDrawing } from './openGallery';

afterEach(() => {
  history.replaceState(null, '', '/');
  localStorage.clear();
});

it('lists the drawing from before the gallery, and opens the one of the address, then the last one, then the latest', async () => {
  const name = crypto.randomUUID();
  const index = openGalleryIndex(name);
  expect(await openGallery(index)).toMatchObject({ current: firstDrawing, entries: [{ id: firstDrawing }] });
  const opened = await index;
  await opened.add({ id: 'old', created: 1, modified: 1 });
  await opened.add({ id: 'new', name: 'Fox', created: 1, modified: Date.now() + 1000 });
  expect((await openGallery(index)).current).toBe('new');

  history.replaceState(null, '', '/?paintThread=main#frame=a');
  rememberDrawing('old');
  expect(location.search).toBe('?paintThread=main&drawing=old');
  expect(location.hash).toBe('');
  expect((await openGallery(index)).current).toBe('old');
  history.replaceState(null, '', '/');
  expect((await openGallery(index)).current).toBe('old');
  history.replaceState(null, '', '/?drawing=gone');
  expect(await openGallery(index)).toMatchObject({ current: 'old', missing: true });
});

it('keeps a removed drawing removed, and starts a new one when the list is empty', async () => {
  const index = openGalleryIndex(crypto.randomUUID());
  const opened = await index;
  await opened.remove(firstDrawing);
  await opened.update(firstDrawing, { name: 'Ghost' });
  expect(await opened.list()).toEqual([]);
  expect(await openGallery(index)).toMatchObject({ current: firstDrawing, entries: [{ id: firstDrawing }] });
});

it('opens the first drawing without a gallery where the browser keeps no list', async () => {
  expect(await openGallery(Promise.reject(new Error('blocked')))).toEqual({ entries: [], current: firstDrawing });
});

it('says when a drawing changed', () => {
  const now = new Date(2026, 11, 28, 12).getTime();
  const ago = (minutes: number) => changed(now - minutes * 60_000, now);
  expect([ago(0), ago(5), ago(130), ago(60 * 24), ago(60 * 24 * 3), ago(60 * 24 * 10)]).toEqual([
    'Just now', '5 minutes ago', '2 hours ago', 'yesterday', '3 days ago', 'Dec 18, 2026'
  ]);
});
