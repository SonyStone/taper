import type { CanvasMark } from '@taperpaint/core/canvasMarks';
import { flat, markAccent, markEdge, markSnap, type DrawMarks } from '../canvas-marks';
import type { AreasView } from './createAreas';

/** Has the canvas show the areas that a press would take, or takes; it renders nothing itself. */
export function AreasOverlay(props: { view: AreasView | undefined; draw: DrawMarks }) {
  props.draw('areas', () => (props.view ? areaMarks(props.view) : []));
  return null;
}

export function areaMarks({ use, outline }: AreasView): CanvasMark[] {
  return outline.flatMap(({ start, curves }): CanvasMark[] => {
    const line = { kind: 'curve', points: flat([start, ...curves.flat()]), closed: true } as const;
    return [{ ...line, color: markEdge, width: 5 }, { ...line, color: use === 'cut' ? markSnap : markAccent, width: 2.5 }];
  });
}
