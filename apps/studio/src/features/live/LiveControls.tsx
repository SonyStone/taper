import { Show } from 'solid-js';
import { SettingsRow } from '../../shared/ui/SettingsList';
import type { LiveBroadcast } from './createLiveBroadcast';
import styles from './Live.module.css';

/**
 * Menu rows for drawing live: Go live, which opens a room; while live, how many watch, the link viewers open, Copy
 * watch link and Stop live. Lay it inside `SettingsRows` of role `menu`.
 */
export function LiveControls(props: { live: LiveBroadcast; link: (room: string) => string; ready: boolean }) {
  return (
    <Show
      when={props.live.session()}
      fallback={
        <SettingsRow
          id="go-live"
          role="menuitem"
          icon="share"
          label="Go live"
          title="Others watch you draw through a link"
          disabled={!props.ready}
          onSelect={() => props.live.start()}
        />
      }
    >
      {(session) => (
        <>
          <div class={styles.controls}>
            <p role="status">
              {props.live.status() === 'open'
                ? `Live · ${props.live.viewers()} watching`
                : (props.live.error() ?? 'Connecting to the live relay…')}
            </p>
            <input
              aria-label="Watch link"
              readonly
              value={props.link(session().room)}
              onFocus={(event) => event.currentTarget.select()}
            />
          </div>
          <SettingsRow
            id="copy-watch-link"
            role="menuitem"
            icon="copy"
            label="Copy watch link"
            onSelect={() => void navigator.clipboard?.writeText(props.link(session().room))}
          />
          <SettingsRow
            id="stop-live"
            role="menuitem"
            icon="close"
            label="Stop live"
            onSelect={() => props.live.stop()}
          />
        </>
      )}
    </Show>
  );
}

/** A badge over the canvas while live: the session's state and how many watch. `left` and `top` place it, in CSS pixels. */
export function LiveBadge(props: { live: LiveBroadcast; left: number; top: number }) {
  return (
    <Show when={props.live.session()}>
      <div class={styles.badge} role="status" style={{ left: `${props.left}px`, top: `${props.top}px` }}>
        <span class={styles.dot} data-live={props.live.status() === 'open' ? 'true' : 'false'} />
        <span>{props.live.status() === 'open' ? `Live · ${props.live.viewers()} watching` : 'Live · connecting…'}</span>
      </div>
    </Show>
  );
}
