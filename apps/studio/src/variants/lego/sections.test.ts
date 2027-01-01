import { describe, expect, it } from 'vitest';
import { findPart, overlaps, partsBounds, type Board, type Panel, type Part, type Point, type Rect } from './board';
import { landing, type Gesture, type Scene } from './boardView/boardInteraction';
import { kitOf, unpackKit } from './kits';
import { layersPanelParts } from './layersPanelParts';
import { attachmentOf, leftInPlace, platesOf, surroundings } from './panelPlaces';
import { closePanel, raisePanels, showTab, stackOf, tabShown } from './panelStacks';
import { panelTitle, partStretch } from './parts';
import { contentsIn, docked } from './sectionFit';
import { dockAt, dockZones, tidySections, type Dock } from './sections';
import { swatchPanelParts } from './swatchPanelParts';
import { movedEdge, wallEdges } from './wallRuns';
import { visiblePanels } from './windows';
import { chipsByTitle, tileColumnBoard } from './testBoards';
import { photoshopBoard, procreateBoard } from './workspaces';

const pitch = 36;
const screen = { width: 1440, height: 900 };

const panel = (id: string, parts: readonly Part[], more: Partial<Panel> = {}): Panel => ({
  id,
  at: { x: 0.3, y: 0.3 },
  floating: true,
  parts: parts.map((part) => ({ ...part, id: `${id}-${part.id}` })),
  ...more
});
const button = (id: string, row: number): Part => ({ id, kind: `action:${id}`, cell: { column: 0, row }, span: { columns: 1, rows: 1 } });
const colors = panel('colors', swatchPanelParts, { title: 'Color', opener: 'swatch' });
const layers = panel('layers', layersPanelParts, { title: 'Layers', opener: 'opener', at: { x: 0.5, y: 0.1 } });
const toolbar = panel('toolbar', ['select', 'transform', 'lasso', 'eraser', 'fill', 'gradient', 'symmetry', 'text', 'shape'].map(button));
const start: Board = { panels: [...tileColumnBoard.panels, colors, layers, toolbar] };

function scene(board: Board, view = screen): Scene {
  return { board, entries: visiblePanels(pitch, board, undefined, false, view, partStretch), pitch, view, editing: false, chipsOf: chipsByTitle };
}

const entryOf = (board: Board, id: string, view = screen) => scene(board, view).entries.find(({ panel }) => panel.id === id);
const tiles = (board: Board, view = screen) =>
  new Map(scene(board, view).entries.filter(({ panel }) => !panel.floating && !panel.owner).flatMap(({ frame }) => [...frame.tiles]));
const tile = (board: Board, id: string, view = screen) => tiles(board, view).get(id)!;
const right = (board: Board, view = screen) =>
  [...tiles(board, view)].filter(([, { left }]) => left > view.width / 2).sort(([, a], [, b]) => a.top - b.top || a.left - b.left);
const find = (board: Board, id: string) => board.panels.find((one) => one.id === id)!;
const sectionId = (board: Board, id: string) => find(board, id).docked!;
const span = (board: Board, id: string) => findPart(board, id)!.part.span;
const tabs = (board: Board, id: string) => stackOf(board, find(board, id)).map((one) => one.id);
const middle = ({ left, top, width, height }: Rect): Point => ({ x: left + width / 2, y: top + height / 2 });
const under = ({ left, top, width, height }: Rect): Point => ({ x: left + width / 2, y: top + height + 2 });

/** Drags panel `id`, or its tab alone, by its header with the pointer to `point`. */
function drag(board: Board, id: string, point: Point, { tab = false, view = screen } = {}) {
  const from = scene(board, view);
  const entry = from.entries.find(({ panel }) => panel.id === id)!;
  const grip = middle(entry.frame.grip!);
  const gesture: Gesture = { type: 'panel', entry, scene: from, pointer: 1, carried: true, start: grip, point, ...(tab && { tab: id }) };
  return landing(gesture)!;
}

/** The board after it, as the editor puts it on the screen. */
function drop(...given: Parameters<typeof drag>) {
  const [board, , , { view = screen } = {}] = given;
  return leftInPlace(tidySections(drag(...given).commit(), partStretch), scene(board, view).entries, view);
}

