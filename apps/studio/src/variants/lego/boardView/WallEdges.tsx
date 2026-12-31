import { For } from 'solid-js';
import styles from '../LegoStudio.module.css';
import { upright, type WallEdge } from '../wallRuns';
import { rectStyle } from './boardGeometry';
import { boardPress } from './boardPress';

/** The edges and seams that resize the tiles at the walls of the screen. Nothing shows of one that is not pointed at. */
export function WallEdges(props: {
  edges: readonly WallEdge[];
  /** The one being dragged. */
  held?: string;
  onSize: (event: PointerEvent, edge: WallEdge) => void;
}) {
  return (
    <For each={props.edges} keyed={(edge) => edge.id}>
      {(edge) => (
        <div
          class={styles.wallEdge}
          data-wall-edge={edge().id}
          data-axis={edge().seam === undefined && upright(edge().run.wall) ? 'x' : 'y'}
          data-held={props.held === edge().id ? '' : undefined}
          style={rectStyle(edge().rect)}
          {...boardPress((event) => props.onSize(event, edge()))}
        />
      )}
    </For>
  );
}
