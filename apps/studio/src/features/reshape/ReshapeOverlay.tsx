import type { CanvasMark } from '@taperpaint/core/canvasMarks';
import { flat, markAccent, markEdge, markSnap, type DrawMarks } from '../canvas-marks';
import type { ReshapeView } from './createReshape';

/** Has the canvas show what a push takes; it renders nothing itself. */
export function ReshapeOverlay(props: { view: ReshapeView | undefined; draw: DrawMarks }) {
  props.draw('reshape', () => (props.view ? reshapeMarks(props.view) : []));
  return null;
}

/** The outline, brighter where the push would take it, and the circle of the push with its middle. */
export function reshapeMarks({ circle, reach, stretches, outline = [] }: ReshapeView): CanvasMark[] {
  const line = (points: ReshapeView['stretches'][number], color: `#${string}`, width: number) => ({ kind: 'line', points: flat(points), color, width }) as const;
  return [
    ...outline.filter((points) => points.length > 1).flatMap((points) => [line(points, markEdge, 3), line(points, markAccent, 1.25)]),
    ...stretches.map((points) => line(points, markSnap, 2.5)),
    ...(circle ? [
      { kind: 'points', points: flat([circle]), shape: 'circle', size: reach * 2, color: markEdge, width: 3 },
      { kind: 'points', points: flat([circle]), shape: 'circle', size: reach * 2, color: markAccent, width: 1.25 },
      { kind: 'points', points: flat([circle]), shape: 'circle', size: 5, fill: markAccent }
    ] satisfies CanvasMark[] : [])
  ];
}
