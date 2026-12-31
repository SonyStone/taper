import type { LiveStatus } from '@taperpaint/live/client';
import type { NoticeFamily } from '../notifications';

type LiveNoticeContext = {
  live: {
    session: () => object | undefined;
    status: () => LiveStatus;
    viewers: () => number;
    /** Why the relay refused the room. */
    error: () => string | undefined;
    stopped: () => boolean;
    stop: () => void;
  };
};

/** Stands while others can watch the drawing, with how many do, and says how that ended. */
export const liveNotices: NoticeFamily<LiveNoticeContext> = {
  now({ live }) {
    if (live.session()) {
      const refused = live.error();
      return refused
        ? { id: 'live-refused', kind: 'error', concludes: 'live', title: 'Not live', text: refused, onDismiss: live.stop }
        : {
            id: 'live', kind: 'state', icon: 'live', tone: live.status() === 'open' ? 'bad' : 'plain',
            text: live.status() === 'open' ? `Live · ${live.viewers()} watching` : 'Live · connecting…'
          };
    }

    return live.stopped() ? { id: 'live-ended', kind: 'brief', tone: 'plain', icon: 'live', concludes: 'live', quiet: true, text: 'No longer live' } : undefined;
  }
};
