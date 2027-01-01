import { describe, expect, it } from 'vitest';
import { findPart, type Attachment, type Board, type Panel, type Part, type Rect } from './board';
import { landing, without, type Scene } from './boardView/boardInteraction';
import { freeMove, joinedWhere, leftInPlace, meets, obstacles, platesOf, restingMove, stretchedSides } from './panelPlaces';
import { closePanel, movePanels, stackPanels, takeOut } from './panelStacks';
import { partGrows, partStretch } from './parts';
import { movedEdge, wallEdges } from './wallRuns';
import { visiblePanels } from './windows';
import { photoshopBoard } from './workspaces';
import { chipsByTitle } from './testBoards';

const pitch = 36;
const screen = { width: 1440, height: 900 };

const part = (id: string, kind: string, columns: number, rows: number): Part => ({
  id,
  kind,
  cell: { column: 0, row: 0 },
  span: { columns, rows }
});
const panel = (id: string, x: number, y: number, more: Partial<Panel> = {}): Panel => ({
  id,
  at: { x: x / screen.width, y: y / screen.height },
  floating: true,
  title: id,
  parts: [part(`${id}-strip`, 'layers:strip', 5, 5)],
  ...more
});
const withPanels = (...panels: Panel[]): Board => ({ panels: [...photoshopBoard.panels, ...panels] });

function scene(board: Board, view = screen): Scene {
  return { board, entries: visiblePanels(pitch, board, undefined, false, view, partStretch), pitch, view, editing: false, chipsOf: chipsByTitle };
}

const entryOf = (board: Board, id: string, view = screen) => scene(board, view).entries.find((entry) => entry.panel.id === id)!;
const rectOf = (board: Board, id: string, view = screen) => whole(entryOf(board, id, view).frame.rect);
const whole = (rect: Rect) => Object.fromEntries(Object.entries(rect).map(([key, value]) => [key, Math.round(value * 100) / 100])) as Rect;
const attached = (board: Board, id: string) => board.panels.find((one) => one.id === id)!.attached;

/** Drags panel `id` by its header so that its top left would come to (`x`, `y`). */
function drag(board: Board, id: string, x: number, y: number, view = screen) {
  const from = scene(board, view);
  const entry = from.entries.find((one) => one.panel.id === id)!;
  const { left, top, width } = entry.frame.rect;
  const start = { x: left + width / 2, y: top + 10 };
  return landing({
    type: 'panel',
    entry,
    scene: from,
    pointer: 1,
    carried: true,
    start,
    point: { x: start.x + x - left, y: start.y + y - top }
  })!;
}

const drop = (...given: Parameters<typeof drag>) => drag(...given).commit();

/** Widens the right column by `by` cells, as its edge does. */
function widen(board: Board, by: number) {
  const from = scene(board);
  const walls = { board, entries: from.entries, pitch, view: screen, stretch: partStretch };
  const edge = wallEdges(walls).find(({ run, seam }) => run.wall === 'right' && seam === undefined)!;
  return movedEdge(without(from, new Set()), walls, edge, by);
}

/** Whether no panel lies over another one or over a tile. */
function apart(board: Board, view = screen) {
  const { entries } = scene(board, view);
  const panels = entries.filter((entry) => entry.panel.floating && !entry.section);
  return panels.every((one) => obstacles(entries.filter((other) => other !== one && !other.section)).every((rect) => !meets(one.frame.rect, rect)));
}

const column = rectOf(photoshopBoard, 'ps-panels').left;
const { width } = rectOf(withPanels(panel('a', 400, 300)), 'a');