const close = (board: Board, id: string) => tidySections(closePanel(board, id), partStretch);
const overTile = (board: Board, id: string) => middle(tile(board, id));

describe('a panel dropped between two tiles of a column', () => {
  const board = drop(start, 'colors', under(tile(start, 'ps-picker')));
  const section = sectionId(board, 'colors');

  it('is a section as wide as the column, which the tiles under it make room for', () => {
    const rect = tile(board, section);
    const picker = tile(start, 'ps-picker');
    expect([rect.left, rect.width, rect.top]).toEqual([picker.left, picker.width, picker.top + picker.height + 4]);
    expect(tile(board, 'ps-picker')).toEqual(picker);
    const moved = (rect.height + 4) / pitch;
    expect(tile(board, 'ps-blend').top).toBe(tile(start, 'ps-blend').top + moved * pitch);
    // The layers give the rows, and still end where they did.
    const [before, after] = [tile(start, 'ps-layers'), tile(board, 'ps-layers')];
    expect(after.top + after.height).toBe(before.top + before.height);
    expect(after.height).toBe(before.height - moved * pitch);
  });

  it('shows under a header of one row, on the grid and the plate of the column', () => {
    const entry = entryOf(board, 'colors')!;
    const rect = tile(board, section);
    expect(entry.frame.grip).toEqual({ ...rect, height: pitch - 4 });
    const shown = [...entry.frame.tiles.values()];
    expect(Math.min(...shown.map(({ top }) => top))).toBe(rect.top + pitch);
    expect(shown.every(({ left, top }) => (left - rect.left) % pitch === 0 && (top - rect.top) % pitch === 0)).toBe(true);
    expect(Math.max(...shown.map(({ left, width }) => left + width))).toBe(rect.left + rect.width);
    expect(platesOf(scene(board).entries)[0]).toContainEqual(entry);
  });

  it('leaves the column as it was when it is dragged out, and has its former size', () => {
    const out = drop(board, 'colors', { x: 500, y: 400 });
    expect(find(out, 'colors').docked).toBeUndefined();
    expect(find(out, 'colors').parts).toEqual(colors.parts);
    expect(right(out)).toEqual(right(start));
  });

  it('leaves it so too when it closes, and gives its folder back what it had', () => {
    expect(right(close(board, 'colors'))).toEqual(right(start));
  });

  it('lies beside the column when it is dragged out only so far, and goes along with it', () => {
    const edge = tile(start, 'ps-layers').left - 6;
    const out = drop(board, 'colors', { x: edge - 90, y: 420 });
    const { left, width } = entryOf(out, 'colors')!.frame.rect;
    expect(left + width).toBeCloseTo(edge);
    const { to } = find(out, 'colors').attached!;
    expect('tile' in to && findPart(out, to.tile)?.part.kind).not.toBe('section');
    expect('tile' in to && !!findPart(out, to.tile)).toBe(true);
  });

  it('stays where it is when it is let go over its own place', () => {
    for (const point of [middle(tile(board, section)), under(tile(board, 'ps-picker'))]) {
      expect(drag(board, 'colors', point).commit()).toBe(board);
    }
  });

  it('goes along with the edge of the column, and a seam gives it rows', () => {
    const walls = { ...scene(board), stretch: partStretch };
    const edges = wallEdges(walls);
    const edge = edges.find(({ run, seam }) => run.wall === 'right' && seam === undefined)!;
    const wide = movedEdge(board, walls, edge, 3);
    expect(tile(wide, section).width).toBe(tile(board, section).width + 3 * pitch);
    const wheel = entryOf(wide, 'colors')!.frame.tiles.get('colors-disc')!;
    expect(wheel.width).toBe(9 * pitch - 4);

    expect(right(close(wide, 'colors')).map(([id, { top }]) => [id, top])).toEqual(right(start).map(([id, { top }]) => [id, top]));

    const seam = edges.find(({ id }) => id === `right:seam:${section}`)!;
    const higher = movedEdge(board, walls, seam, 2);
    expect(tile(higher, section).height).toBe(tile(board, section).height + 2 * pitch);
    expect(entryOf(higher, 'colors')!.frame.tiles.get('colors-disc')!.height).toBe(entryOf(board, 'colors')!.frame.tiles.get('colors-disc')!.height + 2 * pitch);
    // No lower than its parts can be used.
    const low = movedEdge(board, walls, seam, -30);
    const parts = entryOf(low, 'colors')!.panel.parts;
    expect(parts).toHaveLength(swatchPanelParts.length);
    expect(parts.some((part, i) => parts.slice(i + 1).some((other) => overlaps(part, other)))).toBe(false);
    expect(partsBounds(parts).rows).toBe((tile(low, section).height + 4) / pitch - 1);
  });
});

