import type { ViewSize } from '@taperpaint/core/camera';
import { FloatingBar, FloatingBarSeparator } from '../../shared/ui/FloatingBar';
import { placeAtBottom } from '../../shared/ui/placeBeside';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import type { TwoLinesView } from './createTwoLines';
import styles from './TwoLinesBar.module.css';

/** The bar while shapes are put in place by two lines, in place of that of the shape tool: which line is next, and whether they may grow. */
export function TwoLinesBar(props: {
  ref?: (element: HTMLDivElement) => void;
  view: TwoLinesView;
  /** The part of the canvas free of the board, in CSS pixels. */
  area: ViewSize & { left: number };
  onKeepsSize: (on: boolean) => void;
  onDrop: () => void;
}) {
  return (
    <FloatingBar ref={props.ref} label="Place by two lines" placement={placeAtBottom(props.area)}>
      <span class={styles.note} role="status">{props.view.places ? 'Now draw where that line goes' : 'Draw a line on the shape'}</span>
      <button
        type="button"
        aria-label="Keep the size"
        title="Keep the size: only move and turn, however long the second line is"
        aria-pressed={props.view.keepsSize ? 'true' : 'false'}
        onClick={() => props.onKeepsSize(!props.view.keepsSize)}
      >
        <SketchIcon name="proportions" size={20} />
      </button>
      <FloatingBarSeparator />
      <button type="button" aria-label="Leave the shape where it is" title="Leave the shape where it is · Esc" onClick={() => props.onDrop()}>
        <SketchIcon name="close" size={20} />
      </button>
    </FloatingBar>
  );
}
