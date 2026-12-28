import { editable } from '@taperpaint/core/input';
import { createEffect, createSignal } from 'solid-js';
import { GalleryPage } from '../../features/gallery';
import type { PaintSession } from '../../features/session';
import styles from './GalleryDialog.module.css';

/**
 * The gallery over the whole editor, a plate like the Menu's. It stays while drawings are renamed, copied and deleted,
 * and goes once one opens. Commands run through the session's operators, which report failures.
 */
export function GalleryDialog(props: {
  gallery: NonNullable<PaintSession['document']['gallery']>;
  /** The session's latest failure, which its own notice shows only behind this dialog. */
  error?: string;
  dispatch: PaintSession['commands']['operators']['dispatch'];
  onClose: () => void;
}) {
  const [dialog, setDialog] = createSignal<HTMLDialogElement>();
  createEffect(dialog, (element) => {
    if (element && !element.open) {
      element.showModal();
    }
  });
  const run = (id: string, params?: object) => props.dispatch(id, params, { source: 'menu' });
  /** Closes the gallery once `id` put another drawing under the editor, or found it there already. */
  const leave = async (id: string, params?: object) => {
    const { status } = await run(id, params);
    if (status === 'committed' || status === 'noop') {
      props.onClose();
    }
  };

  return (
    <dialog
      ref={setDialog}
      class={styles.dialog}
      aria-label="Gallery"
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
      // A press beside the plate closes it, as one beside any other panel does.
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          props.onClose();
        }
      }}
      // The editor's own keys and pen stay out of it.
      onKeyDown={(event) => {
        if (event.key === 'Escape' && editable(event.target)) {
          event.preventDefault();
        }

        event.stopPropagation();
      }}
      onKeyUp={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerMove={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onPointerCancel={(event) => event.stopPropagation()}
    >
      <div class={styles.plate}>
        <GalleryPage
          drawings={props.gallery.drawings()}
          currentId={props.gallery.current()?.id}
          error={props.error}
          onOpen={(id) => void leave('gallery.openDrawing', { id })}
          onNew={() => void leave('gallery.new')}
          onRename={(id, name) => void run('gallery.rename', { id, name })}
          onDuplicate={(id) => void run('gallery.duplicate', { id })}
          onDelete={(id) => void run('gallery.delete', { id })}
          onClose={props.onClose}
        />
      </div>
    </dialog>
  );
}
