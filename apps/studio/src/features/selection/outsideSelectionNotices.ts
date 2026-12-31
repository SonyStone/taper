import type { NoticeFamily } from '../notifications';
import type { createSelectionGuard } from './createSelectionGuard';

type OutsideSelectionNoticeContext = {
  selectionGuard: Pick<ReturnType<typeof createSelectionGuard>, 'missed' | 'dismiss'>;
  dispatch: (id: string) => unknown;
};

/** Why nothing was painted: the stroke lay outside of the selection. */
export const outsideSelectionNotices: NoticeFamily<OutsideSelectionNoticeContext> = {
  now: ({ selectionGuard, dispatch }) => {
    const stroke = selectionGuard.missed();
    return stroke === undefined ? undefined : {
      id: 'outside-selection', kind: 'hint', icon: 'lasso', text: 'Selection active — strokes only paint inside it.',
      actions: [{ label: 'Deselect', primary: true, run: () => void dispatch('selection.deselect') }],
      occasion: stroke, onDismiss: selectionGuard.dismiss
    };
  }
};
