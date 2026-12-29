import type { Accessor } from 'solid-js';
import { createFilePickerWatch } from '../../shared/createFilePickerWatch';
import type { PaintEngine } from '../engine';
import type { Gallery } from '../gallery';
import type { LiveBroadcast } from '../live';
import type { LocalUndo } from '../local-undo';
import type { Selection } from '../selection';
import type { Transform } from '../transform';

/**
 * Tells the page when reloading would lose something of the open drawing, and hands the drawing to the page after the
 * reload; see `createAppUpdate`. Must be created within a Solid owner.
 */
export function createReloadGuard(options: {
  engine: Pick<
    PaintEngine, 'saveState' | 'storageLock' | 'switching' | 'transaction' | 'isDrawing' | 'awaitsReply' | 'moveOut'
  >;
  transform: Pick<Transform, 'active'>;
  localUndo: Pick<LocalUndo, 'open'>;
  selection: Pick<Selection, 'selected' | 'hasClipboard' | 'busy' | 'drawing'>;
  text: { isWriting: () => boolean };
  uploads: { isBusy: () => boolean };
  live: Pick<LiveBroadcast, 'viewers'>;
  operators: { isRunning: () => boolean };
  gallery?: Pick<Gallery, 'refresh'>;
}): ReloadGuard {
  const { engine, transform, localUndo, selection, text, uploads, live, operators, gallery } = options;
  const files = createFilePickerWatch();

  return {
    holding() {
      if (engine.storageLock() !== undefined) {
        // The drawing belongs to another tab, so there is nothing of it here.
        return false;
      }

      return (
        engine.saveState() !== 'saved' ||
        engine.isDrawing() ||
        engine.switching() ||
        engine.awaitsReply() ||
        engine.transaction() !== undefined ||
        transform.active() ||
        localUndo.open() ||
        // The selection and the copied pixels live in this engine only.
        selection.selected() ||
        selection.hasClipboard() ||
        selection.busy() ||
        selection.drawing() ||
        text.isWriting() ||
        uploads.isBusy() ||
        operators.isRunning() ||
        live.viewers() > 0 ||
        files.isOpen()
      );
    },
    async handOver() {
      if (engine.storageLock() !== undefined) {
        // The tab that has the drawing opens it first, or it would find it taken by this one.
        await shown();
        return false;
      }

      // Hiding the page may have started the picture for the gallery; this waits for it.
      await gallery?.refresh();
      return engine.moveOut('updating');
    }
  };
}

/** Resolves once the page is visible. */
function shown() {
  return new Promise<void>((resolve) => {
    const check = () => {
      if (document.visibilityState === 'visible') {
        document.removeEventListener('visibilitychange', check);
        resolve();
      }
    };
    document.addEventListener('visibilitychange', check);
    check();
  });
}

/** What a page that may reload by itself asks its drawing. */
export type ReloadGuard = {
  /**
   * Whether a reload now would lose something: unsaved changes, an open edit, a selection or copied pixels, a file being
   * chosen, read or written, or live viewers. The undo history does not count, as `handOver` keeps it.
   */
  holding: Accessor<boolean>;
  /**
   * Saves the drawing with its undo history for the page after the reload, and stops drawing here. Resolves with whether
   * the engine confirmed it; without that the page after the reload opens the drawing as last saved. A tab without the
   * drawing only waits until it is shown, so that the tab that has the drawing opens it first.
   */
  handOver: () => Promise<boolean>;
};
