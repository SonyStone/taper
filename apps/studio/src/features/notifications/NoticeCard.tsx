import { createResizeObserver } from '@solid-primitives/resize-observer';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import type { Pose } from './arrangeCards';
import type { NoticeEntry } from './createNotifications';
import { goesWithAnswer, type Notice, type NoticeAction, type NoticeKind, type NoticeTone } from './notice';
import styles from './Notifications.module.css';

/** One notification, whatever its kind; the same card goes on as its notice changes. */
export function NoticeCard(props: {
  entry: NoticeEntry;
  /** Where it lies; without one it stays where it was, as while it leaves. */
  pose: Pose | undefined;
  leaving: boolean;
  /** Whether the time it is shown for is running. */
  flowing: boolean;
  /** How many more are in its stack. */
  others: number;
  expanded: boolean;
  onExpand: () => void;
  onHeight: (height: number) => void;
  onAct: (action: NoticeAction) => void;
  onDismiss: () => void;
  /** It has left the screen. */
  onGone: () => void;
}) {
  const [card, setCard] = createSignal<HTMLElement>();
  const [content, setContent] = createSignal<HTMLElement>();
  const notice = () => props.entry.notice;
  const pose = createMemo<Pose | undefined>((before) => props.pose ?? before);
  const decides = () => notice().kind === 'decision';
  /** Cannot be read or pressed: it leaves, or others lie over it. */
  const away = () => props.leaving || !!pose()?.behind || !!pose()?.hidden;

  createResizeObserver(content, (_size, element) => props.onHeight((element as HTMLElement).offsetHeight));

  const leaving = createMemo(() => props.leaving);
  createEffect(() => (leaving() ? card() : undefined), (element) => {
    if (element) {
      // The way out is a transition; there is none while the pen draws.
      void Promise.allSettled((element.getAnimations?.() ?? []).map(({ finished }) => finished)).then(() => props.onGone());
    }
  });

  /** The question on the screen, whose focus the keyboard keeps to until it is answered. */
  const asking = createMemo(() => (decides() && !away() ? card() : undefined));
  createEffect(asking, (element) => {
    if (element) {
      const before = document.activeElement;
      (element.querySelector<HTMLElement>('[data-primary]') ?? element).focus();
      return () => {
        if (before instanceof HTMLElement && before.isConnected) {
          before.focus();
        }
      };
    }
  });

  return (
    <div
      ref={setCard}
      class={styles.card}
      role={roles[notice().kind]}
      aria-label={notice().title}
      aria-modal={decides() ? 'true' : undefined}
      tabindex={decides() ? -1 : undefined}
      data-notice={notice().id}
      data-keeps-panel
      data-kind={notice().kind}
      data-tone={toneOf(notice())}
      data-behind={pose()?.behind ? '' : undefined}
      data-hidden={pose()?.hidden ? '' : undefined}
      data-leaving={props.leaving ? '' : undefined}
      data-up={pose()?.lift === 1 ? '' : undefined}
      style={{
        '--x': `${pose()?.x ?? 0}px`,
        '--y': `${pose()?.y ?? 0}px`,
        '--align': `${-100 * (pose()?.align ?? 0)}%`,
        '--lift': `${-100 * (pose()?.lift ?? 0)}%`,
        '--scale': `${pose()?.scale ?? 1}`,
        'z-index': `${pose()?.layer ?? 0}`,
        height: pose()?.height ? `${pose()!.height}px` : undefined
      }}
      onClick={() => pose()?.behind && props.onExpand()}
      onKeyDown={(event) => decides() && keepFocus(event)}
    >
      <div ref={setContent} class={styles.content} inert={away()}>
        <span class={styles.icon}>
          <SketchIcon name={iconOf(notice())} size={20} />
        </span>
        <div class={styles.main}>
          <div class={styles.words}>
            <Show when={notice().title}>
              <strong>{notice().title}</strong>
            </Show>
            <Show when={notice().text}>
              <p>{notice().text}</p>
            </Show>
            <Show when={notice().progress}>
              {(progress) => (
                <span class={styles.progress}>
                  <progress aria-label={notice().text} max={progress().of} value={progress().done} />
                  {progress().done} of {progress().of}
                </span>
              )}
            </Show>
          </div>
          <Show when={notice().body} keyed>
            {(body) => body()}
          </Show>
          <Show when={notice().actions?.length}>
            <div class={styles.actions} data-pen-buttons>
              <For each={notice().actions} keyed={(action) => action.label}>
                {(action) => (
                  <button
                    type="button"
                    data-primary={action().primary ? '' : undefined}
                    aria-label={action().icon ? action().label : undefined}
                    aria-pressed={action().pressed === undefined ? undefined : action().pressed ? 'true' : 'false'}
                    title={action().title ?? (action().icon ? action().label : undefined)}
                    disabled={action().disabled}
                    onClick={() => props.onAct(action())}
                  >
                    <Show when={action().icon} fallback={action().label}>
                      {(icon) => <SketchIcon name={icon()} size={20} />}
                    </Show>
                  </button>
                )}
              </For>
            </div>
          </Show>
        </div>
        <div class={styles.ends} data-pen-buttons>
          <Show when={pose()?.front && props.others > 0}>
            <button
              type="button"
              class={styles.count}
              aria-expanded={props.expanded ? 'true' : 'false'}
              aria-label={props.expanded ? 'Show the latest only' : `Show all ${props.others + 1} ${notice().kind === 'error' ? 'errors' : 'notifications'}`}
              onClick={() => props.onExpand()}
            >
              {props.others + 1}
              <SketchIcon name={props.expanded === !!pose()?.lift ? 'down' : 'up'} size={14} />
            </button>
          </Show>
          <Show when={notice().closable ?? goesWithAnswer(notice())}>
            <button type="button" aria-label="Close" onClick={() => props.onDismiss()}>
              <SketchIcon name="close" size={18} />
            </button>
          </Show>
        </div>
      </div>
      <Show when={props.entry.lasts !== undefined && props.entry.key} keyed>
        <span class={styles.left} style={{ 'animation-duration': `${props.entry.lasts}ms`, 'animation-play-state': props.flowing ? 'running' : 'paused' }} />
      </Show>
    </div>
  );
}

/** Keeps Tab inside the question, and the keys of the editor from working behind it. */
function keepFocus(event: KeyboardEvent & { currentTarget: HTMLElement }) {
  event.stopPropagation();
  if (event.key !== 'Tab') {
    return;
  }

  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  event.preventDefault();
  buttons[(index + (event.shiftKey ? buttons.length - 1 + (index < 0 ? 1 : 0) : 1)) % buttons.length]?.focus();
}

export function toneOf({ kind, tone }: Pick<Notice, 'kind' | 'tone'>): NoticeTone {
  return tone ?? tones[kind];
}

export function iconOf({ icon, ...notice }: Pick<Notice, 'kind' | 'tone' | 'icon'>): SketchIconName {
  return icon ?? icons[toneOf(notice)];
}

const roles = {
  brief: 'status', hint: 'status', state: 'status', error: 'alert', decision: 'alertdialog'
} as const satisfies Record<NoticeKind, string>;

const tones = { brief: 'good', hint: 'care', state: 'plain', error: 'bad', decision: 'care' } as const satisfies Record<NoticeKind, NoticeTone>;

const icons = { plain: 'info', good: 'check', care: 'info', bad: 'warning' } as const satisfies Record<NoticeTone, SketchIconName>;
