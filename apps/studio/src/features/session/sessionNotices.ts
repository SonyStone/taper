import { folderAccessNotices } from '../drawing-folder';
import { freshTabNotices } from '../fresh-tab';
import { hiddenLayerNotices } from '../hidden-layer';
import { layerNotices } from '../layers';
import { liveNotices } from '../live';
import type { CommandOutcome, NoticeFamily, Notifications } from '../notifications';
import { pictureNotices } from '../pictures';
import { psdNotices } from '../psd';
import { recordingNotices } from '../recording';
import { outsideSelectionNotices } from '../selection';
import { contentsNotices } from '../smart-objects';
import { smoothnessNotices } from '../smoothness';
import { storageNotices } from '../storage-lock';
import { refiningNotices } from '../stroke-layers';
import { errorNotices } from './errorNotices';

/** What the features of an open drawing have to tell the user; each describes its notices in its own folder. */
const sessionNotices = [
  errorNotices,
  storageNotices,
  folderAccessNotices,
  contentsNotices,
  psdNotices,
  hiddenLayerNotices,
  outsideSelectionNotices,
  freshTabNotices,
  liveNotices,
  recordingNotices,
  refiningNotices,
  layerNotices,
  pictureNotices,
  smoothnessNotices
];

/** Tells what the features of an open drawing have to say, for as long as the calling owner lives. */
export function tellSessionNotices(
  notifications: Notifications,
  context: SessionNoticeContext,
  observe: (listener: (command: CommandOutcome) => void) => unknown
) {
  notifications.followFamilies<SessionNoticeContext>(sessionNotices, context, observe);
}

/** All that the families together read of the session. */
type SessionNoticeContext = ContextOf<(typeof sessionNotices)[number]>;

type ContextOf<Family> = (Family extends NoticeFamily<infer Context> ? (context: Context) => void : never) extends
  (context: infer All) => void ? All : never;
