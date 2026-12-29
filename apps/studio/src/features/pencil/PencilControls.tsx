import { maxStabilizerLevel } from '@taperpaint/core/strokeSettings';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import styles from './PencilControls.module.css';

/** The pencil's part of the bar of shapes: whether a drag cuts lines, and how calm a drawn one gets. */
export function PencilControls(props: {
  cuts: boolean;
  smoothing: number;
  onCuts: (on: boolean) => void;
  onSmoothing: (level: number) => void;
}) {
  return (
    <>
      <button
        type="button"
        aria-label="Cut lines"
        title="Cut lines: sweep over a tail or tap it, and it goes as far as the next crossing · Shift"
        aria-pressed={props.cuts ? 'true' : 'false'}
        onClick={() => props.onCuts(!props.cuts)}
      >
        <SketchIcon name="cut" size={20} />
      </button>
      <span class={styles.level} title="Smoothing: a calmer line with fewer points">
        <SketchIcon name="smoothing" size={16} />
        <ScrubNumber label="Smoothing" min={0} max={maxStabilizerLevel} value={props.smoothing} onChange={(level) => props.onSmoothing(level)} />
      </span>
    </>
  );
}
