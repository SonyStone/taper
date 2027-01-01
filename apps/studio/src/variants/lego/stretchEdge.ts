import type { Side } from './board';

/** A side or a corner that something is stretched by, as `data-stretch` of StretchEdge.module.css names it. */
export type StretchSide = Side | `${'top' | 'bottom'} ${'left' | 'right'}`;

/** Whether `side` is pulled while `held` is: a corner pulls both of its sides. */
export function isHeld(side: StretchSide, held: StretchSide | undefined) {
  return held !== undefined && (side === held || held.split(' ').includes(side));
}

/** The side or corner of a panel that is pulled along `dirX` and `dirY`. */
export function panelEdge(dirX: -1 | 0 | 1, dirY: 0 | 1) {
  return panelEdges.find((edge) => edge.dirX === dirX && edge.dirY === dirY)?.side;
}

/** What a floating panel is stretched by: not its top, by which it is moved. */
export const panelEdges = [
  { side: 'bottom left', dirX: -1, dirY: 1 },
  { side: 'bottom right', dirX: 1, dirY: 1 },
  { side: 'left', dirX: -1, dirY: 0 },
  { side: 'right', dirX: 1, dirY: 0 },
  { side: 'bottom', dirX: 0, dirY: 1 }
] as const satisfies readonly { side: StretchSide; dirX: -1 | 0 | 1; dirY: 0 | 1 }[];
