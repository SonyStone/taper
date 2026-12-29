import type { Point, ViewSize } from '@taperpaint/core/camera';
import { cornerKinds, type CornerKind } from '@taperpaint/core/vectorCorners';
import { For, Show } from 'solid-js';
import { FloatingBar, floatingBarPrimary, FloatingBarSeparator } from '../../shared/ui/FloatingBar';
import { placeBeside } from '../../shared/ui/placeBeside';
import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import type { PenCleaning, PickedNodes } from './createPen';
import type { NodeKind } from './pathEdit';
import styles from './PenBar.module.css';

/** What can be done with the picked points of a path, beside them: what they are, whether they slide, and their removal. */
export function PenBar(props: {
  picked: PickedNodes;
  slides: boolean;
  /** Whether the lines show how much they bend. */
  comb: boolean;
  toScreen: (point: Point) => Point;
  /** The part of the canvas free of the board, in CSS pixels. */
  area: ViewSize & { left: number };
  onKind: (kind: NodeKind) => void;
  onSlides: (on: boolean) => void;
  onComb: (on: boolean) => void;
  /** Rounds or cuts the picked bends; undefined drops what was only shown. */
  onCorner: (patch: { radius?: number; kind?: CornerKind } | undefined, keep: boolean) => void;
  /** Shows the line without the points it can do without; see {@link CleanBar}. */
  onClean: () => void;
  onRemove: () => void;
}) {
  return (
    <FloatingBar label="Points" placement={placeBeside(props.picked.points.map(props.toScreen), props.area, { width: props.picked.corner ? 436 : 308, height: 48 }, 28)}>
      <For each={['sharp', 'corner', 'smooth'] as const}>
        {(kind) => (
          <button
            type="button"
            aria-label={kinds[kind].label}
            title={kinds[kind].title}
            aria-pressed={props.picked.kind === kind ? 'true' : 'false'}
            onClick={() => props.onKind(kind)}
          >
            <SketchIcon name={kinds[kind].icon} size={20} />
          </button>
        )}
      </For>
      <FloatingBarSeparator />
      <button
        type="button"
        aria-label="Slide along the line"
        title="Slide: a drag moves the point along the line, which keeps its shape"
        aria-pressed={props.slides && props.picked.slidable ? 'true' : 'false'}
        disabled={!props.picked.slidable}
        onClick={() => props.onSlides(!props.slides)}
      >
        <SketchIcon name="nodeSlide" size={20} />
      </button>
      <button
        type="button"
        aria-label="Curvature"
        title="Curvature: the longer the teeth, the more the line bends. Red is a jump, and a pulled handle snaps to where there is none"
        aria-pressed={props.comb ? 'true' : 'false'}
        onClick={() => props.onComb(!props.comb)}
      >
        <SketchIcon name="comb" size={20} />
      </button>
      <Show when={props.picked.corner}>
        {(corner) => (
          <>
            <FloatingBarSeparator />
            <button
              type="button"
              aria-label={corners[corner().kind].label}
              title={`${corners[corner().kind].label}. Press for the next kind`}
              onClick={() => props.onCorner({ kind: cornerKinds[(cornerKinds.indexOf(corner().kind) + 1) % cornerKinds.length]! }, true)}
              disabled={!corner().radius}
            >
              <SketchIcon name={corners[corner().kind].icon} size={20} />
            </button>
            <span class={styles.radius} title="Corner radius">
              <ScrubNumber
                label="Corner radius"
                min={0}
                max={maxRadius}
                rate={0.5}
                unit="px"
                value={corner().radius}
                onInput={(radius) => props.onCorner({ radius }, false)}
                onCancel={() => props.onCorner(undefined, false)}
                onChange={(radius) => props.onCorner({ radius }, true)}
              />
            </span>
          </>
        )}
      </Show>
      <button type="button" aria-label="Clean up points" title="Clean up: leave out the points that the line can do without" onClick={() => props.onClean()}>
        <SketchIcon name="nodesClean" size={20} />
      </button>
      <button type="button" aria-label="Delete the points" title="Delete, keeping the line's shape · Del" onClick={() => props.onRemove()}>
        <SketchIcon name="trash" size={20} />
      </button>
    </FloatingBar>
  );
}

/** While points are cleaned, in place of the bar beside them: how strongly, what that leaves, and whether to keep it. */
export function CleanBar(props: {
  cleaning: PenCleaning;
  toScreen: (point: Point) => Point;
  /** The part of the canvas free of the board, in CSS pixels. */
  area: ViewSize & { left: number };
  onStrength: (strength: number) => void;
  /** Has only the points go that the pen passes. */
  onBrush: (on: boolean) => void;
  onKeep: () => void;
  onDrop: () => void;
}) {
  return (
    <FloatingBar label="Clean up points" placement={placeBeside(props.cleaning.points.map(props.toScreen), props.area, { width: 474, height: 48 }, 28)}>
      <button
        type="button"
        aria-label="Wipe points away"
        title="Wipe: only the points that the pen passes go"
        aria-pressed={props.cleaning.brush ? 'true' : 'false'}
        onClick={() => props.onBrush(!props.cleaning.brush)}
      >
        <SketchIcon name="brush" size={20} />
      </button>
      <span class={styles.strength} title="How far the line may go from where it went">
        Strength
        <ScrubNumber label="Strength" min={0} max={100} unit="%" value={props.cleaning.strength} onInput={props.onStrength} onChange={props.onStrength} />
      </span>
      <span class={styles.counts} role="status">
        {props.cleaning.brush === 'ready' ? 'Wipe over points' : `${props.cleaning.before} → ${props.cleaning.after} points`}
      </span>
      <FloatingBarSeparator />
      <button type="button" aria-label="Bring the points back" title="Bring the points back · Esc" onClick={() => props.onDrop()}>
        <SketchIcon name="close" size={20} />
      </button>
      <button type="button" class={floatingBarPrimary} aria-label="Keep it so" title="Keep it so · Enter" onClick={() => props.onKeep()}>
        <SketchIcon name="check" size={20} />
      </button>
    </FloatingBar>
  );
}

const corners: Record<CornerKind, { label: string; icon: SketchIconName }> = {
  round: { label: 'Round corner', icon: 'corner' },
  inverted: { label: 'Corner rounded inwards', icon: 'cornerInverted' },
  cut: { label: 'Cut corner', icon: 'cornerCut' }
};

/** The largest radius the bar offers. */
const maxRadius = 1000;

const kinds: Record<NodeKind, { label: string; title: string; icon: SketchIconName }> = {
  sharp: { label: 'Sharp corner', title: 'Sharp corner: no handles, straight lines', icon: 'nodeSharp' },
  corner: { label: 'Corner with handles', title: 'Corner: each handle moves on its own', icon: 'nodeCorner' },
  smooth: { label: 'Smooth point', title: 'Smooth: the line goes through without a bend', icon: 'nodeSmooth' }
};
