import { Show } from 'solid-js';
import { SettingsRow } from '../../shared/ui/SettingsList';
import type { DrawingFolderControl, FolderStatus } from './createDrawingFolder';
import styles from './DrawingFolder.module.css';

/**
 * Menu rows for keeping the drawing in a folder on disk: keep it in a folder or open one, or, while it is kept in one,
 * the folder's name, what is left to write, and stopping. Nothing where the browser has no folders. Lay it inside
 * `SettingsRows` of role `menu`.
 */
export function DrawingFolderControls(props: {
  folder: Pick<DrawingFolderControl, 'supported' | 'status'>;
  ready: boolean;
  onAction: (action: 'save' | 'open' | 'unlink') => void;
}) {
  return (
    <Show when={props.folder.supported}>
      <Show
        when={props.folder.status()}
        fallback={
          <>
            <SettingsRow
              id="keep-in-folder"
              role="menuitem"
              icon="folder"
              label="Keep in folder…"
              title="Saves the drawing there as you draw"
              disabled={!props.ready}
              onSelect={() => props.onAction('save')}
            />
            <SettingsRow
              id="open-folder"
              role="menuitem"
              icon="folder"
              label="Open folder…"
              title="Opens a drawing kept in a folder"
              disabled={!props.ready}
              onSelect={() => props.onAction('open')}
            />
          </>
        }
      >
        {(status) => (
          <>
            <p class={styles.status} role="status">
              Kept in “{status().name}”<span>{folderState(status())}</span>
            </p>
            <SettingsRow
              id="leave-folder"
              role="menuitem"
              icon="folder"
              label="Stop keeping in folder"
              title="Keeps the drawing in the browser"
              disabled={!props.ready}
              onSelect={() => props.onAction('unlink')}
            />
          </>
        )}
      </Show>
    </Show>
  );
}

/** What is happening in the drawing's folder, in a few words. */
function folderState(status: FolderStatus) {
  if (status.access === 'prompt') {
    return 'Waiting for access';
  }

  if (status.error) {
    return `Not saved there: ${status.error}`;
  }

  if (status.writing) {
    return status.pending > 0 ? `Writing ${status.pending} tiles…` : 'Writing…';
  }

  return 'Saved there';
}
