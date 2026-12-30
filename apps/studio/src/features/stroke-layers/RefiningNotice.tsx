import { createEffect, createMemo, createSignal, Show } from 'solid-js';
import { floatingBarPrimary, NoticeBar } from '../../shared/ui/FloatingBar';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import styles from './RefiningNotice.module.css';

/**
 * Says over the bottom of the canvas that changed strokes show only roughly so far, how far painting them in full is, and
 * offers to take the change back, which waits for nothing. Most changes are painted before anyone could read that, so it
 * comes up only for one that takes longer.
 */
export function RefiningNotice(props: {
  /** How many steps are left, of how many; undefined while nothing is rough. */
  refining: { left: number; most: number } | undefined;
  /** Horizontal canvas space between the docked panels. */
  area?: { left: number; width: number };
  canUndo: boolean;
  onUndo: () => void;
}) {
  const [slow, setSlow] = createSignal(false, { ownedWrite: true });
  const rough = createMemo(() => !!props.refining);
  createEffect(rough, (rough) => {
    if (!rough) {
      setSlow(false);
      return;
    }

    const timer = setTimeout(() => setSlow(true), readableMs);
    return () => clearTimeout(timer);
  });
  return (
    <Show when={slow() && props.refining}>
      {(refining) => (
        <div class={styles.place} style={{ left: `${props.area?.left ?? 0}px`, width: props.area ? `${props.area.width}px` : '100%' }}>
          <NoticeBar label="Strokes in progress">
            <span>
              <SketchIcon name="strokes" size={18} />
            </span>
            <span role="status">
              Finishing strokes: {refining().most - refining().left} of {refining().most}
            </span>
            <progress class={styles.progress} aria-label="Strokes finished" max={refining().most} value={refining().most - refining().left} />
            <Show when={props.canUndo}>
              <button class={floatingBarPrimary} onClick={() => props.onUndo()}>
                Undo
              </button>
            </Show>
          </NoticeBar>
        </div>
      )}
    </Show>
  );
}

/** What goes by faster than this would only flicker. */
const readableMs = 500;
