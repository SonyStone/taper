import { documentOperations } from '@taperpaint/core/operations/document';
import type { NoticeFamily } from '../notifications';

type RefiningNoticeContext = {
  engine: {
    /** How many steps are left, of how many; undefined while nothing is rough. */
    refining: () => { left: number; most: number } | undefined;
    state: () => { canUndo: boolean };
  };
  dispatch: (id: string) => unknown;
};

/**
 * Says that changed strokes show only roughly so far and how far painting them in full is, and offers to take the change
 * back, which waits for nothing. Most changes are painted before anyone could read that, so it comes up only for one
 * that takes longer. The drawing itself shows when it is done.
 */
export const refiningNotices: NoticeFamily<RefiningNoticeContext> = {
  now({ engine, dispatch }) {
    const refining = engine.refining();
    return refining && {
      id: 'refining', kind: 'state', icon: 'strokes', text: 'Finishing strokes', after: readableMs,
      progress: { done: refining.most - refining.left, of: refining.most },
      actions: engine.state().canUndo ? [{ label: 'Undo', run: () => void dispatch(documentOperations.undo.id) }] : []
    };
  }
};

/** What goes by faster than this would only flicker. */
const readableMs = 500;
