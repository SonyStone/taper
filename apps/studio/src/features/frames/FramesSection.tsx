import { createEffect, createSignal, For, Show } from 'solid-js';
import styles from './Frames.module.css';
import type { Frame } from './createFrames';

/**
 * The frame chooser: the canvas outside of frames or one frame, and for the chosen frame its name and actions: show it,
 * change its rectangle, hide or show what lies outside of it, export it as a PNG at 100% or a layered PSD, copy a link
 * that opens it, and take it apart. A new frame goes around the lasso selection, or else covers the view.
 */
export function FramesSection(props: {
  frames: readonly Frame[];
  active: Frame | undefined;
  disabled: boolean;
  onActivate: (id: string | undefined) => void;
  onAdd: () => void;
  onRename: (id: string, name: string) => void;
  /** Whether the active frame shows handles on the canvas for changing its rectangle. */
  adjusting: boolean;
  onAdjust: (adjusting: boolean) => void;
  /** Hides or shows what the frame's layers have outside of it. */
  onClip: (id: string, clips: boolean) => void;
  onGoTo: (id: string) => void;
  /** Exports the frame as a flattened PNG or a layered PSD. */
  onExport: (frame: Frame, format: 'png' | 'psd') => void;
  /** Copies a link to the frame; resolves whether it was copied. */
  onCopyLink: (id: string) => Promise<boolean>;
  onRemove: (id: string) => void;
}) {
  const [copied, setCopied] = createSignal(false);
  const [chooser, setChooser] = createSignal<HTMLSelectElement>();
  // A `value` binding would run before a new frame's option exists, and the select would fall back to its first one.
  createEffect(
    () => ({ select: chooser(), active: props.active?.id ?? '', frames: props.frames }),
    ({ select, active }) => {
      if (select) {
        select.value = active;
      }
    }
  );

  return (
    <section class={styles.frames} aria-label="Frames">
      <div class={styles.row}>
        <label class={styles.choice}>
          <span>Frame</span>
          <select
            ref={setChooser}
            disabled={props.disabled}
            onChange={(event) => {
              const id = event.currentTarget.value || undefined;
              props.onActivate(id);
              if (id) {
                props.onGoTo(id);
              }
            }}
          >
            <option value="">Outside of frames</option>
            <For each={props.frames}>{(frame) => <option value={frame.id}>{frame.name}</option>}</For>
          </select>
        </label>
        <button
          title="Add a frame around the lasso selection, or else covering the view"
          disabled={props.disabled}
          onClick={() => props.onAdd()}
        >
          New frame
        </button>
      </div>
      <Show when={props.active} keyed>
        {(frame) => (
          <div class={styles.row}>
            <input
              class={styles.name}
              aria-label="Frame name"
              maxlength={64}
              value={frame.name}
              disabled={props.disabled}
              onChange={(event) => props.onRename(frame.id, event.currentTarget.value)}
            />
            <button aria-label="Show frame" title="Show the whole frame" onClick={() => props.onGoTo(frame.id)}>
              Show
            </button>
            <button
              aria-label="Adjust frame"
              title="Move the frame with its layers, or change its size with handles on the canvas"
              aria-pressed={props.adjusting ? 'true' : 'false'}
              disabled={props.disabled}
              onClick={() => props.onAdjust(!props.adjusting)}
            >
              Adjust
            </button>
            <button
              aria-label="Clip to frame"
              title="Hide what the frame's layers have outside of it; nothing is lost"
              aria-pressed={frame.clips ? 'true' : 'false'}
              disabled={props.disabled}
              onClick={() => props.onClip(frame.id, !frame.clips)}
            >
              Clip
            </button>
            <button
              aria-label="Export frame as PNG"
              title="Export the frame as a PNG at 100%"
              onClick={() => props.onExport(frame, 'png')}
            >
              PNG
            </button>
            <button
              aria-label="Export frame as PSD"
              title="Export the frame's layers as a Photoshop document"
              onClick={() => props.onExport(frame, 'psd')}
            >
              PSD
            </button>
            <button
              aria-label="Copy frame link"
              title="Copy a link that opens this frame on this device"
              onClick={() => void props.onCopyLink(frame.id).then(setCopied)}
              onBlur={() => setCopied(false)}
            >
              {copied() ? 'Copied' : 'Link'}
            </button>
            <button
              aria-label="Remove frame"
              title="Remove the frame; its layers stay"
              disabled={props.disabled}
              onClick={() => props.onRemove(frame.id)}
            >
              Remove
            </button>
          </div>
        )}
      </Show>
    </section>
  );
}
