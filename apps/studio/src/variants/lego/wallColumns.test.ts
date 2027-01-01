import { describe, expect, it } from 'vitest';
import { floatingGripHeight, type Board, type Panel, type Part, type Point, type Rect } from './board';
import { landing, without, type Scene } from './boardView/boardInteraction';
import { layersPanelParts } from './layersPanelParts';
import { platesOf } from './panelPlaces';
import { stackOf } from './panelStacks';
import { partStretch } from './parts';
import { tidySections } from './sections';
import { swatchPanelParts } from './swatchPanelParts';
import { movedEdge, wallEdges } from './wallRuns';
import { visiblePanels } from './windows';
import { photoshopBoard, procreateBoard, zenBoard } from './workspaces';
import { chipsByTitle } from './testBoards';

const pitch = 36;
const screen = { width: 1440, height: 900 };

const part = (id: string, kind: string, column: number, row: number, columns = 1, rows = 1): Part => ({
  id, kind, cell: { column, row }, span: { columns, rows }
});
/** Group `id` over the drawing, a panel without a name. */
const group = (id: string, x: number, y: number, parts: readonly Part[], more: Partial<Panel> = {}): Panel => ({
  id, at: { x, y }, floating: true, parts: parts.map((one) => ({ ...one, id: `${id}-${one.id}` })), ...more
});
const wheel = [part('pair', 'color:pair', 0, 0, 2), part('hex', 'color:hex', 2, 0, 5), part('wheel', 'color:wheel', 0, 1, 7, 7)];
/** Of a section with just the row of the colours, the wheel under it and the grip they are held by. */
const wheelHeight = floatingGripHeight + 8 * pitch - 4;
const buttons = ['undo', 'redo', 'lasso', 'eraser', 'fill', 'text'].map((id, index) => part(id, `action:${id}`, index % 3, Math.floor(index / 3)));
const colours = group('colours', 0.3, 0.1, wheel);
const layers = group('layers', 0.5, 0.2, layersPanelParts);
const toolbar = group('toolbar', 0.1, 0.4, ['undo', 'redo', 'lasso'].map((id, row) => part(id, `action:${id}`, 0, row)));
const start: Board = { panels: [colours, layers, toolbar] };

function scene(board: Board, view = screen): Scene {
  return { board, entries: visiblePanels(pitch, board, undefined, false, view, partStretch), pitch, view, editing: false, chipsOf: chipsByTitle };
}

const entryOf = (board: Board, id: string, view = screen) => scene(board, view).entries.find(({ panel }) => panel.id === id)!;
const find = (board: Board, id: string) => board.panels.find((one) => one.id === id)!;
const middle = ({ left, top, width, height }: Rect): Point => ({ x: left + width / 2, y: top + height / 2 });

/** Drags panel `id` by the middle of what it is held by, to `point`. */
function drag(board: Board, id: string, point: Point, view = screen) {
  const from = scene(board, view);
  const entry = from.entries.find(({ panel }) => panel.id === id)!;
  return landing({ type: 'panel', entry, scene: from, pointer: 1, carried: true, start: middle(entry.frame.grip!), point })!;
}

const drop = (...given: Parameters<typeof drag>) => tidySections(drag(...given).commit(), partStretch);
/** So far that the panel's right edge has come within `gap` of the wall. */
const toWall = (board: Board, id: string, gap = 0, y = 300, view = screen): Point => {
  const { rect } = entryOf(board, id, view).frame;
  return { x: view.width - gap - rect.width / 2, y };
};
const place = (board: Board, id: string, view = screen) => entryOf(board, id, view).section && entryOf(board, id, view).frame.rect;
const under = (board: Board, id: string) => {
  const { left, top, width, height } = place(board, id)!;
  return { x: left + width / 2, y: top + height - 8 };
};
const over = (board: Board, id: string) => {
  const { left, top, width } = place(board, id)!;
  return { x: left + width / 2, y: top + 12 };
};