describe('a panel dropped at the end of a column', () => {
  const end = (board: Board) => under(tile(board, 'ps-layers'));

  it('stands at the bottom of the screen, and the layers fill what is over it at any height', () => {
    const board = drop(start, 'colors', end(start));
    const section = sectionId(board, 'colors');

    for (const view of [screen, { width: 1440, height: 1100 }]) {
      const [above, below] = [tile(board, 'ps-layers', view), tile(board, section, view)];
      expect(below.top + below.height).toBeCloseTo(view.height - 6);
      expect(above.top + above.height + 4).toBeCloseTo(below.top);
      expect(above.height).toBeGreaterThanOrEqual(3 * pitch);
    }

    // Another one goes under it.
    const both = drop(board, 'toolbar', { x: 1300, y: 898 });
    expect(tile(both, sectionId(both, 'toolbar')).top).toBeGreaterThan(tile(both, section).top);
    expect(right(close(both, 'colors')).at(-1)![0]).toBe(sectionId(both, 'toolbar'));
  });

  it('lays a toolbar out in rows of the column, in the order of its buttons', () => {
    const board = drop(start, 'toolbar', end(start));
    const { parts } = entryOf(board, 'toolbar')!.panel;
    expect(parts.map(({ kind, cell }) => [kind, cell.column, cell.row])).toEqual(
      toolbar.parts.map(({ kind }, index) => [kind, index % 6, Math.floor(index / 6)])
    );
    expect(span(board, sectionId(board, 'toolbar')).rows).toBe(3);
    expect(panelTitle(board, find(board, 'toolbar'), [])).toBe('Tools');
  });

  it('fills the column where nothing else does', () => {
    const without = { panels: start.panels.map((one) => ({ ...one, parts: one.parts.filter(({ id }) => id !== 'ps-layers') })) };
    const board = drop(without, 'layers', under(tile(without, 'ps-blend')));
    const rect = tile(board, sectionId(board, 'layers'));
    expect(rect.top + rect.height).toBe(screen.height - 6);
  });
});

