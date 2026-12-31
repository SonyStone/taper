import type { NoticeFamily } from '../notifications';

type FreshTabNoticeContext = {
  freshTab: { offered: () => boolean; blocked: () => boolean; move: () => void; dismiss: () => void };
};

/**
 * Stands once Chrome stops seeing the pen above the screen, with the one button that fixes it by continuing in a new
 * tab. Testers did not read a sentence, so the words are few; the full story is the button's tooltip. Moving by itself
 * from now on is a pen setting, not offered here. See `createFreshTab`.
 */
export const freshTabNotices: NoticeFamily<FreshTabNoticeContext> = {
  now: ({ freshTab }) => freshTab.offered() ? {
    id: 'pen-hover', kind: 'state', tone: 'care', icon: 'penLost', text: 'Pen hover lost', closable: true, onDismiss: freshTab.dismiss,
    actions: [{
      label: 'Fix pen',
      primary: true,
      title: freshTab.blocked()
        ? 'Chrome did not open the new tab by itself: tap to continue in a new tab.'
        : 'Chrome stopped seeing the pen above the screen, so the palm is not ignored. A new tab sees it again; the drawing and its undo go along.',
      run: freshTab.move
    }]
  } : undefined
};
