import { maxStabilizerLevel } from '@taperpaint/core/strokeSettings';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import styles from './PencilControls.module.css';

/** The pencil's part of the bar of shapes: whether a drag cuts lines, and how calm a drawn one gets. */
export function PencilControls(props: {
  cuts: boolean;
  smoothing: number;
  /** Whether a pen makes the line wider by pressing more. */
  pressure: boolean;
  onPressure: (on: boolean) => void;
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
      <button
        type="button"
        aria-label="Width from pressure"
        title="Width from pressure: a pen that presses more makes the line wider"
        aria-pressed={props.pressure ? 'true' : 'false'}
        onClick={() => props.onPressure(!props.pressure)}
      >
        <SketchIcon name="pressure" size={20} />
      </button>
      <span class={styles.level} title="Smoothing: a calmer line with fewer points">
        <SketchIcon name="smoothing" size={16} />
        <ScrubNumber label="Smoothing" min={0} max={maxStabilizerLevel} value={props.smoothing} onChange={(level) => props.onSmoothing(level)} />
      </span>
    </>
  );
}
