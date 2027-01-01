import { For } from 'solid-js';
import stretch from '../StretchEdge.module.css';
import { opposite, type WallEdge } from '../wallRuns';
import { rectStyle } from './boardGeometry';
import { boardPress } from './boardPress';

/** The edges and seams that resize the tiles at the walls of the screen. */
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
          class={stretch.edge}
          data-wall-edge={edge().id}
          data-stretch={edge().seam === undefined ? opposite[edge().run.wall] : 'seam'}
          data-held={props.held === edge().id ? '' : undefined}
          style={{ ...rectStyle(edge().rect), 'z-index': 1, '--out': `${edge().out}px` }}
          {...boardPress((event) => props.onSize(event, edge()))}
        />
      )}
    </For>
  );
}
