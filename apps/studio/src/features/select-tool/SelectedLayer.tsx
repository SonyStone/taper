import { heldOutline, type DrawMarks } from '../canvas-marks';
import type { SelectTool } from './createSelectTool';

/** Has the canvas show the box around the layers that are held; it renders nothing itself. */
export function SelectedLayer(props: { tool: Pick<SelectTool, 'outline'>; draw: DrawMarks }) {
  props.draw('selected-layer', () => {
    const bounds = props.tool.outline();
    if (!bounds) {
      return [];
    }

    const { left, top, right, bottom } = bounds;
    return heldOutline([{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]);
  });
  return null;
}
