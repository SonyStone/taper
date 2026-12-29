import type { Point } from '@taperpaint/core/camera';
import type { CanvasMark } from '@taperpaint/core/canvasMarks';
import { flat, handles, markSnap, type DrawMarks } from '../canvas-marks';
import type { PencilView } from './createPencil';

/** Has the canvas show where the pencil goes on, closes and cuts; it renders nothing itself. */
export function PencilOverlay(props: { view: PencilView | undefined; draw: DrawMarks }) {
  props.draw('pencil', () => (props.view ? pencilMarks(props.view) : []));
  return null;
}

/** What the pencil shows over the drawing. */
export function pencilMarks({ ends, goesOn, closing, sweep }: PencilView): CanvasMark[] {
  return [
    ...(ends.length ? [handles(ends, { shape: 'circle', size: 9 })] : []),
    ...(goesOn ? named(goesOn, 'Go on with the line') : []),
    ...(closing ? named(closing, 'Close the line') : []),
    ...(sweep?.picked ?? []).flatMap((curves): CanvasMark[] =>
      [{ kind: 'curve', points: flat([curves[0]![0], ...curves.flatMap(([, ...points]) => points)]), color: markSnap, width: 3 }]),
    ...(sweep && sweep.way.length > 1 ? [{ kind: 'line', points: flat(sweep.way), dash: [5, 4], color: markSnap, width: 1.5 } satisfies CanvasMark] : [])
  ];
}

function named({ x, y }: Point, text: string): CanvasMark[] {
  return [
    { kind: 'points', points: [x, y], shape: 'circle', size: 24, color: markSnap, width: 2 },
    { kind: 'label', at: [x, y], text, offset: [18, -18], color: '#ffffff', box: markSnap, bold: true }
  ];
}
