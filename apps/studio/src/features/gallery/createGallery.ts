import type { OperationSettlement } from '@taperpaint/core/operations/document';
import { copyStoredDrawing, deleteStoredDrawing } from '@taperpaint/core/storedDrawings';
import { createEventListener } from '@solid-primitives/event-listener';
import { createEffect, createMemo, createSignal, flush, latest, onCleanup, until } from 'solid-js';
import { engineError, type PaintError } from '../../shared/errors';
import type { PaintEngine } from '../engine';
import type { GalleryEntry } from './galleryIndex';
import { rememberDrawing, type OpenedGallery } from './openGallery';

/**
 * The drawings of this device and the one that is open. Each has a storage of its own, so opening another one changes
 * the engine's storage and nothing else: tools, brushes and the board stay as they are, and undo goes on where it was
 * when the drawing is opened again. The list keeps each drawing's name, when it changed, and a small picture of it,
 * made as the drawing is left, as the page is hidden and when `refresh` asks. Must be created within a Solid owner.
 */
export function createGallery(options: {
  opened: OpenedGallery & { index: NonNullable<OpenedGallery['index']> };
  engine: Pick<PaintEngine, 'canEdit' | 'state' | 'saveState' | 'session' | 'send' | 'drawingPicture' | 'openStorage'>;
  /** Finishes what is still open on the drawing, such as text being written, before the drawing changes places. */
  settle?: () => Promise<unknown> | undefined;
  onError: (error: PaintError) => void;
}) {
  const { engine } = options;
  const { index } = options.opened;
  const [entries, setEntries] = createSignal<readonly GalleryEntry[]>(options.opened.entries);
  const [currentId, setCurrentId] = createSignal(options.opened.current);
  /** The drawings, the one changed last first. */
  const drawings = createMemo(() => entries().toSorted((a, b) => b.modified - a.modified || b.created - a.created));
  const current = createMemo(() => entries().find(({ id }) => id === currentId()));
  /** The revision each engine loaded or was last listed at: another one means that the drawing changed. */
  let listed: { session: object; revision: number } | undefined;
  /** The revision the picture shows. */
  let pictured: { session: object; revision: number } | undefined;
  /** Changes run one after another, so that a second press waits for the first. */
  let queue: Promise<unknown> = Promise.resolve();

  rememberDrawing(options.opened.current);
  onCleanup(index.watch(() => void reload()));

  createEffect(
    () =>
      engine.canEdit() && engine.saveState() === 'saved'
        ? { id: currentId(), session: engine.session(), revision: engine.state().revision }
        : undefined,
    (saved) => {
      if (!saved) {
        return;
      }

      const { id, ...state } = saved;
      if (listed?.session === state.session && listed.revision !== state.revision) {
        void change(id, { modified: Date.now() });
      }

      listed = state;
    }
  );
  createEventListener(document, 'visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      void refresh();
    }
  });

  return {
    drawings,
    current,
    /** The name of the open drawing, if it has one. */
    name: () => current()?.name,
    /** Makes the open drawing's picture again if it changed since, and saves it with the list. */
    refresh,
    /** Opens drawing `id` in place of the open one, which is saved with its undo history. */
    open: (id: string) =>
      enqueue(async (): Promise<OperationSettlement> => {
        if (id === latest(currentId)) {
          return { status: 'noop', reason: 'This drawing is open already.' };
        }

        if (!latest(entries).some((entry) => entry.id === id)) {
          return { status: 'refused', code: 'missing-target', reason: 'There is no such drawing.' };
        }

        await refresh();
        show(id);
        return { status: 'committed' };
      }),
    /** Opens a new empty drawing. Does nothing while the open one is still empty and nameless. */
    create: () =>
      enqueue(async (): Promise<OperationSettlement> => {
        if (isBlank()) {
          return { status: 'noop', reason: 'This drawing is still empty.' };
        }

        await refresh();
        show(await add({}));
        return { status: 'committed' };
      }),
    /**
     * Loads a drawing from outside, by `load`, into a new one, so that nothing is lost, or into the open one while that
     * is still empty. `name` is what a drawing without a name is then called. Goes back when `load` fails.
     */
    arrive: (name: string | undefined, load: () => Promise<OperationSettlement>) =>
      enqueue(async () => {
        const given = name?.trim().slice(0, maxNameLength) || undefined;
        if (isBlank()) {
          const loaded = await load();
          if (loaded.status === 'committed' && given) {
            await change(latest(currentId), { name: given });
          }

          return loaded;
        }

        await refresh();
        const before = latest(currentId);
        const id = await add(given ? { name: given } : {});
        show(id);
        await until(engine.canEdit, { timeout: openTimeoutMs });
        const loaded = await load();
        if (loaded.status !== 'committed') {
          show(before);
          await discard(id, openTimeoutMs);
          // The engine clears the error of the drawing before as it starts; the caller reports this one after that.
          await until(engine.canEdit, { timeout: openTimeoutMs });
        }

        return loaded;
      }),
    /** Names drawing `id`; a blank name takes the name away. */
    rename: (id: string, name: string) =>
      enqueue(async (): Promise<OperationSettlement> => {
        await change(id, { name: name.trim().slice(0, maxNameLength) || undefined });
        return { status: 'committed' };
      }),
    /** Adds a copy of drawing `id`, without its undo history, to the list. */
    duplicate: (id: string) =>
      enqueue(async (): Promise<OperationSettlement> => {
        if (id === latest(currentId)) {
          await refresh();
          engine.send({ type: 'save' });
          await until(() => engine.saveState() === 'saved', { timeout: openTimeoutMs });
        }

        const source = latest(entries).find((entry) => entry.id === id);
        if (!source) {
          return { status: 'refused', code: 'missing-target', reason: 'There is no such drawing.' };
        }

        const copy = newId();
        await copyStoredDrawing(id, copy);
        const { name, picture } = source;
        await add({ name: `${name ?? untitled} copy`.slice(0, maxNameLength), ...(picture ? { picture } : {}) }, copy);
        return { status: 'committed' };
      }),
    /** Deletes drawing `id` for good. In place of the open one the drawing changed last opens, or a new one. */
    remove: (id: string) =>
      enqueue(async (): Promise<OperationSettlement> => {
        const closing = id === latest(currentId);
        if (closing) {
          show(latest(drawings).find((entry) => entry.id !== id)?.id ?? (await add({})));
        }

        // This tab's engine lets go once it has saved; another tab's does not, and says so sooner.
        await discard(id, closing ? openTimeoutMs : undefined);
        return { status: 'committed' };
      })
  };

  /** Whether the open drawing has nothing in it and no name, so that another one may take its place. */
  function isBlank() {
    const state = latest(engine.state);
    return (
      engine.canEdit() && !latest(current)?.name && state.nodes.length === 1 && !state.tileCount && !state.canUndo && !state.canRedo
    );
  }

  async function refresh() {
    if (!engine.canEdit()) {
      return;
    }

    const id = latest(currentId);
    const now = { session: latest(engine.session), revision: latest(engine.state).revision };
    if (pictured?.session === now.session && pictured.revision === now.revision) {
      return;
    }

    const picture = await engine.drawingPicture(pictureSize);
    if (picture.isErr()) {
      options.onError(picture.error);
      return;
    }

    pictured = now;
    await change(id, { picture: picture.value ?? undefined });
  }

  /** Puts drawing `id` under the engine and into the page's address. The engine is not ready again until it has it. */
  function show(id: string) {
    setCurrentId(id);
    rememberDrawing(id);
    engine.openStorage(id);
    flush();
  }

  async function add(given: Partial<GalleryEntry>, id = newId()) {
    const now = Date.now();
    const entry: GalleryEntry = { ...given, id, created: now, modified: now };
    await index.add(entry);
    setEntries((all) => [...all, entry]);
    return id;
  }

  async function change(id: string, patch: Partial<Omit<GalleryEntry, 'id'>>) {
    setEntries((all) => all.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));
    try {
      await index.update(id, patch);
    } catch (cause) {
      options.onError(engineError('failed', message(cause), cause));
    }
  }

  async function discard(id: string, waitMs?: number) {
    await deleteStoredDrawing(id, waitMs);
    await index.remove(id);
    setEntries((all) => all.filter((entry) => entry.id !== id));
  }

  async function reload() {
    const next = await index.list();
    // Another tab may have removed the drawing that is open here; it stays until another one is opened.
    setEntries((all) => {
      const open = all.find(({ id }) => id === latest(currentId));
      return open && !next.some(({ id }) => id === open.id) ? [...next, open] : next;
    });
  }

  function enqueue(run: () => Promise<OperationSettlement>): Promise<OperationSettlement> {
    const done = queue.then(options.settle).then(run).catch((cause: unknown): OperationSettlement => {
      options.onError(engineError('failed', message(cause), cause));
      return { status: 'refused', code: 'failed', reason: message(cause) };
    });
    queue = done;
    return done;
  }
}

/** The device's drawings and the open one; see {@link createGallery}. */
export type Gallery = ReturnType<typeof createGallery>;

/** What a drawing without a name is called. */
export const untitled = 'Untitled';

/** The pixels of a drawing's picture: twice the size of its card. */
const pictureSize = { width: 480, height: 360 };
const maxNameLength = 80;
/** How long an engine may take to save one drawing or to open another, large ones on a tablet too. */
const openTimeoutMs = 60_000;

function newId() {
  return `paint-drawing-${crypto.randomUUID()}`;
}

function message(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}
