import { screenToWorld, type Camera, type Point, type ViewSize } from '@taperpaint/core/camera';
import { For, Show } from 'solid-js';
import { guideAngles, horizonDirection, type Perspective } from './perspective';
import styles from './Perspective.module.css';

/**
 * The perspective guide over the canvas: the horizon and, in a color for each point, lines that run to it. It is no part
 * of the drawing, its exports or its history.
 */
export function PerspectiveGuide(props: {
  perspective: Perspective;
  camera: Camera;
  size: ViewSize;
  /** Document point to CSS pixels of the canvas. */
  toScreen: (point: Point) => Point;
  /** The tool in hand draws lines that follow the guide; it is dimmed for the others. */
  active: boolean;
}) {
  const corners = () => {
    const { width, height } = props.size;
    return [
      { x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }
    ].map((corner) => screenToWorld(corner, props.camera, props.size));
  };
  /** A length in document pixels that reaches across the view from `point`. */
  const reach = (point: Point) => Math.max(...corners().map((corner) => Math.hypot(corner.x - point.x, corner.y - point.y)));
  const line = (from: Point, to: Point) => {
    const [a, b] = [props.toScreen(from), props.toScreen(to)];
    return `M${a.x},${a.y}L${b.x},${b.y}`;
  };
  const rays = (from: Point) => {
    const [clear, far] = [clearing / props.camera.zoom, reach(from)];
    const at = (angle: number, distance: number) => ({
      x: from.x + Math.cos(angle) * distance, y: from.y + Math.sin(angle) * distance
    });
    return guideAngles(from, corners()).map((angle) => line(at(angle, clear), at(angle, far))).join('');
  };
  const horizon = () => {
    const [first] = props.perspective.points as [Point, ...Point[]];
    const { x, y } = horizonDirection(props.perspective.points);
    const far = reach(first);
    return line({ x: first.x - x * far, y: first.y - y * far }, { x: first.x + x * far, y: first.y + y * far });
  };

  return (
    <Show when={props.perspective.on && props.perspective.points.length}>
      <svg class={styles.guide} aria-label="Perspective guide" data-active={props.active ? 'true' : 'false'}>
        <path class={styles.horizon} d={horizon()} />
        <For each={props.perspective.points} keyed={false}>
          {(point, index) => <path data-point={index} d={rays(point())} />}
        </For>
      </svg>
    </Show>
  );
}

/** The room left free around a point, in CSS pixels, where its lines would run together. */
const clearing = 22;
