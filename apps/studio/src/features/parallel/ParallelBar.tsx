import type { ViewSize } from '@taperpaint/core/camera';
import { Show } from 'solid-js';
import { FloatingBar, floatingBarPrimary, FloatingBarSeparator } from '../../shared/ui/FloatingBar';
import { placeAtBottom } from '../../shared/ui/placeBeside';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import type { ParallelView } from './createParallel';
import styles from './ParallelBar.module.css';

/** The bar while an outline shows beside shapes, in place of that of the shape tool: how far it is, how it runs, and whether to keep it. */
export function ParallelBar(props: {
  ref?: (element: HTMLDivElement) => void;
  view: ParallelView;
  /** The part of the canvas free of the board, in CSS pixels. */
  area: ViewSize & { left: number };
  /** Receives the distance while it is dragged, too. */
  onDistance: (distance: number) => void;
  onPointed: (on: boolean) => void;
  onAround: (on: boolean) => void;
  onKeep: () => void;
  onDrop: () => void;
}) {
  return (
    <FloatingBar ref={props.ref} label="Parallel outline" placement={placeAtBottom(props.area)}>
      <span class={styles.distance} title="How far from the outline: less than nothing goes inwards, or to the other side of a line">
        Distance
        <ScrubNumber label="Distance" rate={0.5} unit="px" value={props.view.distance} onInput={props.onDistance} onChange={props.onDistance} />
      </span>
      <span class={styles.note} role="status">{props.view.problem ? problems[props.view.problem] : 'or drag on the canvas'}</span>
      <button
        type="button"
        aria-label="Pointed corners"
        title="Pointed corners instead of round ones"
        aria-pressed={props.view.pointed ? 'true' : 'false'}
        onClick={() => props.onPointed(!props.view.pointed)}
      >
        <SketchIcon name="nodeSharp" size={20} />
      </button>
      <Show when={props.view.lines}>
        <button
          type="button"
          aria-label="All around the line"
          title="All around the line, instead of along one side"
          aria-pressed={props.view.around ? 'true' : 'false'}
          onClick={() => props.onAround(!props.view.around)}
        >
          <SketchIcon name="lineAround" size={20} />
        </button>
      </Show>
      <FloatingBarSeparator />
      <button type="button" aria-label="Drop the outline" title="Drop the outline · Esc" onClick={() => props.onDrop()}>
        <SketchIcon name="close" size={20} />
      </button>
      <button
        type="button" class={floatingBarPrimary} aria-label="Keep the outline" title="Keep the outline · Enter" disabled={props.view.problem !== undefined}
        onClick={() => props.onKeep()}
      >
        <SketchIcon name="check" size={20} />
      </button>
    </FloatingBar>
  );
}

const problems = { room: 'There is no room', unknown: 'Try another distance' };