describe('letting a panel go', () => {
  const board = withPanels(panel('a', 400, 300), panel('b', 800, 300));

  it('leaves it where it is in the open', () => {
    const landed = drag(board, 'a', 500, 550);
    expect(landed.rest).toBeUndefined();
    expect(landed.move).toEqual({ x: 100, y: 250 });
    expect(rectOf(landed.commit(), 'a')).toMatchObject({ left: 500, top: 550 });
    expect(attached(landed.commit(), 'a')).toBeUndefined();
  });

  it('brings it flush to an edge it is near, and shows it there while it is dragged', () => {
    const landed = drag(board, 'a', column - width - 9, 420);
    expect(landed.move!.x).toBe(column - width - 400);
    expect(landed.rest).toBeUndefined();
    expect(attached(landed.commit(), 'a')).toMatchObject({ to: { tile: 'ps-layers-section' }, side: 'left' });
  });

  it('puts it beside what it was let go over, and marks the place', () => {
    for (const [x, y] of [[column - 120, 300], [780, 340], [600, 3], [0, 200], [2000, 2000]] as const) {
      const landed = drag(board, 'a', x, y);
      const after = landed.commit();
      expect(apart(after)).toBe(true);

      if (landed.rest) {
        expect(whole(landed.rest)).toEqual(rectOf(after, 'a'));
        // Meanwhile the panel is under the pointer.
        expect(landed.move).toEqual({ x: x - 400, y: y - 300 });
      }
    }

    expect(rectOf(drop(board, 'a', column - 120, 300), 'a')).toMatchObject({ left: column - width, top: 300 });
  });

  it('still puts a panel dropped on the header of another with it as a tab', () => {
    const target = rectOf(board, 'b');
    const stacked = drop(board, 'a', target.left, target.top + 2);
    expect(entryOf(stacked, 'a').tabs).toHaveLength(2);
  });

  it('lays it over the others, in sight, only where the screen has no room', () => {
    const small = { width: 300, height: 260 };
    const full: Board = { panels: [panel('a', 0, 0), panel('b', 0, 0)] };
    const after = drop(full, 'a', 40, 40, small);
    const { left, top, height } = rectOf(after, 'a', small);
    expect(freeMove([rectOf(after, 'a', small)], [rectOf(after, 'b', small)], small)).toBeUndefined();
    expect([left >= 0, top >= 0, left + width <= small.width, top + height <= small.height]).toEqual([true, true, true, true]);
  });
});

it('finds the nearest free place for several panels that move as one', () => {
  const box = (left: number, top: number, width: number, height: number): Rect => ({ left, top, width, height });
  const taken = [box(100, 0, 100, 400)];
  expect(freeMove([box(120, 50, 40, 40), box(160, 50, 40, 40)], taken, { width: 500, height: 400 })).toEqual({ x: 80, y: 0 });
  expect(freeMove([box(120, 50, 40, 40), box(120, 90, 90, 40)], taken, { width: 500, height: 400 })).toEqual({ x: 80, y: 0 });
  // In line with the end of what it comes to lie at.
  expect(restingMove([box(300, 200, 50, 50)], { x: -94, y: 142 }, taken, { width: 500, height: 600 })).toEqual({ move: { x: -100, y: 150 }, over: false });
});

