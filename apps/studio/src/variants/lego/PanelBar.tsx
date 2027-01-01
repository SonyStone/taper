import { For, Show } from 'solid-js';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import { boardPress } from './boardView/boardPress';
import dots from './Dots.module.css';
import { chipInset, chipsPast, chipStyle, closeWidth, handleWidth, type Chip } from './panelHeader';
import styles from './PanelBar.module.css';

/**
 * The header of a folder and of the panels kept over the drawing, as a code editor has it: a chip for each panel of its
 * stack, or for the only one, with Close for the one that shows, and the dots that stand for all of them. A press anywhere on
 * it may become a drag (`onDrag`, with the tab it began on and whether that was on Close); a tap of a tab or of Close is the
 * board's to answer, as only the board knows where the press went, and `onShow` and `onClose` are the keyboard's way.
 */
export function PanelBar(props: {
  style: Record<string, string>;
  /** In CSS pixels, which the chips were placed for. */
  width: number;
  chips: readonly Chip[];
  /** The chips are tabs, of which one shows; otherwise there is one, and it moves the panel like the rest of the header. */
  stacked: boolean;
  /** It holds a section of a column. */
  docked?: boolean;
  /** The panel that shows, whose tab is in front. */
  shown: string;
  onDrag: (event: PointerEvent, tab?: string, closes?: boolean) => void;
  onShow: (tab: string) => void;
  onClose: () => void;
}) {
  const past = () => chipsPast(props.chips, props.width);
  const drags = (tab?: string, closes?: boolean) => boardPress((event) => props.onDrag(event, tab, closes));

  return (
    <div class={styles.bar} style={{ ...props.style, 'font-size': `${chipStyle.size}px`, 'font-weight': chipStyle.weight }} data-panel-bar="" data-docked={props.docked ? '' : undefined} {...drags()}>
      <div class={styles.chips} data-past-start={past().start ? '' : undefined} data-past-end={past().end ? '' : undefined} role={props.stacked ? 'tablist' : undefined} aria-label={props.stacked ? 'Panels' : undefined}>
        <For each={props.chips} keyed={(chip) => chip.id}>
          {(chip) => (
            <div
              class={styles.chip}
              data-shown={chip().id === props.shown ? '' : undefined}
              style={{ left: `${chip().left}px`, width: `${chip().width}px` }}
            >
              <Show when={props.stacked} fallback={<span class={styles.title} style={{ 'padding-left': `${chipInset}px` }} title={chip().title}>{chip().title}</span>}>
                <button
                  type="button"
                  role="tab"
                  class={styles.title}
                  style={{ 'padding-left': `${chipInset}px` }}
                  title={chip().title}
                  aria-selected={chip().id === props.shown ? 'true' : 'false'}
                  {...drags(chip().id)}
                  onClick={(event) => {
                    if (event.detail === 0) {
                      props.onShow(chip().id);
                    }
                  }}
                >
                  {chip().title}
                </button>
              </Show>
              <Show when={chip().closes}>
                <button
                  type="button"
                  class={styles.close}
                  style={{ width: `${closeWidth}px` }}
                  aria-label={`Close ${chip().title}`}
                  title="Close"
                  {...drags(props.stacked ? chip().id : undefined, true)}
                  onClick={(event) => {
                    if (event.detail === 0) {
                      props.onClose();
                    }
                  }}
                >
                  <SketchIcon name="close" size={14} />
                </button>
              </Show>
            </div>
          )}
        </For>
      </div>
      <span class={styles.handle} style={{ width: `${handleWidth}px` }}>
        <span class={dots.dots} />
      </span>
    </div>
  );
}
