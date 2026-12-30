import { Show } from 'solid-js';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import type { LinePatch } from './lineText';
import type { Text } from './createText';
import styles from './Text.module.css';

/** The part of a floating bar for text on a line: getting it there, and how it stands there. */
export function TextLineControls(props: {
  /** See `line` of `createText`. */
  line: ReturnType<Text['line']>;
  /** What the selected shapes allow; see `lineOffer` there. */
  offer: ReturnType<Text['lineOffer']>;
  onTake: () => void;
  onLine: (patch: LinePatch) => void;
  /** Receives a distance while it is dragged, and nothing once it is dropped. */
  onPreview: (patch: LinePatch | undefined) => void;
  onLeave: () => void;
}) {
  return (
    <>
      <Show when={props.offer}>
        {(offer) => (
          <button
            type="button"
            aria-label={offer() === 'put' ? 'Put the text on the line' : 'Write on the line'}
            title={offer() === 'put' ? 'Put the selected text on the line of the other shape' : 'Write along the line of this shape, or tap the line where the text is to begin'}
            onClick={() => props.onTake()}
          >
            <SketchIcon name="textOnLine" size={20} />
          </button>
        )}
      </Show>
      <Show when={props.line}>
        {(line) => (
          <>
            <button
              type="button"
              aria-label="Other side of the line"
              title="Turn the text over to the other side of its line"
              aria-pressed={line().flipped ? 'true' : 'false'}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => props.onLine({ flipped: !line().flipped })}
            >
              <SketchIcon name="flipVertical" size={20} />
            </button>
            <span class={styles.number} title="Distance from the line">
              <SketchIcon name="textLift" size={16} />
              <ScrubNumber
                label="Distance from the line"
                unit="px"
                value={Math.round(line().lift * 10) / 10}
                onInput={(lift) => props.onPreview({ lift })}
                onCancel={() => props.onPreview(undefined)}
                onChange={(lift) => props.onLine({ lift })}
              />
            </span>
            <button
              type="button"
              aria-label="Take off the line"
              title="Take the text off its line and make it straight"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => props.onLeave()}
            >
              <SketchIcon name="textStraight" size={20} />
            </button>
          </>
        )}
      </Show>
    </>
  );
}