/** The groups of the column at the right wall from its top down, once it is sure that they leave no hole. */
function column(board: Board, view = screen, from = 0) {
  const entries = scene(board, view).entries.filter(({ section, frame }) => section && frame.rect.left > view.width / 2);
  const rects = entries.map(({ panel, frame }) => ({ id: panel.id, ...frame.rect })).sort((a, b) => a.top - b.top);
  let top = from + 6;

  for (const rect of rects) {
    // They share the edge towards the drawing too.
    expect(rect.left).toBeCloseTo(rects[0]!.left);
    expect(rect.top).toBeCloseTo(top);
    expect(rect.left + rect.width).toBeCloseTo(view.width - 6);
    top = rect.top + rect.height + 4;
  }

  // Tiles that count from the bottom leave less than a cell between them and those from the top, which the filling one takes.
  expect(top).toBeCloseTo(view.height - 6 + 4);
  return rects.map(({ id }) => id);
}

const one = drop(start, 'colours', toWall(start, 'colours'));
const two = drop(one, 'layers', under(one, 'colours'));

describe('a panel brought to an empty side wall', () => {
  it('becomes a column over the whole wall, as wide as it was, and shows that while it is held', () => {
    const held = drag(start, 'colours', toWall(start, 'colours', 12));
    expect(held.marks).toEqual([{ rect: { left: 1440 - 6 - 7 * pitch + 4, top: 6, width: 7 * pitch - 4, height: 888 }, line: false }]);
    expect(place(one, 'colours')).toEqual(held.marks![0]!.rect);
    expect(column(one)).toEqual(['colours']);
    // As also where the pointer is far past the middle of the panel, or the panel past the edge of the screen.
    expect(drag(start, 'colours', toWall(start, 'colours', -80)).marks).toEqual(held.marks);
  });

  it('goes on floating a little away from it', () => {
    const landed = drag(start, 'colours', toWall(start, 'colours', 14));
    expect(landed.marks).toBeUndefined();
    expect(find(landed.commit(), 'colours').docked).toBeUndefined();
  });

  it('works at the left wall too', () => {
    const { width } = entryOf(start, 'colours').frame.rect;
    const left = drop(start, 'colours', { x: width / 2, y: 300 });
    expect(place(left, 'colours')).toMatchObject({ left: 6, top: 6, height: 888 });
  });

  it('sticks to the wall as before when it is a toolbar', () => {
    for (const parts of [toolbar.parts, buttons.map((button, column) => ({ ...button, cell: { column, row: 0 } }))]) {
      const board = { panels: [group('bar', 0.4, 0.4, parts)] };
      const landed = drag(board, 'bar', toWall(board, 'bar', 5));
      expect(landed.marks).toBeUndefined();
      expect(find(landed.commit(), 'bar').attached).toMatchObject({ to: { screen: true }, side: 'right' });
    }
  });

  it('stands between the bars in the corners, and beside no column of tools', () => {
    const procreate = { panels: [...procreateBoard.panels, colours] };
    const board = drop(procreate, 'colours', toWall(procreate, 'colours'));
    expect(place(board, 'colours')).toMatchObject({ top: 6 + pitch });
    expect(column(board, screen, pitch)).toEqual(['colours']);
    const { width } = entryOf(procreate, 'colours').frame.rect;
    expect(drag(procreate, 'colours', { x: width / 2, y: 300 }).marks).toBeUndefined();

    // Zen has one button at the left wall. The column takes the part of the wall it is brought to.
    const zen = { panels: [...zenBoard.panels, colours] };
    const button = [...scene(zen).entries[0]!.frame.tiles.values()][0]!;
    expect(place(drop(zen, 'colours', { x: width / 2, y: 100 }), 'colours')).toMatchObject({ top: 6 });
    expect(place(drop(zen, 'colours', { x: width / 2, y: 800 }), 'colours')!.top).toBeGreaterThan(button.top + button.height);
  });
});

