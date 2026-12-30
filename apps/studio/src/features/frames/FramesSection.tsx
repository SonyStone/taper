import { createEffect, createSignal, For, Show, untrack } from 'solid-js';
import styles from './Frames.module.css';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import type { Frame } from './createFrames';

/**
 * The frame chooser: the canvas outside of frames or one frame, and for the chosen frame its name and actions: show it,
 * change its rectangle, hide or show what lies outside of it, export it as a PNG at 100% or a layered PSD, copy a link
 * that opens it, and take it apart. With `Several` some frames are ticked, for the same with all of them. A new frame goes around the lasso selection, or else covers the view.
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
  onGoTo: (...ids: string[]) => void;
  /** Exports the frame as a flattened PNG or a layered PSD. */
  onExport: (frame: Frame, format: 'png' | 'psd') => void;
  /** Copies a link to the frame; resolves whether it was copied. */
  onCopyLink: (id: string) => Promise<boolean>;
  onRemove: (id: string) => void;
  /** The frames that are ticked. */
  chosen: readonly Frame[];
  onChoose: (ids: readonly string[]) => void;
  onAdjustAll: (ids: readonly string[]) => void;
  /** Puts them in rows, so many pixels apart. */
  onArrange: (ids: readonly string[], gap: number) => void;
  onClipAll: (ids: readonly string[], clips: boolean) => void;
  onRemoveAll: (ids: readonly string[]) => void;
  /** Exports them as one PSD with an artboard for each. */
  onExportArtboards: (ids: readonly string[]) => void;
}) {
  const [several, setSeveral] = createSignal(() => untrack(() => props.chosen.length > 0));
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
        <Show when={props.frames.length > 1}>
          <button
            title="Move, clip, export or remove several frames together"
            aria-pressed={several() ? 'true' : 'false'}
            onClick={() => {
              if (several()) {
                props.onChoose([]);
              }

              setSeveral(!several());
            }}
          >
            Several
          </button>
        </Show>
      </div>
      <Show when={several() && props.frames.length > 1}>
        <SeveralFrames {...props} />
      </Show>
      <Show when={!several() || props.frames.length < 2 ? props.active : undefined} keyed>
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

/** The frames to tick, topmost first, and what can be done with those that are. */
function SeveralFrames(props: Pick<Parameters<typeof FramesSection>[0],
  'frames' | 'chosen' | 'disabled' | 'onChoose' | 'onGoTo' | 'onAdjustAll' | 'onArrange' | 'onClipAll' | 'onExport' | 'onExportArtboards' | 'onRemoveAll'
>) {
  const [gap, setGap] = createSignal(100);
  const ids = () => props.chosen.map(({ id }) => id);
  const clipped = () => props.chosen.length > 0 && props.chosen.every(({ clips }) => clips);
  return (
    <>
      <div class={styles.several} role="group" aria-label="Frames to change together">
        <label>
          <input
            type="checkbox"
            checked={props.chosen.length === props.frames.length}
            onChange={(event) => props.onChoose(event.currentTarget.checked ? props.frames.map(({ id }) => id) : [])}
          />
          All frames
        </label>
        <For each={props.frames.toReversed()}>
          {(frame) => (
            <label>
              <input
                type="checkbox"
                checked={ids().includes(frame.id)}
                onChange={(event) => props.onChoose(event.currentTarget.checked ? [...ids(), frame.id] : ids().filter((id) => id !== frame.id))}
              />
              {frame.name}
            </label>
          )}
        </For>
      </div>
      <Show when={props.chosen.length}>
        <div class={styles.row}>
          <button aria-label="Show the frames" title="Show all of these frames" onClick={() => props.onGoTo(...ids())}>
            Show
          </button>
          <button
            aria-label="Move the frames"
            title="Move these frames with their layers on the canvas"
            disabled={props.disabled}
            onClick={() => props.onAdjustAll(ids())}
          >
            Move
          </button>
          <button
            aria-label="Clip to the frames"
            title="Hide what the layers of these frames have outside of them; nothing is lost"
            aria-pressed={clipped() ? 'true' : 'false'}
            disabled={props.disabled}
            onClick={() => props.onClipAll(ids(), !clipped())}
          >
            Clip
          </button>
          <button aria-label="Export the frames as PNG" title="Export each of these frames as a PNG at 100%" onClick={() => props.chosen.forEach((frame) => props.onExport(frame, 'png'))}>
            PNG
          </button>
          <button aria-label="Export the frames as PSD" title="Export these frames with their layers as the artboards of one Photoshop document" onClick={() => props.onExportArtboards(ids())}>
            PSD
          </button>
          <button aria-label="Remove the frames" title="Remove these frames; their layers stay" disabled={props.disabled} onClick={() => props.onRemoveAll(ids())}>
            Remove
          </button>
        </div>
        <Show when={props.chosen.length > 1}>
          <div class={styles.row}>
            <button
              aria-label="Arrange the frames in rows"
              title="Put these frames with their layers in rows, in the order they were made"
              disabled={props.disabled}
              onClick={() => props.onArrange(ids(), gap())}
            >
              In rows
            </button>
            <label class={styles.gap} title="Gap between the frames, in pixels of the drawing">
              <span>Gap</span>
              <ScrubNumber label="Gap between frames" min={0} max={2000} unit="px" value={gap()} onChange={setGap} />
            </label>
          </div>
        </Show>
      </Show>
    </>
  );
}
