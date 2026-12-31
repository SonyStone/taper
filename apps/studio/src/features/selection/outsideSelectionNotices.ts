import type { NoticeFamily } from '../notifications';

type OutsideSelectionNoticeContext = {
  /** Strokes that missed the selection; see `createSelectionGuard`. */
  selectionGuard: { missed: () => number | undefined; dismiss: () => void };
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
