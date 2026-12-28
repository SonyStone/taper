import { firstDrawing, openGalleryIndex, type GalleryEntry, type GalleryIndex } from './galleryIndex';
import { lastDrawing, settingsStore } from '../../shared/settings/settingsStore';

/** What the editor starts with: the list of the device's drawings and the one to open. */
export type OpenedGallery = {
  /** Absent where the browser keeps no list; the first drawing opens then, without a gallery. */
  index?: GalleryIndex;
  entries: readonly GalleryEntry[];
  current: string;
  /** The page's address names a drawing that is not on this device. */
  missing?: true;
};

/**
 * Reads the list of drawings and chooses the one to open: the one the page's address names, as after a reload or by a
 * link, or else the one this device had open last. Never rejects.
 */
export async function openGallery(index = openGalleryIndex()): Promise<OpenedGallery> {
  const opened = await index.catch(() => undefined);
  const entries = await opened?.list().catch(() => undefined);
  if (!opened || !entries) {
    return { entries: [], current: firstDrawing };
  }

  const known = (id: string | undefined) => entries.find((entry) => entry.id === id)?.id;
  const named = new URL(location.href).searchParams.get(drawingParam) ?? undefined;
  const latest = entries.toSorted((a, b) => b.modified - a.modified)[0]?.id;
  const current = known(named) ?? known(settingsStore.read(lastDrawing)) ?? latest;
  if (!current) {
    const now = Date.now();
    const entry = { id: firstDrawing, created: now, modified: now };
    await opened.add(entry);
    return { index: opened, entries: [entry], current: entry.id };
  }

  return { index: opened, entries, current, ...(named !== undefined && !known(named) ? { missing: true } : {}) };
}

/** Puts drawing `id` into the page's address, for a reload and for links into it, and remembers it on this device. */
export function rememberDrawing(id: string) {
  settingsStore.write(lastDrawing, id);
  const url = new URL(location.href);
  if (url.searchParams.get(drawingParam) !== id) {
    url.searchParams.set(drawingParam, id);
    // A link into the drawing before, such as to one of its frames, does not lead into this one.
    url.hash = '';
    history.replaceState(history.state, '', url.href);
  }
}

const drawingParam = 'drawing';