describe('tabs in a column', () => {
  const board = drop(start, 'colors', overTile(start, 'ps-layers'));
  const section = sectionId(board, 'colors');
  const own = docked(board, section)[0]!;

  it('takes the place of a tile that stretches both ways, which becomes the first tab', () => {
    expect(tile(board, section)).toEqual(tile(start, 'ps-layers'));
    expect(own.parts.map(({ id }) => id)).toEqual(['ps-layers']);
    expect(docked(board, section).map((one) => panelTitle(board, one, []))).toEqual(['Layers', 'Color']);
    expect(tabShown(board, find(board, 'colors'))).toBe(true);
    const back = showTab(board, own.id);
    expect(entryOf(back, own.id)!.frame.tiles.get('ps-layers')!.width).toBe(tile(start, 'ps-layers').width);
  });

  it('is that tile again when it is left alone, by closing or by dragging out', () => {
    expect(right(close(board, 'colors'))).toEqual(right(start));
    const out = drop(board, 'colors', { x: 500, y: 300 }, { tab: true });
    expect(right(out)).toEqual(right(start));
    expect(out.panels.some(({ tile }) => tile)).toBe(false);
    expect(findPart(out, 'ps-layers')!.part.span).toEqual(findPart(start, 'ps-layers')!.part.span);
  });

  it('gives a tile that does not fill the column a row more for the header, and takes it back', () => {
    const wheel = drop(start, 'toolbar', overTile(start, 'ps-picker'));
    const id = sectionId(wheel, 'toolbar');
    expect(span(wheel, id).rows).toBe(7);
    expect(entryOf(showTab(wheel, docked(wheel, id)[0]!.id), docked(wheel, id)[0]!.id)!.frame.tiles.get('ps-picker')!.height).toBe(6 * pitch - 4);
    expect(right(drop(wheel, 'toolbar', { x: 500, y: 300 }, { tab: true }))).toEqual(right(start));
    // Also where the other panel needed more.
    const more = drop(start, 'colors', overTile(start, 'ps-picker'));
    expect(span(more, sectionId(more, 'colors')).rows).toBeGreaterThan(7);
    expect(right(close(more, 'colors'))).toEqual(right(start));
  });

  it('puts a panel among the tabs where the pointer is, and changes their order', () => {
    const grip = entryOf(board, 'colors')!.frame.grip!;
    const first = drop(board, 'toolbar', { x: grip.left + 4, y: grip.top + 16 });
    expect(tabs(first, 'toolbar')).toEqual(['toolbar', own.id, 'colors']);
    const last = drop(first, 'toolbar', { x: grip.left + grip.width - 4, y: grip.top + 16 }, { tab: true });
    expect(tabs(last, 'toolbar')).toEqual([own.id, 'colors', 'toolbar']);
    expect(right(last)).toEqual(right(board));
  });

  it('takes the tile out as a panel with its name, which is the tile again where it is dropped in a column', () => {
    const shown = showTab(board, own.id);
    const out = drop(shown, own.id, { x: 500, y: 300 }, { tab: true });
    expect(entryOf(out, own.id)!.frame.tiles.get('ps-layers')).toMatchObject({ height: 8 * pitch - 4 });
    expect(docked(out, section).map(({ id }) => id)).toEqual(['colors']);
    const alone = close(out, 'colors');
    const back = drop(alone, own.id, under(tile(alone, 'ps-blend')));
    expect(right(back)).toEqual(right(start));
  });

  it('moves a whole stack, with what was attached to it staying in its place', () => {
    const attached = (() => {
      const entry = entryOf(start, 'toolbar')!;
      const host = entryOf(start, 'colors')!.frame.rect;
      const rect = { ...entry.frame.rect, left: host.left - entry.frame.rect.width, top: host.top };
      const { entries } = scene(start);
      const to = attachmentOf(rect, surroundings(entries, new Set(['toolbar']), pitch, screen));
      return { ...start, panels: start.panels.map((one) => (one.id === 'toolbar' ? { ...one, attached: to } : one)) };
    })();
    const after = drop(attached, 'colors', overTile(attached, 'ps-layers'));
    expect(find(after, 'toolbar').attached).toBeUndefined();
    expect(entryOf(after, 'toolbar')!.frame.rect).toEqual(entryOf(attached, 'toolbar')!.frame.rect);

    const moved = drop(after, 'colors', { x: 420, y: 300 });
    expect(tabs(moved, 'colors')).toHaveLength(2);
    expect(find(moved, 'colors').docked).toBeUndefined();
    expect(tile(moved, 'ps-layers')).toBeUndefined();
  });

  it('keeps what is attached to a tile attached to what stands in its place', () => {
    const beside: Board = {
      ...start,
      panels: start.panels.map((one) => (one.id === 'toolbar' ? { ...one, attached: { to: { tile: 'ps-layers' }, side: 'left', offset: 4 } } : one))
    };
    const place = entryOf(beside, 'toolbar')!.frame.rect;
    const tab = drop(beside, 'colors', overTile(beside, 'ps-layers'));
    expect(find(tab, 'toolbar').attached!.to).toEqual({ tile: sectionId(tab, 'colors') });
    expect(entryOf(tab, 'toolbar')!.frame.rect).toEqual(place);
    expect(find(close(tab, 'colors'), 'toolbar').attached!.to).toEqual({ tile: 'ps-layers' });
  });
});

