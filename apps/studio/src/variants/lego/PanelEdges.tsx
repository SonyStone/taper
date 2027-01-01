import { For } from 'solid-js';
import type { Side } from './board';
import { boardPress } from './boardView/boardPress';
import styles from './PanelEdges.module.css';
import { isHeld, panelEdges, type StretchSide } from './stretchEdge';
import stretch from './StretchEdge.module.css';

/** The sides and lower corners that stretch a panel, on the rim of its plate and a little outside it. */
export function PanelEdges(props: {
  /** The sides that can be pulled; a corner can where both of its sides can. */
  sides: readonly Side[];
  /** The one that is being pulled. */
  held?: StretchSide;
  onSize: (event: PointerEvent, dirX: -1 | 0 | 1, dirY: 0 | 1) => void;
}) {
  // The corners come first, as they light the sides after them.
  const edges = () => panelEdges.filter(({ side }) => side.split(' ').every((one) => props.sides.includes(one as Side)));

  return (
    <For each={edges()} keyed={(edge) => edge.side}>
      {(edge) => (
        <div
          class={[stretch.edge, styles.edge]}
          data-stretch={edge().side}
          data-panel-edge={`${edge().dirX},${edge().dirY}`}
          data-held={isHeld(edge().side, props.held) ? '' : undefined}
          {...boardPress((event) => props.onSize(event, edge().dirX, edge().dirY))}
        />
      )}
    </For>
  );
}
