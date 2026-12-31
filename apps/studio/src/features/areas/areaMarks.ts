import type { CanvasMark } from '@taperpaint/core/canvasMarks';
import { flat, markAccent, markEdge, markSnap } from '../canvas-marks';
import type { AreasView } from './createAreas';

export function areaMarks({ use, outline }: AreasView): CanvasMark[] {
  return outline.flatMap(({ start, curves }): CanvasMark[] => {
    const line = { kind: 'curve', points: flat([start, ...curves.flat()]), closed: true } as const;
    return [{ ...line, color: markEdge, width: 5 }, { ...line, color: use === 'cut' ? markSnap : markAccent, width: 2.5 }];
  });
}
