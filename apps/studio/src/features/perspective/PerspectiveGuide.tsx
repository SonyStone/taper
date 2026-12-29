import type { Camera, Point, ViewSize } from '@taperpaint/core/camera';
import type { CanvasMark, MarkColor } from '@taperpaint/core/canvasMarks';
import { flat, type DrawMarks } from '../canvas-marks';
import { guideAngles, horizonDirection, type Perspective } from './perspective';

/**
 * Draws the perspective guide over the canvas: the horizon and, in a color for each point, lines that run to it. It is
 * no part of the drawing, its exports or its history.
 */
export function PerspectiveGuide(props: {
  perspective: Perspective;
  camera: Camera;
  size: ViewSize;
  /** The tool in hand draws lines that follow the guide; it is dimmed for the others. */
  active: boolean;
  draw: DrawMarks;
}) {
  /** Turning the view shows no more of the drawing than this circle, so the lines stay the same while it turns. */
  const view = () => {
    const { camera, size } = props;
    return { x: camera.x, y: camera.y, radius: Math.hypot(size.width, size.height) / 2 / camera.zoom };
  };
  /** A line through `from`, along `angle`, over the view and no further, so that a far point costs no precision. */
  const across = (from: Point, angle: number, clear = -Infinity): Point[] => {
    const { x, y, radius } = view();
    const middle = (x - from.x) * Math.cos(angle) + (y - from.y) * Math.sin(angle);
    return [Math.max(clear, middle - radius), Math.max(clear, middle + radius)].map((distance) => ({
      x: from.x + Math.cos(angle) * distance, y: from.y + Math.sin(angle) * distance
    }));
  };
  props.draw('perspective', () => {
    const { points, on } = props.perspective;
    const [first] = points;
    if (!on || !first) {
      return [];
    }

    const { x, y, radius } = view();
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([dx, dy]) => ({ x: x + dx! * radius, y: y + dy! * radius }));
    const level = horizonDirection(points);
    const alpha = props.active ? '8c' : '40';
    return [
      { kind: 'segments', points: flat(across(first, Math.atan2(level.y, level.x))), color: `#6b7280${alpha}`, width: 1.5 },
      ...points.map((point, index): CanvasMark => ({
        kind: 'segments', color: `${pointColors[index]!}${alpha}`, width: 1,
        points: guideAngles(point, corners).flatMap((angle) => flat(across(point, angle, clearing / props.camera.zoom)))
      }))
    ];
  });
  return undefined;
}

/** The colors of the points, on paper as on paint: blue, orange and green. */
export const pointColors: readonly MarkColor[] = ['#2b8fd0', '#d9722b', '#3f9d58'];

/** The room left free around a point, in CSS pixels, where its lines would run together. */
const clearing = 22;