describe('groups in one column', () => {
  it('share its height: what has use for the rest takes it, and the wheel keeps its rows', () => {
    expect(column(two)).toEqual(['colours', 'layers']);
    // Its rows under the grip, and nothing more.
    expect(place(two, 'colours')!.height).toBe(wheelHeight);
    expect(find(two, 'colours').parts).toEqual(colours.parts);
    const above = drop(one, 'layers', over(one, 'colours'));
    expect(column(above)).toEqual(['layers', 'colours']);
    expect(place(above, 'colours')!.height).toBe(wheelHeight);
  });

  it('keep the rest empty under the last one where none has use for it', () => {
    const board = { panels: [colours, group('more', 0.6, 0.1, buttons)] };
    const first = drop(board, 'colours', toWall(board, 'colours'));
    const both = drop(first, 'more', under(first, 'colours'));
    expect(column(both)).toEqual(['colours', 'more']);
    expect(place(both, 'colours')!.height).toBe(wheelHeight);
    // The overview of the drawing has use for it wherever it is.
    const overview = [{ id: 'view', kind: 'view:overview', cell: { column: 0, row: 0 }, span: { columns: 4, rows: 3 } }];
    const large = { panels: [...both.panels, group('overview', 0.1, 0.1, overview)] };
    const three = drop(large, 'overview', over(large, 'colours'));
    expect(column(three)).toEqual(['overview', 'colours', 'more']);
    expect(place(three, 'more')!.height).toBe(floatingGripHeight + pitch - 4);
  });

  it('halve what two lists have', () => {
    const board = { panels: [...two.panels, group('again', 0.1, 0.1, layersPanelParts.map((one) => (one.id === 'strip' ? { ...one, span: { columns: 6, rows: 20 } } : one)))] };
    const both = drop(board, 'again', under(board, 'layers'));
    expect(column(both)).toEqual(['colours', 'layers', 'again']);
    expect(Math.abs(place(both, 'again')!.height - place(both, 'layers')!.height)).toBeLessThan(3 * pitch);
    expect(place(both, 'colours')!.height).toBe(wheelHeight);
  });

  it('are resized together by the inner edge, and between them by the seam', () => {
    const walls = { ...scene(two), stretch: partStretch };
    const stored = without(scene(two), new Set());
    const edges = wallEdges(walls);
    const wide = movedEdge(stored, walls, edges.find(({ seam }) => seam === undefined)!, 3);
    for (const id of ['colours', 'layers']) {
      expect(place(wide, id)!.width).toBe(10 * pitch - 4);
    }
    const low = movedEdge(stored, walls, edges.find(({ seam }) => seam === 0)!, 4);
    expect(place(low, 'colours')!.height).toBe(wheelHeight + 4 * pitch);
    expect(column(low)).toEqual(['colours', 'layers']);
    expect(column(movedEdge(stored, walls, edges.find(({ seam }) => seam === 0)!, -20))).toEqual(['colours', 'layers']);
  });

  it('come out as large as they were, and take the column along when the last one goes', () => {
    const size = ({ width, height }: Rect) => [width, height];
    const out = drop(two, 'layers', { x: 500, y: 300 });
    expect(size(entryOf(out, 'layers').frame.rect)).toEqual(size(entryOf(start, 'layers').frame.rect));
    expect(column(out)).toEqual(['colours']);
    const none = drop(out, 'colours', { x: 300, y: 300 });
    expect(none.panels.map(({ id }) => id).sort()).toEqual(['colours', 'layers', 'toolbar']);
    expect(size(entryOf(none, 'colours').frame.rect)).toEqual(size(entryOf(start, 'colours').frame.rect));
  });

  it('give the lists lower first when there is little room, and then all, without a change to what is stored', () => {
    const before = JSON.stringify(two);
    const heights = [900, 720, 600, 480, 360].map((height) => {
      const view = { width: 1440, height };
      expect(column(two, view)).toEqual(['colours', 'layers']);
      return place(two, 'colours', view)!.height;
    });
    expect(heights.slice(0, 2)).toEqual([wheelHeight, wheelHeight]);
    expect(heights).toEqual([...heights].sort((a, b) => b - a));
    expect(heights.at(-1)).toBeLessThan(wheelHeight);
    expect(JSON.stringify(two)).toBe(before);
    expect(column(two, { width: 900, height: 1440 })).toEqual(['colours', 'layers']);
  });
});

