import type { NoticeFamily } from '../notifications';

type StorageNoticeContext = {
  engine: {
    storageLock: () => keyof typeof lockTexts | undefined;
    /** Tiles the drawing refers to that storage lost. */
    missingTiles: () => number;
  };
  /** Takes the drawing for this tab; the other one stops. */
  takeOver: () => unknown;
  /** Another drawing is a way out as well, where the host has several. */
  openGallery: (() => unknown) | undefined;
};

/**
 * One drawing is kept by one tab at a time, so that neither saves over the other or removes the other's tiles. This says
 * so while the drawing belongs to Paint in another tab: `busy` when this tab could not open it, `lost` when another tab
 * took it over and this one stopped saving, `moved` when this tab handed it to a new one, where the pen hovers again.
 * While Taper is `updating` there is nothing to choose: the page is about to reload.
 *
 * It also tells of tiles that could not be read from storage and show as empty.
 */
export const storageNotices: NoticeFamily<StorageNoticeContext> = {
  now({ engine, takeOver, openGallery }) {
    const lock = engine.storageLock();
    const count = engine.missingTiles();
    return [
      ...(count ? [{
        id: 'missing-tiles', kind: 'error', occasion: count,
        text: `${count === 1 ? 'A piece' : `${count} pieces`} of this drawing could not be read and ${count === 1 ? 'shows' : 'show'} as empty. This happens when a drawing is open in two tabs.`
      } as const] : []),
      ...(lock ? [{
        id: 'storage-lock', kind: 'decision', icon: 'lock', ...lockTexts[lock],
        actions: lock === 'updating' ? [] : [
          ...(openGallery ? [{ label: 'Gallery', run: () => void openGallery() }] : []),
          { label: 'Draw here', primary: true, run: () => void takeOver() }
        ]
      } as const] : [])
    ];
  }
};

/** What the notice says in each state. */
const lockTexts = {
  busy: {
    title: 'This drawing is open in another tab',
    text: 'Taper keeps a drawing in one tab at a time, so that neither tab saves over the other. Close the other tab, or draw here and the other tab stops.'
  },
  lost: {
    title: 'This drawing was opened in another tab',
    text: 'This tab stopped saving, so that it does not save over the other one. Draw here to take the drawing back; the other tab then stops.'
  },
  moved: {
    title: 'This drawing moved to a new tab',
    text: 'Chrome stopped seeing the pen above the screen in this tab, so Taper continues in a new one, with the undo history. This tab no longer saves; you can close it. Draw here to take the drawing back.'
  },
  updating: {
    title: 'Updating Taper',
    text: 'The drawing comes back in a moment, with its undo history.'
  }
};
