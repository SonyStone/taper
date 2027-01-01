import { boardPress } from './boardView/boardPress';
import styles from './FloatingGrip.module.css';

/**
 * The thin strip that a panel is moved by, with dots on it, as a line is what stretches. Under a seam of a column it keeps to
 * its dots, and the seam has the rest. Board-owned dragging applies the same tap threshold in Live and Edit.
 */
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
      style={props.docked && props.under ? { ...props.style, width: `${dotsWidth}px` } : props.style}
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

/** How wide, in CSS pixels, the dots of a grip under a seam take a press. */
const dotsWidth = 52;
