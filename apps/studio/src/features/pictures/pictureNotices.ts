import type { NoticeFamily } from '../notifications';

/** Copying a picture shows nothing of its own, whether a menu or the keyboard asked for it. */
export const pictureNotices: NoticeFamily<unknown> = {
  after: ({ id, outcome }) =>
    id === 'file.copyPicture' && outcome.status === 'committed'
      ? { id: 'picture-copied', kind: 'brief', icon: 'copy', text: 'Picture copied', about: id } : undefined
};
