import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import { reaches } from '../shapes';
import styles from './ReshapeControls.module.css';

/** The reshaping part of the bar of shapes: how much around a press goes along. */
export function ReshapeControls(props: { reach: number; onReach: (reach: number) => void }) {
  return (
    <span class={styles.reach} title="Size of the push: how far around the press the outline goes along">
      <SketchIcon name="reach" size={18} />
      <ScrubNumber label="Size of the push" min={reaches.min} max={reaches.max} scale="log" unit="px" value={props.reach} onChange={(reach) => props.onReach(reach)} />
    </span>
  );
}
