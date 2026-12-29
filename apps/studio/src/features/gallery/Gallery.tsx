import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, createUniqueId, For, onCleanup, Show, untrack } from 'solid-js';
import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import { untitled } from './createGallery';
import styles from './Gallery.module.css';
import type { GalleryEntry } from './galleryIndex';

/**
 * The drawings of this device as cards of one size, the one changed last first, after a card that starts a new one. A press on a
 * picture opens the drawing. The button beside a name shows what else can be done with it: rename, duplicate and,
 * after another press, delete. The cards lie sunk in the panel and scroll there, in the room the host gives.
 */
export function GalleryPage(props: {
  drawings: readonly GalleryEntry[];
  /** The open drawing. */
  currentId: string | undefined;
  /** Why the last command failed, until the host takes it away. */
  error?: string;
  onOpen: (id: string) => void;
  onNew: () => void;
  onRename: (id: string, name: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  /** The drawing whose commands show. */
  const [managed, setManaged] = createSignal<string>();

  return (
    <div class={styles.gallery}>
      <Show when={props.error}>
        <p class={styles.error} role="alert">
          {props.error}
        </p>
      </Show>
      <ul class={styles.cards}>
        <li class={styles.card}>
          <button type="button" class={styles.new} onClick={() => props.onNew()}>
            <span class={styles.sign}>
              <SketchIcon name="plus" size={28} />
            </span>
            <span class={styles.label}>New drawing</span>
          </button>
        </li>
        <For each={props.drawings} keyed={(drawing) => drawing.id}>
          {(drawing) => (
            <Card
              drawing={drawing()}
              open={drawing().id === props.currentId}
              managed={drawing().id === managed()}
              onManage={(shown) => setManaged(shown ? drawing().id : undefined)}
              onOpen={() => props.onOpen(drawing().id)}
              onRename={(name) => props.onRename(drawing().id, name)}
              onDuplicate={() => props.onDuplicate(drawing().id)}
              onDelete={() => props.onDelete(drawing().id)}
            />
          )}
        </For>
      </ul>
    </div>
  );
}

function Card(props: {
  drawing: GalleryEntry;
  open: boolean;
  managed: boolean;
  onManage: (shown: boolean) => void;
  onOpen: () => void;
  onRename: (name: string) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const id = createUniqueId();
  // The list changes in other tabs too, which must not take a question or a half-typed name away.
  const managed = createMemo(() => props.managed);
  /** What the card asks for in place of its commands; its commands come back with the next time they are shown. */
  const [asking, setAsking] = createSignal<'name' | 'delete' | undefined>(() => {
    managed();
    return undefined;
  });
  const name = () => props.drawing.name ?? untitled;
  const picture = createMemo(() => props.drawing.picture);
  const source = createMemo(() => {
    const blob = picture();
    if (!blob) {
      return undefined;
    }

    const url = URL.createObjectURL(blob);
    onCleanup(() => URL.revokeObjectURL(url));
    return url;
  });

  return (
    <li class={styles.card} data-current={props.open ? '' : undefined}>
      <button
        type="button"
        class={styles.picture}
        aria-label={`Open ${name()}`}
        aria-describedby={id}
        aria-current={props.open ? 'true' : undefined}
        onClick={() => props.onOpen()}
      >
        <Show when={source()}>{(src) => <img src={src()} alt="" draggable={false} />}</Show>
      </button>
      <Show
        when={asking() === 'name'}
        fallback={
          <div class={styles.caption}>
            <strong title={name()}>{name()}</strong>
            <span id={id}>{props.open ? 'Open now' : changed(props.drawing.modified)}</span>
            <Command
              icon="more"
              label={`More about ${name()}`}
              on={props.managed}
              onPress={() => props.onManage(!props.managed)}
            />
          </div>
        }
      >
        <input
          ref={focusField}
          class={styles.name}
          aria-label="Drawing name"
          maxlength={80}
          // Only what the field starts with: a new picture or date of the drawing would write it over what is typed.
          value={untrack(() => props.drawing.name ?? '')}
          placeholder={untitled}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.currentTarget.blur();
            } else if (event.key === 'Escape') {
              // Gives the name up without closing the panel.
              event.stopPropagation();
              event.preventDefault();
              event.currentTarget.value = props.drawing.name ?? '';
              event.currentTarget.blur();
            }
          }}
          onBlur={(event) => {
            const next = event.currentTarget.value;
            if (next.trim() !== (props.drawing.name ?? '')) {
              props.onRename(next);
            }

            props.onManage(false);
          }}
        />
      </Show>
      <Show when={props.managed && asking() === undefined}>
        <div class={styles.commands} role="group" aria-label={`Commands for ${name()}`}>
          <Command icon="rename" label="Rename" onPress={() => setAsking('name')} />
          <Command
            icon="copy"
            label="Duplicate"
            onPress={() => {
              props.onDuplicate();
              props.onManage(false);
            }}
          />
          <Command icon="trash" label="Delete" onPress={() => setAsking('delete')} />
        </div>
      </Show>
      <Show when={props.managed && asking() === 'delete'}>
        <div class={styles.question} role="group" aria-label={`Delete ${name()}?`}>
          <span>Delete for good?</span>
          <button type="button" onClick={() => props.onManage(false)}>
            Keep
          </button>
          <button type="button" class={styles.delete} onClick={() => props.onDelete()}>
            Delete
          </button>
        </div>
      </Show>
    </li>
  );
}

function Command(props: { icon: SketchIconName; label: string; on?: boolean; onPress: () => void }): JSX.Element {
  return (
    <button
      type="button"
      class={styles.command}
      aria-label={props.label}
      title={props.label}
      aria-pressed={props.on === undefined ? undefined : props.on ? 'true' : 'false'}
      onClick={() => props.onPress()}
    >
      <SketchIcon name={props.icon} size={18} />
    </button>
  );
}

function focusField(field: HTMLInputElement) {
  // The field is in the page only after its ref ran.
  queueMicrotask(() => {
    field.focus();
    field.select();
  });
}

/** When a drawing changed, as its card says it: how long ago within a week, else the date. */
export function changed(time: number, now = Date.now()) {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) {
    return 'Just now';
  }

  const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (minutes < 60) {
    return relative.format(-minutes, 'minute');
  }

  if (minutes < 24 * 60) {
    return relative.format(-Math.floor(minutes / 60), 'hour');
  }

  const days = Math.floor(minutes / (24 * 60));
  return days < 7
    ? relative.format(-days, 'day')
    : new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(time);
}
