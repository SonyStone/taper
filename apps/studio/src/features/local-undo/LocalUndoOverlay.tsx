import type { Point } from '@taperpaint/core/camera';
import type { CanvasMark } from '@taperpaint/core/canvasMarks';
import { Show } from 'solid-js';
import type { DrawMarks } from '../canvas-marks';
import type { LocalUndoGesture } from './createLocalUndo';
import styles from './LocalUndo.module.css';
import type { RegionOutline } from './localUndoEdit';

/**
 * Shows over the canvas where the local undo works: has it draw the session's region as a tint with a stronger edge, and
 * lays the brush stroke or lasso outline being drawn over it, until the engine has it. Ignores pointer input.
 */
export function LocalUndoOverlay(props: {
  outline: RegionOutline | undefined;
  gesture: LocalUndoGesture | undefined;
  /** Document to screen CSS pixels, following the camera. */
  toScreen: (point: Point) => Point;
  /** Screen CSS pixels per document pixel. */
  zoom: number;
  size: { width: number; height: number };
  draw: DrawMarks;
}) {
  props.draw('local-undo', () => (props.outline ? [regionMark(props.outline)] : []));

  return (
    <div class={styles.overlay} aria-hidden="true">
      <Show when={props.gesture}>
        {(gesture) => (
          <svg width={props.size.width} height={props.size.height}>
            <polyline
              class={trailStyle(gesture(), props.zoom).class}
              data-remove={trailStyle(gesture(), props.zoom).remove ? 'true' : undefined}
              stroke-width={trailStyle(gesture(), props.zoom).width}
              points={gesture()
                .points.map((point) => {
                  const screen = props.toScreen(point);
                  return `${screen.x},${screen.y}`;
                })
                .join(' ')}
            />
          </svg>
        )}
      </Show>
    </div>
  );
}

/**
 * The outline's blocks with one more on every side: a faint tint over covered blocks, so the preview under them stays
 * visible, and a strong line on the uncovered blocks bordering them, just outside the region.
 */
export function regionMark(outline: RegionOutline): CanvasMark {
  const width = outline.width + 2,
    height = outline.height + 2;
  const pixels = new Uint8Array(width * height * 4);
  // Coverage of the block (x, y) of the picture, which lies one block right of and below the outline's.
  const value = (x: number, y: number) =>
    x > 0 && y > 0 && x <= outline.width && y <= outline.height ? outline.cells[(y - 1) * outline.width + x - 1]! : 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const coverage = value(x, y);
      const border =
        coverage < 128 &&
        (value(x - 1, y) >= 128 || value(x + 1, y) >= 128 || value(x, y - 1) >= 128 || value(x, y + 1) >= 128);
      const alpha = border ? 220 : Math.round((coverage / 255) * 28);
      if (alpha) {
        pixels.set([65, 155, 207, alpha], (y * width + x) * 4);
      }
    }
  }

  const { left, top, scale } = outline;
  return { kind: 'picture', width, height, pixels, rect: { left: left - scale, top: top - scale, width: width * scale, height: height * scale } };
}

/** How a gesture's trail looks: a wide brush trail or a thin lasso line, marked when it removes from the area. */
function trailStyle(gesture: LocalUndoGesture, zoom: number) {
  return gesture.kind === 'brush'
    ? {
        class: styles.trail,
        remove: gesture.erase,
        width: Math.max(1, 2 * gesture.points.reduce((largest, { radius }) => Math.max(largest, radius), 0) * zoom)
      }
    : { class: styles.lasso, remove: gesture.mode === 'subtract', width: 1.5 };
}
