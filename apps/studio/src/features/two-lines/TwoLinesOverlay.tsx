import type { CanvasMark } from '@taperpaint/core/canvasMarks';
import { flat, handles, heldOutline, markAccent, markSnap, type DrawMarks } from '../canvas-marks';
import type { TwoLinesView } from './createTwoLines';

/** Has the canvas show the two lines that shapes are put in place by; it renders nothing itself. */
export function TwoLinesOverlay(props: { view: TwoLinesView | undefined; draw: DrawMarks }) {
  props.draw('two-lines', () => (props.view ? lineMarks(props.view) : []));
  return null;
}

/** The first line, dashed once the second is drawn, that one, and a circle around the ends that lie on an outline. */
function lineMarks({ first, second, snaps }: TwoLinesView): CanvasMark[] {
  return [
    ...(first && second ? [{ kind: 'line', points: flat(first), color: markAccent, width: 1.25, dash: [5, 4] } as const] : first ? heldOutline(first, false) : []),
    ...(second ? heldOutline(second, false) : []),
    ...[first, second].flatMap((line) => (line ? [handles([line[0]], { shape: 'circle', size: 13 }), handles([line[1]], { shape: 'triangle', size: 13 })] : [])),
    ...(snaps.length ? [{ kind: 'points', points: flat(snaps), shape: 'circle', size: 24, color: markSnap, width: 2 } as const] : [])
  ];
}
