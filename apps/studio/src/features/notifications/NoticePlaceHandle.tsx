import { createSignal, untrack } from 'solid-js';
import { followPointer } from '../../shared/ui/followPointer';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import { anchorOf, placeAt, type NoticePlace } from './arrangeCards';
import styles from './Notifications.module.css';

/** Stands where the notifications come up, and moves that place by a drag or the arrow keys. */
export function NoticePlaceHandle(props: {
  place: NoticePlace;
  size: { width: number; height: number };
  /** The place while it is dragged. */
  onMove: (place: NoticePlace) => void;
  /** Where it was left. */
  onDone: (place: NoticePlace) => void;
}) {
  const [dragging, setDragging] = createSignal(false);
  const at = () => anchorOf(props.place, props.size);
  const moved = (dx: number, dy: number, from = untrack(at)) => placeAt({ left: from.left + dx, top: from.top + dy }, untrack(() => props.size));

  return (
    <button
      type="button"
      class={styles.handle}
      aria-label="Place of notifications"
      title="Drag to where notifications come up"
      data-dragging={dragging() ? '' : undefined}
      style={{ width: `${at().width}px`, transform: `translate(${at().left}px, ${at().top}px)` }}
      onPointerDown={(event) => {
        event.stopPropagation();
        const from = untrack(at);
        let next: NoticePlace | undefined;
        setDragging(true);
        followPointer(event, (dx, dy) => {
          next = moved(dx, dy, from);
          props.onMove(next);
        }, () => {
          setDragging(false);
          if (next) {
            props.onDone(next);
          }
        });
      }}
      onKeyDown={(event) => {
        const step = steps[event.key];
        if (step) {
          event.preventDefault();
          event.stopPropagation();
          props.onDone(moved(step[0] * keyStep, step[1] * keyStep));
        }
      }}
    >
      <SketchIcon name="grip" size={18} />
      <SketchIcon name="bell" size={18} />
      <span>Notifications</span>
    </button>
  );
}

const steps: Partial<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]
};

/** CSS pixels an arrow key moves the place by. */
const keyStep = 24;
