import type { Rect } from './board';
import { boardPress } from './boardView/boardPress';
import { rectStyle } from './boardView/boardGeometry';
import dots from './Dots.module.css';
import styles from './FloatingGrip.module.css';
import { handleWidth } from './panelHeader';

/**
 * The thin strip that a panel is moved by, with dots on it, as a line is what stretches. Under a seam of a column it keeps to
 * its dots, and the seam has the rest. Board-owned dragging applies the same tap threshold in Live and Edit.
 */
export function FloatingGrip(props: {
  /** Where it lies in its panel. */
  rect: Rect;
  /** Something lies right over the panel, whose presses the grip must leave to it. */
  under?: boolean;
  /** It holds a section of a column, which has edges of its own beside and over it. */
  docked?: boolean;
  /** Starts a panel drag; the grip consumes presses before they reach the canvas. */
  onDrag: (event: PointerEvent) => void;
}) {
  const place = () => {
    const { rect } = props;
    const width = props.docked && props.under ? Math.min(rect.width, dotsReach) : rect.width;
    return { ...rect, left: rect.left + rect.width - width, width };
  };

  return (
    <div
      class={styles.grip}
      style={rectStyle(place())}
      data-floating-grip
      data-under={props.under ? '' : undefined}
      data-docked={props.docked ? '' : undefined}
      data-narrow={props.rect.width < 2 * handleWidth ? '' : undefined}
      aria-label="Move floating panel"
      {...boardPress((event) => props.onDrag(event))}
    >
      <span class={dots.dots} />
    </div>
  );
}

/** How wide, in CSS pixels, the dots of a grip under a seam take a press. */
const dotsReach = 52;
