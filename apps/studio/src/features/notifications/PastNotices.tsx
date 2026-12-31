import { For, Show } from 'solid-js';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import type { PastNotice } from './createNotifications';
import { iconOf, toneOf } from './NoticeCard';
import styles from './PastNotices.module.css';

/** What was told since the page opened, the latest first, for whoever missed it or wants to read it again. */
export function PastNotices(props: { past: readonly PastNotice[]; onForget: () => void }) {
  return (
    <Show when={props.past.length > 0} fallback={<p class={styles.empty}>Nothing yet. What Taper tells you while you draw is kept here until you close it.</p>}>
      <ol class={styles.list} aria-label="Past notifications">
        <For each={props.past} keyed={(notice) => notice.key}>
          {(notice) => (
            <li data-tone={toneOf(notice())}>
              <SketchIcon name={iconOf(notice())} size={18} />
              <div>
                <Show when={notice().title}>
                  <strong>{notice().title}</strong>
                </Show>
                <p>{notice().text}</p>
              </div>
              <time datetime={new Date(notice().at).toISOString()}>{timeOf(notice().at)}</time>
            </li>
          )}
        </For>
      </ol>
      <button type="button" class={styles.forget} onClick={() => props.onForget()}>
        Clear
      </button>
    </Show>
  );
}

function timeOf(at: number) {
  return new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}
