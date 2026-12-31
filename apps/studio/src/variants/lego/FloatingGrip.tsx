import { boardPress } from './boardView/boardPress';
import styles from './FloatingGrip.module.css';

/** A thin rim grip. Board-owned dragging applies the same tap threshold in Live and Edit. */
export function FloatingGrip(props: {
  style: Record<string, string>;
  /** Something lies right over the panel, whose presses the grip must leave to it. */
  under?: boolean;
  /** It holds a section of a column, which has edges of its own beside and over it. */
  docked?: boolean;
  /** Starts a panel drag; the grip consumes presses before they reach the canvas. */
  onDrag: (event: PointerEvent) => void;
}) {
  return (
    <div
      class={styles.grip}
      style={props.style}
      data-floating-grip
      data-under={props.under ? '' : undefined}
      data-docked={props.docked ? '' : undefined}
      aria-label="Move floating panel"
      {...boardPress((event) => props.onDrag(event))}
    >
      <span />
    </div>
  );
}
