import type { Board, Part } from './board';
import { photoshopBoard } from './workspaces';
import { headerChips, type ChipsOf } from './panelHeader';

/**
 * The Photoshop-like board as it was before its right column was made of two groups: eight tiles in it, which boards kept
 * since then still have.
 */
export const tileColumnBoard: Board = {
  panels: [
    ...photoshopBoard.panels.filter(({ id, docked }) => id !== 'ps-panels' && docked === undefined),
    {
      id: 'ps-panels',
      at: { x: 1, y: 0 },
      dock: 'right',
      parts: [
        tile('ps-colors', 'color:pair', 0, 0, 2),
        tile('ps-clear', 'color:clear', 2, 0),
        tile('ps-hex', 'color:hex', 3, 0, 3),
        tile('ps-picker', 'color:wheel', 0, 1, 6, 6),
        tile('ps-blend', 'layers:blend', 0, 7, 3),
        { ...tile('ps-layer-opacity', 'value:layer-opacity', 3, 7, 2), looks: { '2x1': 'number' } },
        tile('ps-adjust', 'layers:adjust', 5, 7),
        tile('ps-layers', 'layers:strip', 0, 8, 6, 8)
      ]
    }
  ]
};

function tile(id: string, kind: string, column: number, row: number, columns = 1, rows = 1): Part {
  return { id, kind, cell: { column, row }, span: { columns, rows } };
}

/** Headers that name a panel by its own title, or its id. */
export const chipsByTitle: ChipsOf = (entry) => headerChips(entry, ({ title, id }) => title ?? id, false);
