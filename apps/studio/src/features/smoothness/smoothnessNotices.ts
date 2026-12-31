import type { NoticeFamily } from '../notifications';

/** That the moment the user marked is in the log, which nothing else shows. */
export const smoothnessNotices: NoticeFamily<unknown> = {
  after: ({ id, outcome }) =>
    id === 'smoothness.mark' && outcome.status === 'committed'
      ? { id: 'smoothness-marked', kind: 'brief', text: 'Noted in the smoothness log', about: id } : undefined
};
