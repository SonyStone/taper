import type { Point } from '@taperpaint/core/camera';
import styles from './BrushRing.module.css';
import type { BrushFootprint } from './canvasPointer';

/** The footprint of the brush at the pointer, drawn over the canvas. It moves without a layout of the page. */
export function BrushRing(props: {
  /** Pointer position in CSS pixels relative to the canvas. */
  point: Point;
  ring: BrushFootprint;
}) {
  return (
    <div
      class={styles.ring}
      data-brush-ring
      style={{
        width: `${props.ring.size}px`,
        height: `${props.ring.size}px`,
        transform: `translate(${props.point.x}px, ${props.point.y}px) translate(-50%, -50%)`,
        'border-radius': props.ring.square ? '0' : undefined
      }}
    />
  );
}