describe('where a panel goes', () => {
  const zones = (board: Board, view = screen) => dockZones({ ...scene(board, view), stretch: partStretch }, new Set(['toolbar']), scene(board, view).entries.find(({ panel }) => panel.id === 'toolbar') ?? entryOf(start, 'toolbar')!, chipsByTitle);
  /** The toolbar held at its middle, so that it reaches a wall only with the pointer. */
  const held = ({ x, y }: Point): Rect => ({ left: x - 22, top: y, width: 44, height: 348 });
  const at = (board: Board, point: Point) => dockAt(zones(board), point, held(point))?.dock.kind;

  it('sticks beside the column over buttons, small fields and the drawing next to it', () => {
    expect(at(start, overTile(start, 'ps-blend'))).toBeUndefined();
    expect(at(start, overTile(start, 'ps-hex'))).toBeUndefined();
    expect(at(start, { x: tile(start, 'ps-layers').left - 12, y: 600 })).toBeUndefined();
    const landed = drag(start, 'toolbar', overTile(start, 'ps-blend'));
    expect(landed.marks).toBeUndefined();
    expect(landed.rest).toBeDefined();
  });

  it('takes nothing in a column of one cell, or in a bar', () => {
    expect(zones(procreateBoard).map(({ dock }) => dock.kind)).toEqual([]);
    expect(zones(start).filter(({ rect, dock }) => dock.kind !== 'tabs' && rect.left < screen.width / 2)).toEqual([]);
  });

  it('leaves no gap down the middle of a column for a hand to hit but the rows of fields', () => {
    const x = middle(tile(start, 'ps-layers')).x;
    const kinds: (Dock['kind'] | undefined)[] = [];

    for (let y = 0; y <= screen.height; y++) {
      const kind = at(start, { x, y });

      if (kind !== kinds.at(-1) || y === 0) {
        kinds.push(kind);
      }
    }

    expect(kinds).toEqual(['between', undefined, 'between', 'tile', 'between', undefined, 'between', 'tile', 'between']);
  });

  it('changes only once the pointer has left it by some pixels', () => {
    const all = zones(start);
    const seam = under(tile(start, 'ps-picker'));
    const over = dockAt(all, seam, held(seam))!;
    const border = over.rect.top;
    const kinds = (points: number[]) => {
      let current: (typeof all)[number] | undefined;
      return points.map((y) => (current = dockAt(all, { x: seam.x, y }, held({ x: seam.x, y }), current))?.dock.kind);
    };
    expect(kinds([border - 1, border + 1, border - 1, border + 1])).toEqual(Array(4).fill('tile'));
    expect(kinds([border + 1, border - 1, border + 1, border - 12])).toEqual(['between', 'between', 'between', 'tile']);
    // The end of the column is reached from inside its last tile, up to the edge of the screen.
    expect(kinds([600, screen.height - 7, screen.height - 1])).toEqual(['tile', 'between', 'between']);
  });
});

describe('a column without room for its sections', () => {
  const one = drop(start, 'colors', under(tile(start, 'ps-picker')));
  const two = drop(one, 'toolbar', under(tile(one, 'ps-layers')));
  const board = drop(two, 'layers', under(tile(two, 'ps-layers')));
  const inside = (view: typeof screen) =>
    right(board, view).every(([, { top, height }]) => top >= 0 && top + height <= view.height);
  const folded = (of: Board, view: typeof screen) => scene(of, view).entries.filter((entry) => entry.folded).map((entry) => entry.panel.id);

  it('makes the sections lower, then folds those used longest ago, and changes nothing that is stored', () => {
    const before = JSON.stringify(board);
    const counts = [1300, 900, 760, 660, 560].map((height) => {
      const view = { width: 1440, height };
      expect(inside(view), `${height}`).toBe(true);
      const shown = right(board, view).map(([, rect]) => rect);
      expect(shown.every((a, i) => shown.slice(i + 1).every((b) => a.left >= b.left + b.width || b.left >= a.left + a.width || a.top + a.height <= b.top || b.top + b.height <= a.top))).toBe(true);
      return folded(board, view).length;
    });
    expect(counts).toEqual([...counts].sort());
    expect(counts[0]).toBe(0);
    expect(counts.at(-1)).toBeGreaterThan(0);
    expect(folded(board, { width: 1440, height: 660 })[0]).toBe('colors');
    expect(JSON.stringify(board)).toBe(before);
  });

  it('opens a folded one that is used, and folds another for it', () => {
    const view = { width: 1440, height: 660 };
    expect(folded(board, view)).toContain('colors');
    const used = raisePanels(board, ['colors']);
    expect(folded(used, view)).not.toContain('colors');
    expect(folded(used, view)).toEqual(['toolbar', 'layers']);
    expect(entryOf(used, 'colors', view)!.panel.parts).toHaveLength(colors.parts.length);
    const high = { width: 1440, height: 1300 };
    expect(right(used, high)).toEqual(right(board, high));
  });

  it('keeps an upright screen in order as well', () => {
    expect(inside({ width: 900, height: 1440 })).toBe(true);
  });
});

