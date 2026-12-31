import { isRestartable, isRestorable, type PaintError } from '../../shared/errors';
import { sentence, type Notice, type NoticeFamily } from '../notifications';
import { commandOf, type SessionErrors } from './createSessionErrors';

type ErrorNoticeContext = {
  errors: Pick<SessionErrors, 'list' | 'dismiss'>;
  /** Restarts a paused renderer. */
  restore: () => unknown;
  /** Starts a new engine on the saved drawing. */
  restart: () => unknown;
  /** Another drawing is a way out where this one stops the engine each time. */
  openGallery: (() => unknown) | undefined;
};

/** What went wrong and still matters, each error on its own. One that ends the work on the drawing asks what to do. */
export const errorNotices: NoticeFamily<ErrorNoticeContext> = {
  now: ({ errors, restore, restart, openGallery }) => errors.list().map(({ error, source }): Notice => {
    const about = {
      id: `error ${source ?? error.message}`,
      occasion: error,
      about: source && commandOf(source),
      onDismiss: () => errors.dismiss(error)
    };
    if (isRestartable(error)) {
      return {
        ...about, kind: 'decision', tone: 'bad', title: 'Drawing engine stopped',
        text: `${sentence(error.message)} Restarting opens the drawing as it was last saved.`,
        actions: [
          ...(openGallery ? [{ label: 'Gallery', run: () => void openGallery() }] : []),
          { label: 'Restart engine', primary: true, run: () => void restart() }
        ]
      };
    }

    if (error.kind === 'engine' && error.code === 'unsupported') {
      return {
        ...about, kind: 'decision', tone: 'bad', title: 'This browser cannot run Taper', text: error.message,
        actions: [{ label: 'Close', closes: true, run: () => {} }, { label: 'Try again', primary: true, run: () => void restart() }]
      };
    }

    if (isRestorable(error)) {
      // Without the renderer nothing can be drawn, so that closing this would only hide the way on.
      return {
        ...about, kind: 'error', title: 'Canvas paused', text: error.message, closable: false,
        actions: [{ label: 'Restore renderer', primary: true, run: () => void restore() }]
      };
    }

    if (error.kind === 'engine' && error.code === 'busy') {
      return { ...about, kind: 'brief', tone: 'care', title: 'Taper is busy', text: error.message };
    }

    return { ...about, kind: 'error', title: titleOf(error), text: error.message };
  })
};

function titleOf(error: PaintError) {
  return error.kind === 'engine' && error.code === 'unsaved' ? 'The drawing is not saved' : 'Could not complete that action';
}