describe('a panel attached to another', () => {
  const free = withPanels(panel('a', 400, 300), panel('b', 700, 640), panel('c', 100, 100));
  const beside = drop(free, 'a', column - width - 4, 300);
  const chain = drop(beside, 'b', column - 2 * width - 5, 304);

  it('goes along as the column is resized, with those attached to it', () => {
    expect(attached(chain, 'b')).toMatchObject({ to: { panel: 'a' }, side: 'left' });

    for (const by of [3, -1]) {
      const sized = widen(chain, by);
      expect(rectOf(sized, 'a')).toEqual({ ...rectOf(chain, 'a'), left: column - width - by * pitch });
      expect(rectOf(sized, 'b')).toEqual({ ...rectOf(chain, 'b'), left: column - 2 * width - by * pitch });
      expect(rectOf(sized, 'c')).toEqual(rectOf(chain, 'c'));
    }
  });

  it('stays flush as the screen turns and the cells grow', () => {
    const turned = { width: 900, height: 1440 };
    const [a, b, tiles] = [rectOf(chain, 'a', turned), rectOf(chain, 'b', turned), rectOf(chain, 'ps-panels', turned)];
    expect([a.left + a.width, b.left + b.width]).toEqual([tiles.left, a.left]);
    expect(a.top).toBe(rectOf(chain, 'a').top);
  });

  it('is taken along by its host and left behind when dragged away', () => {
    const together = drop(chain, 'a', 700, 500);
    expect(rectOf(together, 'b')).toMatchObject({ left: 700 - width });
    expect(attached(together, 'a')).toBeUndefined();
    const away = drop(together, 'b', 330, 90);
    expect(attached(away, 'b')).toBeUndefined();
    expect(rectOf(drop(away, 'a', 900, 90), 'b')).toEqual(rectOf(away, 'b'));
  });

  it('stays where it was when its host closes, and with the stack when the tab it was attached to leaves it', () => {
    const closed = leftInPlace(closePanel(chain, 'a'), scene(chain).entries, screen);
    expect(rectOf(closed, 'b')).toEqual(rectOf(chain, 'b'));
    expect(attached(closed, 'b')).toBeUndefined();

    const stacked = stackPanels(chain, ['c'], 'a', 1);
    expect(attached(stacked, 'c')).toEqual(attached(chain, 'a'));
    const single = takeOut(stacked, 'a', { x: 0.1, y: 0.1 });
    expect(attached(single, 'b')).toMatchObject({ to: { panel: 'c' } });
    expect(rectOf(single, 'b')).toEqual(rectOf(chain, 'b'));
  });

  it('is never what its host is attached to', () => {
    const { left, top } = rectOf(chain, 'b');
    const back = drop(drop(chain, 'a', 700, 500), 'a', left, top);
    expect(attached(back, 'a')).not.toMatchObject({ to: { panel: 'b' } });

    // A damaged board may say so, and shows both all the same.
    const ring = (to: string): Attachment => ({ to: { panel: to }, side: 'left', offset: 0 });
    const damaged = withPanels(panel('a', 400, 300, { attached: ring('b') }), panel('b', 800, 300, { attached: ring('a') }));
    expect(entryOf(damaged, 'a') && entryOf(damaged, 'b')).toBeTruthy();
    expect(apart(damaged)).toBe(true);
  });

  it('keeps to the end of its host it is nearer to, also at the edge of the screen', () => {
    const taller = { width: 1440, height: 1100 };

    for (const [x, y, host] of [[60, 2000, { tile: 'ps-rotation' }], [450, 2000, { screen: true }]] as const) {
      const low = drop(free, 'a', x, y);
      expect(attached(low, 'a')).toMatchObject({ to: host });
      expect(rectOf(low, 'a', taller).top).toBe(rectOf(low, 'a').top + 200);
    }
  });

  it('attaches to a panel at the place the tile it stood for has left', () => {
    const { board, entries } = { board: chain, entries: scene(chain).entries };
    const { to } = attached(board, 'a')!;
    expect(to).toHaveProperty('tile');
    const gone = { ...board, panels: board.panels.map((one) => ({ ...one, parts: one.parts.filter(({ id }) => id !== (to as { tile: string }).tile) })) };
    const left = leftInPlace(gone, entries, screen);
    expect(findPart(left, (to as { tile: string }).tile)).toBeUndefined();
    expect(rectOf(left, 'a')).toEqual(rectOf(chain, 'a'));
  });
});

