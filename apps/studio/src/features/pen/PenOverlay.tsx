import type { DrawMarks } from '../canvas-marks';
import type { PenView } from './createPen';
import { penMarks } from './penMarks';

/** Has the canvas show the pen's work; it renders nothing itself. */
export function PenOverlay(props: {
  view: PenView | undefined;
  /** CSS pixels a document pixel takes. */
  scale: number;
  draw: DrawMarks;
}) {
  props.draw('pen', () => (props.view ? penMarks(props.view, props.scale) : []));
  return null;
}