describe('what a group is held by in a column', () => {
  it('is the thin grip it has over the drawing, with its parts right under it and no part of a cell left between them', () => {
    const { frame, section } = entryOf(two, 'layers');
    expect(section && frame.header).toBeUndefined();
    expect(frame.grip).toEqual({ ...frame.rect, height: floatingGripHeight });
    const [blend, strip] = ['layers-blend', 'layers-strip'].map((id) => frame.tiles.get(id)!);
    expect(blend!.top).toBe(frame.rect.top + floatingGripHeight);
    expect(blend!.height).toBe(pitch - 4);
    expect(strip!.top).toBe(blend!.top + pitch);
    expect(strip!.top + strip!.height).toBeCloseTo(frame.rect.top + frame.rect.height);
    // The parts themselves are still counted in whole cells.
    expect(entryOf(two, 'layers').panel.parts.every(({ cell, span }) => [cell.row, span.rows, span.columns].every(Number.isInteger))).toBe(true);
  });

  it('is a header when it has a name of its own, tabs with others, and its name when it is folded', () => {
    const named = { panels: [group('named', 0.3, 0.1, wheel, { title: 'Colour', opener: 'elsewhere' }), layers] };
    const board = drop(named, 'named', toWall(named, 'named'));
    expect(entryOf(board, 'named').frame).toMatchObject({ header: true, grip: { height: pitch - 4 } });

    const { left, top, width } = entryOf(two, 'colours').frame.rect;
    const loose = { panels: [...two.panels, group('more', 0.1, 0.1, buttons)] };
    const tabs = drop(loose, 'more', { x: left + width / 2, y: top + 160 });
    expect(stackOf(tabs, find(tabs, 'more')).map(({ id }) => id)).toEqual(['colours', 'more']);
    expect(entryOf(tabs, 'more').frame.header).toBe(true);

    const three = drop(loose, 'more', under(loose, 'colours'));
    const folded = scene(three, { width: 1440, height: 300 }).entries.filter((entry) => entry.folded);
    expect(folded.length).toBeGreaterThan(0);
    expect(folded.every(({ frame }) => frame.header)).toBe(true);
  });
});

it('keeps every group and leaves no hole, in whatever order they are put together, stretched and taken apart', () => {
  let seed = 7;
  const random = (count: number) => (seed = (seed * 48271) % 2147483647) % count;
  const groups = [colours, layers, group('more', 0.1, 0.1, buttons), group('palette', 0.2, 0.2, swatchPanelParts, { title: 'Palette', opener: 'x' }), group('list', 0.3, 0.3, layersPanelParts)];
  const seen = new Set<string>();

  for (let round = 0; round < 12; round++) {
    let board: Board = { panels: groups };

    for (let step = 0; step < 25; step++) {
      const shown = scene(board).entries.filter(({ panel }) => panel.floating);
      const { panel } = shown[random(shown.length)]!;
      const from = scene(board);
      const edges = wallEdges({ ...from, stretch: partStretch }).filter(({ run }) => run.wall === 'right');

      if (random(2) === 0 && edges.length > 0) {
        const edge = edges[random(edges.length)]!;
        const point = { x: random(300) / 1.75, y: random(500) / 1.75 };
        const pulled = landing({ type: 'wall', edge, scene: from, pointer: 1, carried: true, start: { x: 90, y: 140 }, point })!.commit();
        board = tidySections(pulled, partStretch);
        // It is let go as it showed.
        const rects = (of: Board) => scene(of).entries.map(({ frame }) => frame.rect);
        expect(rects(board)).toEqual(rects(pulled));
      } else {
        const point = random(5) === 0 ? { x: 200 + random(500), y: random(800) } : toWall(board, panel.id, 0, random(900));
        board = drop(board, panel.id, point);
      }

      expect(board.panels.filter(({ floating }) => floating).map(({ id }) => id).sort()).toEqual(groups.map(({ id }) => id).sort());
      expect(tidySections(board, partStretch).panels.map((one) => JSON.stringify(one)).sort()).toEqual(board.panels.map((one) => JSON.stringify(one)).sort());

      if (scene(board).entries.some(({ section, frame }) => section && frame.rect.left > 720)) {
        seen.add(column(board).join());
      }
    }
  }

  expect(seen.size).toBeGreaterThan(20);
});

it('has the colours and the layers of the Photoshop-like board in one column, which draws one plate', () => {
  for (const view of [screen, { width: 1646, height: 1029 }, { width: 900, height: 1440 }]) {
    expect(column(photoshopBoard, view)).toEqual(['ps-color-panel', 'ps-layers-panel']);
  }

  expect(platesOf(scene(photoshopBoard).entries)).toHaveLength(1);
  // As it stands, there is nothing to put in order.
  expect(tidySections(photoshopBoard, partStretch)).toEqual(photoshopBoard);
});