it('draws a panel as one plate with what it lies flush to, but for a while it is dragged away', () => {
  const free = withPanels(panel('a', 400, 300), panel('b', 700, 640), panel('c', 100, 100));
  /** The floating panels of each plate, the board's first, that has any. */
  const plates = (board: Board, moving: string[] = []) => {
    const [withBoard, ...others] = platesOf(scene(board).entries, new Set(moving)).map((plate) => plate.flatMap(({ panel, section }) => (panel.floating && !section ? [panel.id] : [])).sort());
    return [withBoard, ...others.sort()];
  };
  expect(plates(free)).toEqual([[], ['a'], ['b'], ['c']]);

  const beside = drop(free, 'a', column - width - 4, 300);
  const chain = drop(beside, 'b', column - 2 * width - 5, 304);
  expect(plates(chain)).toEqual([['a', 'b'], ['c']]);
  // Dragged on, `a` takes `b` along, and both leave the column.
  expect(plates(chain, ['a', 'b'])).toEqual([[], ['a', 'b'], ['c']]);
  expect(plates(chain, ['b'])).toEqual([['a'], ['b'], ['c']]);
  // One that something else keeps from its host is by itself.
  const pushed = { panels: chain.panels.map((one) => (one.id === 'c' ? { ...one, attached: { ...attached(chain, 'a')! } } : one)) };
  expect(plates(pushed).slice(1)).toHaveLength(1);
});

it('draws a panel that is held flush to something as it will lie there', () => {
  const free = withPanels(panel('a', 400, 300), panel('b', 700, 640));
  const outlines = (entries: Scene['entries']) => platesOf(entries).map((plate) => plate.map(({ panel: { id }, frame }) => [id, whole(frame.rect)]));

  for (const [board, id, x, y] of [
    [free, 'a', column - width - 4, 300],
    [free, 'a', 704 - width, 640],
    [free, 'a', 600, 3],
    [drop(free, 'a', column - width - 4, 300), 'b', column - 2 * width - 5, 304]
  ] as const) {
    const { attached: to, move, commit } = drag(board, id, x, y);
    expect(outlines(joinedWhere(scene(board).entries, id, new Set([id]), to!, move!)).flat().sort()).toEqual(outlines(scene(commit()).entries).flat().sort());
    expect(platesOf(joinedWhere(scene(board).entries, id, new Set([id]), to!, move!))).toHaveLength(platesOf(scene(commit()).entries).length);
  }

  expect(drag(free, 'a', 420, 320).attached).toBeUndefined();
});

it('stretches a panel by the sides that nothing lies flush to, of which its host has the line', () => {
  const sides = (board: Board, id: string) => stretchedSides(entryOf(board, id), partGrows, screen);
  const free = withPanels(panel('a', 400, 300), panel('b', 700, 640), panel('bar', 100, 100, { parts: [part('bar-undo', 'action:undo', 1, 1)] }));
  expect(sides(free, 'a')).toEqual(['left', 'right', 'bottom']);
  expect(sides(free, 'bar')).toEqual([]);
  expect(sides(drop(free, 'a', column - width - 4, 300), 'a')).toEqual(['left', 'bottom']);
  expect(sides(drop(free, 'a', 704 - width, 640), 'a')).toEqual(['left', 'bottom']);
  expect(sides(drop(free, 'a', 704 - width, 640), 'b')).toEqual(['left', 'right', 'bottom']);
  expect(sides(drop(free, 'a', 450, 2000), 'a')).toEqual(['left', 'right']);
});

it('moves a panel that a wider column reaches aside, and back when it is narrower', () => {
  const board = withPanels(panel('a', column - width - 40, 300));
  const wide = widen(board, 3);
  expect(rectOf(wide, 'a')).toMatchObject({ left: column - 3 * pitch - width, top: 300 });
  expect(wide.panels.find(({ id }) => id === 'a')).toEqual(board.panels.find(({ id }) => id === 'a'));
  expect(rectOf(widen(wide, -3), 'a')).toEqual(rectOf(board, 'a'));
});

it('has the panel moved last keep its place', () => {
  const board = movePanels(withPanels(panel('a', 400, 300), panel('b', 800, 300)), ['a'], { x: 820 / 1440, y: 320 / 900 });
  expect(rectOf(board, 'a')).toMatchObject({ left: 820, top: 320 });
  expect(apart(board)).toBe(true);
});
