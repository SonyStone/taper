import { describe, expect, it } from 'vitest';
import { findPart, type Board, type Panel, type Part, type Rect } from './board';
import { without } from './boardView/boardInteraction';
import { partStretch } from './parts';
import { movedEdge, wallEdges, wallRuns, type WallScene } from './wallRuns';
import { visiblePanels } from './windows';
import { chipsByTitle, tileColumnBoard } from './testBoards';
import { procreateBoard } from './workspaces';

const pitch = 36;
const screen = { width: 1440, height: 900 };

/** The board as it is after an edit, with every place stored, and as it is shown. */
function shown(board: Board, view = screen) {
  const entries = visiblePanels(pitch, board, undefined, false, view, partStretch);
  const scene: WallScene = { board, entries, pitch, view, stretch: partStretch };
  const stored = without({ board, entries, pitch, view, editing: false, chipsOf: chipsByTitle }, new Set());
  const tiles = new Map<string, Rect>(entries.flatMap(({ frame }) => [...frame.tiles]));
  return { scene, stored, tiles };
}

/** Moves the edge or seam called `id` and gives how the board shows then. */
function move(board: Board, id: string, by: number, view = screen) {
  const { scene, stored } = shown(board, view);
  const edge = wallEdges(scene).find((one) => one.id === id);
  expect(edge, `${id} among ${wallEdges(scene).map((one) => one.id)}`).toBeDefined();
  return movedEdge(stored, scene, edge!, by);
}

const moved = (before: Board, after: Board, view = screen) => {
  const [a, b] = [shown(before, view).tiles, shown(after, view).tiles];
  return [...a].filter(([id, rect]) => JSON.stringify(rect) !== JSON.stringify(b.get(id))).map(([id]) => id).sort();
};
const column = 'right:edge:ps-colors';
const inColumn = ['ps-adjust', 'ps-blend', 'ps-clear', 'ps-colors', 'ps-hex', 'ps-layer-opacity', 'ps-layers', 'ps-picker'];

describe('the edge of a column', () => {
  it('widens every row of it at the right wall and moves nothing else', () => {
    const wide = move(tileColumnBoard, column, 3);
    const [before, after] = [shown(tileColumnBoard).tiles, shown(wide).tiles];

    for (const id of ['ps-picker', 'ps-layers']) {
      const rect = before.get(id)!;
      expect(after.get(id)).toEqual({ ...rect, left: rect.left - 3 * pitch, width: rect.width + 3 * pitch });
    }

    // A button keeps its size, and its place at the wall.
    expect(after.get('ps-adjust')).toEqual(before.get('ps-adjust'));
    expect(moved(tileColumnBoard, wide)).toEqual(inColumn.filter((id) => moved(tileColumnBoard, wide).includes(id)));
    expect(wallRuns(shown(wide).scene.entries, screen).filter(({ wall }) => wall === 'right')).toHaveLength(1);
  });

  it('gives the size back, and keeps the height a strip has away from the wall', () => {
    const wide = move(tileColumnBoard, column, 4);
    expect(findPart(wide, 'ps-layers')!.part.span).toEqual({ columns: 10, rows: 8 });
    const back = move(wide, column, -4);
    expect(moved(tileColumnBoard, back)).toEqual([]);
  });

  it('gets no narrower than its widest row, and leaves drawing to see', () => {
    const narrow = shown(move(tileColumnBoard, column, -30));
    const depth = (scene: WallScene) => wallRuns(scene.entries, scene.view).find(({ wall }) => wall === 'right')!.depth;
    expect(depth(narrow.scene)).toBeLessThan(depth(shown(tileColumnBoard).scene));
    expect(narrow.tiles.get('ps-layers')!.width).toBeGreaterThan(2 * pitch);
    expect(depth(shown(move(tileColumnBoard, column, 30)).scene)).toBeLessThanOrEqual(screen.width * 0.6);
  });

  it('stops at a tile that stands in its way', () => {
    const button: Panel = {
      id: 'button',
      at: { x: 0, y: 0 },
      parts: [{ ...part('near', 'action:undo', 0, 0), placement: { corner: 'TR', column: 8, row: 5 } }]
    };
    const board = { panels: [...tileColumnBoard.panels, button] };
    const wide = move(board, column, 6);
    expect(moved(board, wide)).not.toContain('near');
    expect(shown(wide).tiles.get('ps-picker')!.width).toBe(8 * pitch - 4);
  });

  it('is there for a bar along the top, whose sliders take the room, and not for a column of buttons', () => {
    const edges = wallEdges(shown(tileColumnBoard).scene);
    expect(edges.filter(({ run }) => run.wall === 'left').map(({ rect }) => rect.height < 2 * pitch)).toEqual([true]);
    expect(wallEdges(shown(procreateBoard).scene).filter(({ seam }) => seam === undefined)).toEqual([]);
  });

  it('works on a column that the layout editor put together of tiles on their own', () => {
    const single = (tile: Part, row: number): Panel => ({
      id: `of-${tile.id}`,
      at: { x: 0, y: 0 },
      parts: [{ ...tile, placement: { corner: 'TL', column: 0, row } }]
    });
    const board = {
      panels: [
        single(part('wheel', 'color:wheel', 0, 0, 6, 6), 0),
        single(part('undo', 'action:undo', 0, 0), 6),
        single(part('layers', 'layers:strip', 0, 0, 6, 8), 7)
      ]
    };
    const wide = move(board, 'left:edge:wheel', 2);
    expect(moved(board, wide)).toEqual(['layers', 'wheel']);
    // The short row between them does not part the column.
    expect(moved(board, move(wide, 'left:edge:wheel', -2))).toEqual([]);
  });
});

describe('the seam under the colour wheel', () => {
  const seam = 'right:seam:ps-picker';

  it('gives the wheel what the layers have, and back', () => {
    const lower = move(tileColumnBoard, seam, 3);
    const [before, after] = [shown(tileColumnBoard).tiles, shown(lower).tiles];
    expect(after.get('ps-picker')!.height).toBe(before.get('ps-picker')!.height + 3 * pitch);
    expect(after.get('ps-layers')).toEqual({
      ...before.get('ps-layers')!,
      top: before.get('ps-layers')!.top + 3 * pitch,
      height: before.get('ps-layers')!.height - 3 * pitch
    });
    expect(moved(tileColumnBoard, lower)).toEqual(['ps-adjust', 'ps-blend', 'ps-layer-opacity', 'ps-layers', 'ps-picker']);
    expect(moved(tileColumnBoard, move(lower, seam, -3))).toEqual([]);
  });

  it('parts two sliders over a button', () => {
    const lower = move(procreateBoard, 'left:seam:pc-size', 2);
    const { tiles } = shown(lower);
    expect([tiles.get('pc-size')!.height, tiles.get('pc-opacity')!.height]).toEqual([8 * pitch - 4, 4 * pitch - 4]);
  });
});

function part(id: string, kind: string, column: number, row: number, columns = 1, rows = 1): Part {
  return { id, kind, cell: { column, row }, span: { columns, rows } };
}
