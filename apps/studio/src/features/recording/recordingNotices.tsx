import type { NoticeFamily } from '../notifications';
import type { InputRecorder } from './createInputRecorder';
import { RecordingReview, RecordingTime } from './RecordingControls';

type RecordingNoticeContext = { recorder: InputRecorder };

/** An input recording: how long it runs, with Stop, then what is written about it, then where it was saved. */
export const recordingNotices: NoticeFamily<RecordingNoticeContext> = {
  now({ recorder }) {
    const card = { id: 'recording', kind: 'state', icon: 'record' } as const;
    if (recorder.status() === 'recording') {
      return { ...card, tone: 'bad', text: 'Recording input', body: bodyOf(recorder).time };
    }

    if (recorder.status() !== 'idle') {
      return { ...card, text: 'What happened?', body: bodyOf(recorder).review };
    }

    const directory = recorder.saved();
    return directory === undefined ? undefined : {
      id: 'recording-saved', kind: 'brief', concludes: 'recording', text: `Saved to ${directory}`, onDismiss: recorder.acknowledge
    };
  }
};

/** The same functions for each recorder, so that its controls stay as they are while the notice changes. */
function bodyOf(recorder: InputRecorder) {
  const known = bodies.get(recorder) ?? {
    time: () => <RecordingTime recorder={recorder} />,
    review: () => <RecordingReview recorder={recorder} />
  };
  bodies.set(recorder, known);
  return known;
}

const bodies = new WeakMap<InputRecorder, { time: () => ReturnType<typeof RecordingTime>; review: () => ReturnType<typeof RecordingReview> }>();
