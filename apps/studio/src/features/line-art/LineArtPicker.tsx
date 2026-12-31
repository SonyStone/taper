import type { LineArt } from '@taperpaint/core/vectorArt';
import { For, Show } from 'solid-js';
import { FlyoutIcon, FlyoutRow } from '../../shared/ui/Flyout';
import { ScrubNumber } from '../../shared/ui/ScrubNumber';
import type { LineArtLibrary } from './createLineArt';
import styles from './LineArtPicker.module.css';

/**
 * The part of the menu for line styles that has a line made of a drawing: those to choose from, and how the chosen one
 * goes along the line.
 */
export function LineArtPicker(props: {
  lineArt: Pick<LineArtLibrary, 'choices' | 'isOwn'>;
  /** What the line is made of now. */
  art: LineArt | undefined;
  dispatch: (operator: string, params?: unknown) => void;
}) {
  const choose = (art: LineArt) => props.dispatch('shape.setLineArt', { art });
  /** The drawing of the line with `patch`, which has nothing of what is undefined in it. */
  const change = (patch: Pick<Partial<LineArt>, 'repeats' | 'tinted'>) => {
    const { repeats, tinted, ...art } = { ...props.art!, ...patch };
    choose({ ...art, ...(repeats && { repeats }), ...(tinted && { tinted }) });
  };
  return (
    <>
      <div class={styles.choices} role="group" aria-label="Drawings along the line">
        <For each={props.lineArt.choices()}>
          {(art) => (
            <button
              data-pen-button
              type="button"
              role="menuitemradio"
              aria-checked={props.art?.name === art.name ? 'true' : 'false'}
              aria-label={art.name}
              title={art.name}
              onClick={() => choose(art)}
            >
              <ArtPicture art={art} />
            </button>
          )}
        </For>
      </div>
      <Show when={props.art}>
        {(art) => (
          <>
            <FlyoutRow label="Along the line">
              <FlyoutIcon icon="lineSolid" label="Once, from end to end" checked={!art().repeats} onClick={() => change({ repeats: undefined })} />
              <FlyoutIcon icon="lineDashed" label="Again and again" checked={!!art().repeats} onClick={() => change({ repeats: art().repeats ?? { gap: 0 } })} />
              <FlyoutIcon icon="fill" label="In the color of the line" checked={!!art().tinted} onClick={() => change({ tinted: art().tinted ? undefined : true })} />
              <Show when={art().name !== undefined && props.lineArt.isOwn(art().name!)}>
                <FlyoutIcon icon="trash" label="Take off this list" onClick={() => props.dispatch('shape.removeLineArt', { name: art().name })} />
              </Show>
            </FlyoutRow>
            <Show when={art().repeats}>
              {(repeats) => (
                <label class={styles.gap} title="Gap between two, in widths of the line">
                  <span>Gap</span>
                  <ScrubNumber
                    label="Gap between drawings"
                    min={-10}
                    max={50}
                    step={0.1}
                    unit="×"
                    value={Math.round(repeats().gap * 100) / 100}
                    onChange={(gap) => change({ repeats: { gap } })}
                  />
                </label>
              )}
            </Show>
          </>
        )}
      </Show>
    </>
  );
}

/** A small picture of `art` as it goes along a straight line, several times where it repeats. */
function ArtPicture(props: { art: LineArt }) {
  const step = () => props.art.length + (props.art.repeats?.gap ?? 0);
  const count = () => (props.art.repeats ? Math.max(1, Math.min(8, Math.round(4 / Math.max(0.1, step())))) : 1);
  const long = () => (count() - 1) * step() + props.art.length;
  return (
    <svg width={64} height={20} viewBox={`0 -0.5 ${long()} 1`} preserveAspectRatio={props.art.repeats ? 'xMidYMid meet' : 'none'} aria-hidden="true">
      <For each={props.art.parts}>
        {(part) => (
          <For each={Array.from({ length: count() }, (_, index) => index)}>
            {(index) => <path transform={`translate(${index * step()} 0)`} d={part.contours.map(contourData).join('')} fill={props.art.tinted ? 'currentColor' : part.color} />}
          </For>
        )}
      </For>
    </svg>
  );
}

function contourData([x, y, ...curves]: readonly number[]): string {
  return `M${x} ${y}C${curves.join(' ')}Z`;
}