it('lays a panel out in any width without one part over another, and with room to use it', () => {
  for (const parts of [swatchPanelParts, layersPanelParts, toolbar.parts, tileColumnBoard.panels[1]!.parts]) {
    for (const columns of [3, 6, 12]) {
      for (const rows of [undefined, 8, 20]) {
        const laid = contentsIn(parts, columns, partStretch, rows);
        const bounds = partsBounds(laid);
        expect(laid).toHaveLength(parts.length);
        expect(bounds.columns).toBeLessThanOrEqual(columns);
        expect(bounds.rows).toBeLessThanOrEqual(rows ?? 99);
        expect(laid.some((part, i) => laid.slice(i + 1).some((other) => overlaps(part, other)))).toBe(false);
      }
    }
  }
});

it('lays what is in a high section out from the top, with a wheel no higher than it is wide', () => {
  const wheel = { id: 'wheel', kind: 'color:wheel', cell: { column: 0, row: 0 }, span: { columns: 5, rows: 5 } };
  const hue = { id: 'hue', kind: 'value:hue', cell: { column: 0, row: 5 }, span: { columns: 5, rows: 1 } };
  const list = { id: 'list', kind: 'layers:strip', cell: { column: 0, row: 6 }, span: { columns: 5, rows: 4 } };
  const heights = (parts: Part[]) => contentsIn(parts, 6, partStretch, 20).map(({ cell, span }) => [cell.row, span.rows]);
  expect(heights([wheel, hue])).toEqual([[0, 6], [6, 1]]);
  // Neither are there more places for used colors than it keeps.
  const history = { id: 'history', kind: 'color:history', cell: { column: 0, row: 6 }, span: { columns: 5, rows: 1 } };
  expect(heights([wheel, hue, history])).toEqual([[0, 6], [6, 1], [7, 2]]);
  // What can use the rest has it.
  expect(heights([wheel, hue, list])).toEqual([[0, 6], [6, 1], [7, 13]]);
});

it('copies a section with the panels in it', () => {
  const board = drop(start, 'colors', overTile(start, 'ps-layers'));
  const section = findPart(board, sectionId(board, 'colors'))!.part;
  const { parts, panels } = unpackKit(JSON.parse(JSON.stringify(kitOf(board, { id: 'kept', at: { x: 0, y: 0 }, parts: [section] }, 'Kept'))));
  const copy: Board = { panels: [{ id: 'copy', at: { x: 0, y: 0 }, parts }, ...panels] };
  expect(docked(copy, parts[0]!.id).map((one) => panelTitle(copy, one, []))).toEqual(['Layers', 'Color']);
  expect(stackOf(copy, panels[0]!)).toHaveLength(2);
  expect(panels.every(({ opener }) => opener === undefined)).toBe(true);
});

it('shows a panel over the drawing whose section another version of the app has put away', () => {
  const board = drop(start, 'colors', under(tile(start, 'ps-picker')));
  const gone = { panels: board.panels.map((one) => ({ ...one, parts: one.parts.filter(({ kind }) => kind !== 'section') })) };
  const { left, top } = entryOf(gone, 'colors')!.frame.rect;
  expect([left, top]).toEqual([0.3 * screen.width, 0.3 * screen.height]);
  expect(entryOf(gone, 'colors')!.section).toBeUndefined();
  // And the other way round: a section left empty takes no room.
  const empty = { panels: board.panels.filter(({ id }) => id !== 'colors') };
  expect(right(empty)).toEqual(right(start));
});
