import { For, Show } from 'solid-js';
import { pressHandlers } from '../../shared/ui/pressHandlers';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import { closeWidth, tabWidth } from './boardView/boardInteraction';
import styles from './PanelBar.module.css';

/**
 * The header of a folder and of the panels kept over the drawing: its name, or a tab for each panel of its stack, and
 * Close. A press anywhere on it but on Close may become a drag (`onDrag`, with the tab it began on); a tap of a tab is
 * the board's to answer, as only the board knows where the press went, and `onShow` is its keyboard's way.
 */
export function PanelBar(props: {
  style: Record<string, string>;
  /** Width in CSS pixels, which the tabs share. */
  width: number;
  title: string;
  tabs?: readonly { id: string; title: string }[];
  /** The panel that shows, whose tab is in front. */
  shown: string;
  onDrag?: (event: PointerEvent, tab?: string) => void;
  onShow?: (tab: string) => void;
  /** Absent while the layout is edited and under a dragged panel. */
  onClose?: () => void;
}) {
  const drags = (tab?: string) =>
    pressHandlers({
      start: (_press, event) => {
        event.stopPropagation();
        props.onDrag?.(event, tab);
      }
    });

  return (
    <div class={styles.bar} style={props.style} data-panel-bar="" {...drags()}>
      <Show when={props.tabs} fallback={<span class={styles.title} title={props.title}>{props.title}</span>}>
        {(tabs) => (
          <div class={styles.tabs} role="tablist" aria-label="Panels">
            <For each={tabs()} keyed={(tab) => tab.id}>
              {(tab) => (
                <button
                  type="button"
                  role="tab"
                  class={styles.tab}
                  title={tab().title}
                  aria-selected={tab().id === props.shown ? 'true' : 'false'}
                  style={{ width: `${tabWidth(props.width, tabs().length)}px` }}
                  {...drags(tab().id)}
                  onClick={(event) => {
                    if (event.detail === 0) {
                      props.onShow?.(tab().id);
                    }
                  }}
                >
                  {tab().title}
                </button>
              )}
            </For>
          </div>
        )}
      </Show>
      <Show when={props.onClose}>
        {(close) => (
          <button
            type="button"
            class={styles.close}
            style={{ width: `${closeWidth}px` }}
            aria-label={`Close ${props.title}`}
            title="Close"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => close()()}
          >
            <SketchIcon name="close" size={14} />
          </button>
        )}
      </Show>
    </div>
  );
}

/** The edges and lower corners that stretch a panel, on the rim of its plate and a little outside it. */
export function PanelEdges(props: {
  /** Whether the panel has something that stretches that way. */
  across: boolean;
  down: boolean;
  onSize: (event: PointerEvent, dirX: -1 | 0 | 1, dirY: 0 | 1) => void;
}) {
  const edges = () =>
    ([-1, 0, 1] as const).flatMap((dirX) =>
      ([0, 1] as const)
        .filter((dirY) => (dirX !== 0 || dirY !== 0) && (dirX === 0 || props.across) && (dirY === 0 || props.down))
        .map((dirY) => ({ id: `${dirX},${dirY}`, dirX, dirY }))
    );

  return (
    <For each={edges()} keyed={(edge) => edge.id}>
      {(edge) => (
        <div
          class={styles.edge}
          data-panel-edge={edge().id}
          {...pressHandlers({
            start: (_press, event) => {
              event.stopPropagation();
              props.onSize(event, edge().dirX, edge().dirY);
            }
          })}
        />
      )}
    </For>
  );
}
