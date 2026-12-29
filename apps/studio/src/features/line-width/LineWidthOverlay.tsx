import type { CanvasMark } from '@taperpaint/core/canvasMarks';
import { flat, markAccent, markEdge, markSnap, type DrawMarks } from '../canvas-marks';
import type { WidthView } from './createLineWidth';

/** Has the canvas show the widths of the selected line; it renders nothing itself. */
export function LineWidthOverlay(props: { view: WidthView | undefined; draw: DrawMarks }) {
  props.draw('line-width', () => (props.view ? widthMarks(props.view) : []));
  return null;
}

/** The middle of the lines, and a bar across at each stop with a dot at either end. */
export function widthMarks({ lines, stops, hover }: WidthView): CanvasMark[] {
  const across = (picked: boolean) => stops.filter((stop) => stop.picked === picked);
  return [
    ...lines.filter((curves) => curves.length).flatMap((curves): CanvasMark[] => {
      const mark = { kind: 'curve', points: flat([curves[0]![0], ...curves.flatMap(([, ...points]) => points)]) } as const;
      return [{ ...mark, color: markEdge, width: 3 }, { ...mark, color: markAccent, width: 1.25 }];
    }),
    ...[false, true].flatMap((picked): CanvasMark[] => {
      const all = across(picked);
      const color = picked ? markSnap : markAccent;
      return all.length ? [
        { kind: 'segments', points: all.flatMap(({ left, right }) => flat([left, right])), color: markEdge, width: 4 },
        { kind: 'segments', points: all.flatMap(({ left, right }) => flat([left, right])), color, width: 1.75 },
        { kind: 'points', points: flat(all.flatMap(({ left, right }) => [left, right])), shape: 'circle', size: 9, fill: '#ffffff', color, width: 1.75 },
        { kind: 'points', points: flat(all.map(({ center }) => center)), shape: 'diamond', size: 9, fill: color, color: '#ffffff', width: 1.5 }
      ] : [];
    }),
    ...(hover ? [{ kind: 'points', points: [hover.x, hover.y], shape: 'circle', size: 22, color: markSnap, width: 2 } satisfies CanvasMark] : [])
  ];
}
