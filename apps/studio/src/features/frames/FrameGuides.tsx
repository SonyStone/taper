import type { Point } from '@taperpaint/core/camera';
import { createUniqueId, For, Show } from 'solid-js';
import styles from './Frames.module.css';
import type { Frame } from './createFrames';

/**
 * Outlines of the frames over the canvas, with their names at their top-left corners: the active frame solid, the
 * others dashed and, while one is active, dimmed where it does not lie over them. Turns and mirrors with the view; ignores the pointer.
 */
export function FrameGuides(props: {
  frames: readonly Frame[];
  activeId: string | undefined;
  /** Document point to CSS pixels of the canvas. */
  toScreen: (point: Point) => Point;
}) {
  const uncovered = createUniqueId();
  const corners = (frame: Frame) =>
    [
      { x: frame.left, y: frame.top },
      { x: frame.left + frame.width, y: frame.top },
      { x: frame.left + frame.width, y: frame.top + frame.height },
      { x: frame.left, y: frame.top + frame.height }
    ].map(props.toScreen);
  const outline = (frame: Frame) =>
    corners(frame)
      .map(({ x, y }) => `${x},${y}`)
      .join(' ');
  const active = () => props.frames.find(({ id }) => id === props.activeId);

  return (
    <svg class={styles.guides} aria-hidden="true">
      <Show when={props.frames.length > 1 && active()}>
        {(frame) => (
          <>
            <mask id={uncovered} maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
              <rect width="100%" height="100%" fill="#fff" />
              <polygon points={outline(frame())} fill="#000" />
            </mask>
            <g class={styles.dimmed} mask={`url(#${uncovered})`}>
              <For each={props.frames.filter(({ id }) => id !== props.activeId)}>
                {(other) => <polygon points={outline(other)} />}
              </For>
            </g>
          </>
        )}
      </Show>
      <For each={props.frames}>
        {(frame) => (
          <g class={styles.outline} data-active={frame.id === props.activeId ? 'true' : 'false'}>
            <polygon points={outline(frame)} />
            <text x={corners(frame)[0]!.x} y={corners(frame)[0]!.y - 6}>
              {frame.name}
            </text>
          </g>
        )}
      </For>
    </svg>
  );
}
