import { createSignal, Show } from 'solid-js';
import type { InputRecorder } from './createInputRecorder';
import styles from './RecordingControls.module.css';

/** How long the recording runs, and Stop. Marked `data-input-recorder`, so its own input is not recorded. */
export function RecordingTime(props: { recorder: InputRecorder }) {
  return (
    <div class={styles.time} data-input-recorder>
      <span>{clock(props.recorder.elapsed())}</span>
      <button type="button" onClick={() => props.recorder.stop()}>Stop</button>
    </div>
  );
}

/** What to write about a stopped recording before it is saved, or thrown away. */
export function RecordingReview(props: { recorder: InputRecorder }) {
  const [note, setNote] = createSignal('');
  const saving = () => props.recorder.status() === 'saving';

  return (
    <form
      class={styles.review}
      data-input-recorder
      onSubmit={(event) => {
        event.preventDefault();
        void props.recorder.save(note());
      }}
    >
      <textarea
        rows={3}
        autofocus
        aria-label="What happened?"
        placeholder="Expected … but …"
        value={note()}
        onInput={(event) => setNote(event.currentTarget.value)}
      />
      <Show when={props.recorder.failure()}>{(failure) => <p role="alert">{failure()}</p>}</Show>
      <div class={styles.actions}>
        <button type="button" disabled={saving()} onClick={() => props.recorder.discard()}>
          Discard
        </button>
        <button type="submit" data-primary disabled={saving()}>
          {saving() ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  );
}

/** Formats whole seconds as `m:ss`. */
function clock(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
