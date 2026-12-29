import type { CanvasMark, MarkColor } from '@taperpaint/core/canvasMarks';
import { flat, handles, markAccent, markEdge, markSnap, type DrawMarks } from '../canvas-marks';
import type { GradientView } from './createShapeGradient';

/** Has the canvas show the gradient of the selected shape; it renders nothing itself. */
export function ShapeGradientOverlay(props: { view: GradientView | undefined; draw: DrawMarks }) {
  props.draw('shape-gradient', () => (props.view ? gradientMarks(props.view) : []));
  return null;
}

/** The outline of the shape and what of its gradient can be dragged. */
export function gradientMarks({ outline, gradient, hover }: GradientView): CanvasMark[] {
  return [
    ...outline.map((points): CanvasMark => ({ kind: 'curve', points: flat(points), color: markAccent, width: 1.25 })),
    ...(gradient ? dragged(gradient) : []),
    ...(hover ? [{ kind: 'points', points: [hover.x, hover.y], shape: 'circle', size: 30, color: markSnap, width: 2 } satisfies CanvasMark] : [])
  ];
}

/** The line a gradient runs along with its colors on it, and the circle of a radial one. */
function dragged({ kind, start, end, side, circle, stops }: NonNullable<GradientView['gradient']>): CanvasMark[] {
  const line = { kind: 'line', points: flat([start, end]) } as const;
  const around = { kind: 'curve', points: flat(circle), closed: true } as const;
  return [
    ...(kind === 'radial' ? [{ ...around, color: markEdge, width: 3 }, { ...around, color: markAccent, width: 1.25 }] satisfies CanvasMark[] : []),
    { ...line, color: markEdge, width: 4 },
    { ...line, color: markAccent, width: 1.75 },
    handles([start, end], { shape: 'circle', size: 11 }),
    ...(kind === 'radial' ? [handles([side], { shape: 'diamond', size: 13 })] : []),
    // The picked one lies over the others.
    ...[...stops].sort((a, b) => Number(a.picked) - Number(b.picked)).flatMap(({ point, color, picked }): CanvasMark[] => {
      const dot = { kind: 'points', points: [point.x, point.y], shape: 'circle' } as const;
      return [
        { ...dot, size: picked ? 25 : 21, fill: '#ffffff', color: picked ? markSnap : markAccent, width: picked ? 2.5 : 1.5 },
        { ...dot, size: picked ? 16 : 14, fill: color as MarkColor }
      ];
    })
  ];
}
