import type { DrawMarks } from '../canvas-marks';
import { warpMarks } from '../transform';
import type { BendView } from './createBend';

/** Has the canvas show the grid that bends shapes; it renders nothing itself. */
export function BendOverlay(props: { view: BendView | undefined; draw: DrawMarks }) {
  props.draw('bend', () => (props.view ? warpMarks(props.view.warp) : []));
  return null;
}
