import { Show } from 'solid-js';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import { maxShare } from './createLineWidth';
import styles from './LineWidthControls.module.css';

/** The width part of the bar of shapes: what a drag changes, pointed ends, an even line, and the width at the picked stop. */
export function LineWidthControls(props: {
  /** Whether a line is there to be changed, and whether it has widths of its own. */
  works: boolean;
  varies: boolean;
  oneSided: boolean;
  /** The width at the picked stop as a share of that of the line. */
  picked: number | undefined;
  onOneSided: (on: boolean) => void;
  onTaper: () => void;
  onEven: () => void;
  onWidth: (share: number) => void;
  /** Receives a width while it is dragged, and nothing once it is dropped. */
  onPreview: (share: number | undefined) => void;
  onRemove: () => void;
}) {
  return (
    <>
      <button
        type="button"
        aria-label="One side only"
        title="One side only: a drag changes the side of the line it is on · Shift"
        aria-pressed={props.oneSided ? 'true' : 'false'}
        onClick={() => props.onOneSided(!props.oneSided)}
      >
        <SketchIcon name="widthSide" size={20} />
      </button>
      <button type="button" aria-label="Taper the ends" title="Taper: bring the line to a point at its ends" disabled={!props.works} onClick={() => props.onTaper()}>
        <SketchIcon name="widthTaper" size={20} />
      </button>
      <button type="button" aria-label="Even width" title="Even: the same width all along" disabled={!props.varies} onClick={() => props.onEven()}>
        <SketchIcon name="widthEven" size={20} />
      </button>
      <Show when={props.picked !== undefined}>
        <span class={styles.share} title="Width here, as a share of the line's">
          <ScrubNumber
            label="Width here"
            min={0}
            max={maxShare * 100}
            unit="%"
            rate={0.5}
            value={Math.round((props.picked ?? 0) * 100)}
            onInput={(value) => props.onPreview(value / 100)}
            onCancel={() => props.onPreview(undefined)}
            onChange={(value) => props.onWidth(value / 100)}
          />
        </span>
        <button type="button" aria-label="Delete the width here" title="Delete the width here · Del" onClick={() => props.onRemove()}>
          <SketchIcon name="close" size={20} />
        </button>
      </Show>
    </>
  );
}
