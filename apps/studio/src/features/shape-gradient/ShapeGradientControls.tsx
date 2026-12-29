import type { Gradient, GradientStop } from '@taperpaint/core/vectorPaint';
import { For, Show } from 'solid-js';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import type { PaintPart } from './createShapeGradient';
import styles from './ShapeGradientControls.module.css';

/** The gradient part of the bar of shapes: what it is on, its kind, and the picked color. */
export function ShapeGradientControls(props: {
  /** Whether a shape is there to be painted. */
  works: boolean;
  /** Whether it has a fill and a line to choose from, and which of them has the gradient. */
  both: boolean;
  part: PaintPart;
  kind: Gradient['kind'] | undefined;
  picked: Required<GradientStop> | undefined;
  canRemove: boolean;
  /** The current color, `#rrggbb`. */
  color: string;
  onPart: (part: PaintPart) => void;
  onKind: (kind: Gradient['kind']) => void;
  onReverse: () => void;
  onStop: (patch: { color?: string; alpha?: number }) => void;
  /** Receives how much the picked color covers while it is dragged, and nothing once it is dropped. */
  onPreview: (alpha: number | undefined) => void;
  onRemove: () => void;
}) {
  return (
    <>
      <Show when={props.both}>
        <button
          type="button"
          aria-label="Gradient on the line"
          title={props.part === 'line' ? 'The gradient is on the line. Press for the fill' : 'The gradient is on the fill. Press for the line'}
          aria-pressed={props.part === 'line' ? 'true' : 'false'}
          onClick={() => props.onPart(props.part === 'line' ? 'fill' : 'line')}
        >
          <SketchIcon name="gradientLine" size={20} />
        </button>
      </Show>
      <For each={kinds}>
        {({ kind, label, title, icon }) => (
          <button
            type="button" aria-label={label} title={title} aria-pressed={props.kind === kind ? 'true' : 'false'} disabled={!props.works}
            onClick={() => props.onKind(kind)}
          >
            <SketchIcon name={icon} size={20} />
          </button>
        )}
      </For>
      <button type="button" aria-label="Reverse the gradient" title="Reverse: the colors the other way round" disabled={!props.kind} onClick={() => props.onReverse()}>
        <SketchIcon name="swap" size={20} />
      </button>
      <Show when={props.picked}>
        {(picked) => (
          <>
            <button
              type="button" class={styles.stop} aria-label="Color here" title="Color here. Press to give it the current color"
              onClick={() => props.onStop({ color: props.color })}
            >
              <span style={{ '--stop': picked().color }} />
            </button>
            <span class={styles.alpha} title="How much this color covers">
              <ScrubNumber
                label="Opacity here"
                min={0}
                max={100}
                unit="%"
                value={Math.round(picked().alpha * 100)}
                onInput={(value) => props.onPreview(value / 100)}
                onCancel={() => props.onPreview(undefined)}
                onChange={(value) => props.onStop({ alpha: value / 100 })}
              />
            </span>
            <button
              type="button" aria-label="Delete the color here" title={props.canRemove ? 'Delete the color here · Del' : 'A gradient has two colors at least'}
              disabled={!props.canRemove} onClick={() => props.onRemove()}
            >
              <SketchIcon name="close" size={20} />
            </button>
          </>
        )}
      </Show>
    </>
  );
}

const kinds = [
  { kind: 'linear', label: 'Linear gradient', title: 'Linear: from one side to the other', icon: 'gradient' },
  { kind: 'radial', label: 'Radial gradient', title: 'Radial: from the middle outwards', icon: 'gradientRadial' }
] as const;
