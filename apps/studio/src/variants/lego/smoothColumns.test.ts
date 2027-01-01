import { describe, expect, it } from 'vitest';
import { cellGap, findPart, floatingGripHeight, overlaps, panelPadding, partsBounds, type Board, type Panel, type Part, type Rect, type View } from './board';
import { edgeSteps, landing, sizedBoard, type Gesture, type Scene } from './boardView/boardInteraction';
import { layersPanelParts } from './layersPanelParts';
import { shownSize } from './panelSize';
import { partGrows, partStretch } from './parts';
import { storedPanel } from './partStorage';
import { contentsIn } from './sectionFit';
import { tidySections } from './sections';
import { swatchPanelParts } from './swatchPanelParts';
import { chipsByTitle, tileColumnBoard } from './testBoards';
import { wallEdges, type WallEdge } from './wallRuns';
import { visiblePanels } from './windows';
import { photoshopBoard } from './workspaces';

const pitch = 36;
const screen: View = { width: 1440, height: 900 };

function scene(board: Board, view = screen, cell = pitch): Scene {
  return { board, entries: visiblePanels(cell, board, undefined, false, view, partStretch), pitch: cell, view, editing: false, chipsOf: chipsByTitle };
}

const edgesOf = (board: Board, view = screen) => wallEdges({ ...scene(board, view), stretch: partStretch });
const theEdge = ({ run, seam }: WallEdge) => run.wall === 'right' && seam === undefined;
const theSeam = ({ run, seam }: WallEdge) => run.wall === 'right' && seam === 0;

/** The drag of an edge or seam by pixels to the right and down. */
function pulled(board: Board, which: (edge: WallEdge) => boolean, x: number, y: number, view = screen): Extract<Gesture, { type: 'wall' }> {
  const edge = edgesOf(board, view).find(which)!;
  return { type: 'wall', edge, scene: scene(board, view), pointer: 1, carried: true, start: { x: 700, y: 400 }, point: { x: 700 + x, y: 400 + y } };
}

const pull = (...given: Parameters<typeof pulled>) => tidySections(landing(pulled(...given))!.commit(), partStretch);
const boxes = (board: Board, view = screen, cell = pitch) => new Map(scene(board, view, cell).entries.flatMap(({ frame }) => [...frame.tiles]));
const box = (board: Board, id: string, view = screen) => boxes(board, view).get(id)!;
const right = ({ left, width }: Rect) => left + width;
const bottom = ({ top, height }: Rect) => top + height;
/** A board as it comes back from storage. */
const reloaded = (board: Board): Board => ({ panels: JSON.parse(JSON.stringify(board)).panels.map((panel: unknown) => storedPanel.parse(panel)) });
const withTile = (board: Board, id: string, change: (part: Part) => Part): Board => ({
  panels: board.panels.map((panel) => ({ ...panel, parts: panel.parts.map((part) => (part.id === id ? change(part) : part)) }))
});

const [colours, layers] = ['ps-color-section', 'ps-layers-section'];

describe('the edge of a column of groups', () => {
  it('follows the pointer by every pixel, with all that stretches, and the buttons keep their size', () => {
    const before = boxes(photoshopBoard);

    for (let x = -80; x <= 36; x++) {
      const after = boxes(pull(photoshopBoard, theEdge, x, 0));
      for (const id of [colours, layers, 'ps-picker', 'ps-layers']) {
        expect(after.get(id)!.left, `${id} at ${x}`).toBeCloseTo(before.get(id)!.left + x);
        expect(right(after.get(id)!)).toBeCloseTo(right(before.get(id)!));
      }

      for (const id of ['ps-colors', 'ps-clear', 'ps-adjust']) {
        expect([after.get(id)!.width, after.get(id)!.height]).toEqual([before.get(id)!.width, before.get(id)!.height]);
      }

      // No row leaves a gap: each part follows right after the one before it, and the last ends where the column does.
      for (const row of [['ps-colors', 'ps-clear', 'ps-hex'], ['ps-blend', 'ps-layer-opacity', 'ps-adjust']]) {
        const rects = row.map((id) => after.get(id)!);
        rects.slice(1).forEach((rect, index) => expect(rect.left).toBeCloseTo(right(rects[index]!) + cellGap));
        expect(right(rects.at(-1)!)).toBeCloseTo(right(after.get(colours)!));
      }
    }
  });

  it('has the wheel as wide as the column and as high as wide, until the seam under it is moved', () => {
    for (const x of [-90, -17, 14]) {
      const board = pull(photoshopBoard, theEdge, x, 0);
      const [wheel, section] = [box(board, 'ps-picker'), box(board, colours)];
      expect([wheel.width, wheel.height]).toEqual([expect.closeTo(section.width), expect.closeTo(section.width)]);
      expect(bottom(wheel)).toBeCloseTo(bottom(section));
      const { height } = box(pull(board, theSeam, 0, 30), colours);
      expect(box(pull(pull(board, theSeam, 0, 30), theEdge, -40, 0), colours).height).toBeCloseTo(height);
    }
  });

  it('comes to lie on a pixel of the device, and so do the seams', () => {
    const view = { ...screen, scale: 1.75 };

    for (const [x, y] of [[-10.3, 0], [-47.9, 0], [0, 31.1]] as const) {
      const board = pull(photoshopBoard, x ? theEdge : theSeam, x, y, view);
      const { left, top } = box(board, x ? colours : layers, view);
      const place = x ? left - panelPadding : top - panelPadding;
      expect(Math.abs(place * 1.75 - Math.round(place * 1.75))).toBeLessThan(1e-3);
      expect(Math.abs((x || y) - (x ? left - box(photoshopBoard, colours, view).left : top - box(photoshopBoard, layers, view).top))).toBeLessThan(0.5 / 1.75 + 1e-3);
    }
  });

  it('stops where the drawing or a tile in its way begins, and goes on from there', () => {
    const alone = { panels: photoshopBoard.panels.filter(({ id }) => !['ps-options', 'ps-view', 'ps-tools'].includes(id)) };
    const wide = pull(alone, theEdge, -5000, 0);
    expect(screen.width - box(wide, colours).left).toBeCloseTo(screen.width * 0.6);
    const button: Panel = { id: 'button', at: { x: 0, y: 0 }, parts: [{ id: 'near', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 }, placement: { corner: 'TR', column: 8, row: 12 } }] };
    const beside = { panels: [...photoshopBoard.panels, button] };
    const close = pull(beside, theEdge, -5000, 0);
    expect(box(close, layers).left).toBeCloseTo(right(box(beside, 'near')) + cellGap);
    expect(box(close, 'near')).toEqual(box(beside, 'near'));
  });

  it('works for a column of single tiles and for a bar along the top', () => {
    const wide = pull(tileColumnBoard, theEdge, -17, 0);
    const [before, after] = [boxes(tileColumnBoard), boxes(wide)];
    for (const id of ['ps-picker', 'ps-layers', 'ps-colors', 'ps-blend']) {
      expect(after.get(id)!.left).toBeCloseTo(before.get(id)!.left - 17);
    }

    expect(after.get('ps-adjust')).toEqual(before.get('ps-adjust'));
    const seam = pull(tileColumnBoard, ({ id }) => id === 'right:seam:ps-picker', 0, 13);
    expect(box(seam, 'ps-picker').height).toBeCloseTo(before.get('ps-picker')!.height + 13);
    expect(box(seam, 'ps-layers').top).toBeCloseTo(before.get('ps-layers')!.top + 13);
    expect(bottom(box(seam, 'ps-layers'))).toBeCloseTo(bottom(before.get('ps-layers')!));
  });
});

describe('the seam between two groups', () => {
  it('follows the pointer by every pixel, and what lies under it gives the room', () => {
    const before = box(photoshopBoard, layers);

    for (let y = -70; y <= 200; y += 3) {
      const board = pull(photoshopBoard, theSeam, 0, y);
      const [above, below] = [box(board, colours), box(board, layers)];
      expect(below.top).toBeCloseTo(before.top + (Math.abs(y) <= 5 ? 0 : y));
      expect(bottom(above) + cellGap).toBeCloseTo(below.top);
      expect(bottom(below)).toBeCloseTo(bottom(before));
      expect(bottom(box(board, 'ps-layers'))).toBeCloseTo(bottom(below));
    }
  });

  it('catches where the group over it is as high as what is in it, which it then stays at every width', () => {
    const low = pull(photoshopBoard, theSeam, 0, 60);
    expect(edgeSteps(pulled(low, theSeam, 0, -57)) * pitch).toBeCloseTo(-60);
    expect(edgeSteps(pulled(low, theSeam, 0, -53)) * pitch).toBeCloseTo(-53);
    const back = pull(low, theSeam, 0, -57);
    expect(box(back, colours)).toEqual(box(photoshopBoard, colours));
    const narrow = pull(back, theEdge, 20, 0);
    expect(box(narrow, 'ps-picker').height).toBeCloseTo(box(narrow, 'ps-picker').width);
    expect(bottom(box(narrow, 'ps-picker'))).toBeCloseTo(bottom(box(narrow, colours)));
  });

  it('leaves no row empty between a wheel and the grip of the next group', () => {
    expect(box(photoshopBoard, colours).height).toBe(floatingGripHeight + 7 * pitch - cellGap);
    expect(bottom(box(photoshopBoard, 'ps-picker'))).toBeCloseTo(bottom(box(photoshopBoard, colours)));
  });

  it('keeps the least sizes', () => {
    const [high, low] = [pull(photoshopBoard, theSeam, 0, -5000), pull(photoshopBoard, theSeam, 0, 5000)];
    expect(box(high, 'ps-picker').height).toBeCloseTo(2 * pitch - cellGap);
    expect(box(low, 'ps-layers').height).toBeCloseTo(2 * pitch - cellGap);
  });

  it('goes up and down all of a high screen, where a group has more rows than a part may have, and is kept so', () => {
    const high: View = { width: 3000, height: 2400 };
    const wide = pull(photoshopBoard, theEdge, -400, 0, high);
    const [before, end] = [box(wide, colours, high), bottom(box(wide, layers, high))];
    expect(box(wide, layers, high).height).toBeGreaterThan(36 * pitch);

    for (const y of [-300, 1400]) {
      const board = pull(wide, theSeam, 0, y, high);
      expect(box(board, colours, high).height).toBeCloseTo(before.height + y);
      expect(bottom(box(board, layers, high))).toBeCloseTo(end);
      expect(boxes(reloaded(board), high)).toEqual(boxes(board, high));
      const back = pull(board, theSeam, 0, -y, high);
      expect(box(back, colours, high).height).toBeCloseTo(before.height);
    }
  });
});

describe('a size that is not whole cells', () => {
  const wide = pull(pull(photoshopBoard, theEdge, -40, 0), theSeam, 0, 25);

  it('is kept as it is, beside the whole cells that everything else counts in', () => {
    const { part } = findPart(wide, colours)!;
    expect(part.span).toEqual({ columns: 7, rows: 9 });
    expect(part.size).toEqual({ columns: 7.1111, rows: expect.closeTo((floatingGripHeight + 7 * pitch + 40 + 25) / pitch, 3) });
    expect(boxes(reloaded(wide))).toEqual(boxes(wide));
    expect(findPart(wide, layers)!.part.placement).toEqual({ corner: 'TR', column: 0, row: 9 });
  });

  it('gives way to one that an older version, which knows only whole cells, has made', () => {
    const older = [colours, layers].reduce((board, id) => withTile(board, id, (part) => ({ ...part, span: { ...part.span, columns: 9 } })), reloaded(wide));
    expect(box(older, colours).width).toBe(9 * pitch - cellGap);
    // The height was left alone.
    expect(box(older, colours).height).toBeCloseTo(box(wide, colours).height);
    const lower = withTile(reloaded(wide), colours, (part) => ({ ...part, span: { ...part.span, rows: 10 } }));
    expect(box(lower, colours).height).toBe(10 * pitch - cellGap);
    const set = withTile(photoshopBoard, colours, (part) => ({ ...part, span: { ...part.span, rows: 11 } }));
    expect(box(set, colours).height).toBe(11 * pitch - cellGap);
  });

  it('is that of the whole column when an older version puts a section in it', () => {
    const added: Panel[] = [
      { id: 'tile', at: { x: 0, y: 0 }, parts: [{ id: 'new', kind: 'section', cell: { column: 0, row: 0 }, span: { columns: 7, rows: 4 }, placement: { corner: 'BR', column: 0, row: 0 } }] },
      { id: 'more', at: { x: 0, y: 0 }, floating: true, docked: 'new', parts: swatchPanelParts.slice(1, 4) }
    ];
    expect(box({ panels: [...reloaded(wide).panels, ...added] }, 'new').left).toBeCloseTo(box(wide, colours).left);
  });

  it('is as many cells of another size, on another screen and after turning it', () => {
    const cells = (rect: Rect, cell: number) => [(rect.width + cellGap) / cell, (rect.height + cellGap) / cell];
    const [columns, rows] = cells(box(wide, colours), pitch);
    expect(cells(boxes(wide, screen, 44).get(colours)!, 44)[0]).toBeCloseTo(columns!);
    expect(cells(boxes(wide, screen, 44).get(colours)!, 44)[1]).toBeCloseTo(rows!);

    for (const view of [{ width: 900, height: 1440 }, { width: 1646, height: 1029 }]) {
      const rect = box(wide, colours, view);
      expect([rect.width, rect.height, right(rect)]).toEqual([box(wide, colours).width, box(wide, colours).height, view.width - panelPadding]);
      expect(bottom(box(wide, layers, view))).toBeCloseTo(view.height - panelPadding);
    }
  });

  it('is not used in a board kept before, which looks as it did', () => {
    const plain = withTile(withTile(photoshopBoard, colours, ({ size: _, ...part }) => part), layers, ({ size: _, ...part }) => part);
    const tiles = boxes(plain);
    expect(tiles.get(colours)!.height).toBe(8 * pitch - cellGap);
    expect([...tiles.values()].every(({ left, width }) => Number.isInteger((width + cellGap) / pitch) && Number.isInteger(left))).toBe(true);
    // Once its edge is moved, the section that has just the rows it needs is as high as what is in it.
    expect(box(pull(plain, theEdge, -20, 0), colours).height).toBeCloseTo(box(photoshopBoard, colours).height + 20);
  });

  it('writes nothing for an edge that was not moved', () => {
    expect(sizedBoard(pulled(photoshopBoard, theEdge, 0, 40))).toBe(photoshopBoard);
  });
});

describe('what is in a group at any size', () => {
  const sets = { swatch: swatchPanelParts, layers: layersPanelParts, colours: photoshopBoard.panels.find(({ id }) => id === 'ps-color-panel')!.parts };

  it.each(Object.entries(sets))('has no part over another, and none outside: %s', (_, parts) => {
    for (let columns = 3; columns <= 9; columns += 1 / 7) {
      for (const rows of [undefined, 9.3, 13.37, 24]) {
        const laid = contentsIn(parts, columns, partStretch, rows);
        const { columns: across, rows: down } = partsBounds(laid);
        expect(laid).toHaveLength(parts.length);
        expect(across).toBeLessThanOrEqual(columns + 1e-6);
        expect(down).toBeLessThanOrEqual((rows ?? 99) + 1e-6);
        const small = laid.map((part) => ({ ...part, span: { columns: part.span.columns - 1e-6, rows: part.span.rows - 1e-6 } }));
        expect(small.some((part, i) => small.slice(i + 1).some((other) => overlaps(part, other)))).toBe(false);
        // What stretches both ways is as wide as the group, also where buttons had to be wrapped.
        laid.filter(({ kind }) => kind === 'color:wheel' || kind === 'layers:strip').forEach(({ span }) => expect(span.columns).toBeCloseTo(columns));
      }
    }
  });
});

describe('a floating panel', () => {
  const panel: Panel = { id: 'free', at: { x: 0.3, y: 0.2 }, floating: true, parts: swatchPanelParts };
  const board: Board = { panels: [panel] };
  const stretched = (from: Board, x: number, y: number, dirX: -1 | 0 | 1, dirY: 0 | 1) => {
    const now = scene(from);
    return sizedBoard({ type: 'size', entry: now.entries.find((entry) => entry.panel.id === 'free')!, dirX, dirY, scene: now, pointer: 1, carried: true, start: { x: 0, y: 0 }, point: { x, y } });
  };
  const frame = (of: Board) => scene(of).entries.find((entry) => entry.panel.id === 'free')!.frame.rect;

  it('is stretched by pixels, with its other edges in their places, and keeps that', () => {
    const before = frame(board);

    for (const [x, y] of [[5, 7], [-50, -33], [100, 61]] as const) {
      const after = stretched(board, x, y, 1, 1);
      expect(frame(after)).toMatchObject({ left: before.left, top: before.top, width: expect.closeTo(before.width + x), height: expect.closeTo(before.height + y) });
      expect(frame(reloaded(after))).toEqual(frame(after));
      const { parts } = after.panels[0]!;
      expect(parts.every(({ cell, span }) => [cell.column, cell.row, span.columns, span.rows].every(Number.isInteger))).toBe(true);
    }

    const left = frame(stretched(board, -21, 0, -1, 0));
    expect([left.left, left.width]).toEqual([expect.closeTo(before.left - 21), expect.closeTo(before.width + 21)]);
  });

  it('comes back to the size it had, gets no smaller than its parts and no larger than the screen', () => {
    const wide = stretched(board, 50, 0, 1, 0);
    expect(frame(stretched(wide, -50, 0, 1, 0)).width).toBeCloseTo(frame(board).width);
    expect(shownSize(stretched(board, -5000, 0, 1, 0).panels[0]!, partGrows).columns).toBe(3);
    const large = frame(stretched(board, 5000, 5000, 1, 1));
    expect([right(large), bottom(large)]).toEqual([expect.closeTo(screen.width), expect.closeTo(screen.height)]);
  });

  it('has the size an older version gave its parts', () => {
    const wide = stretched(board, 50, 0, 1, 0);
    const older = { panels: [{ ...wide.panels[0]!, parts: swatchPanelParts.map((part) => (part.id === 'disc' ? { ...part, span: { columns: 10, rows: 6 } } : part)) }] };
    expect(shownSize(older.panels[0]!, partGrows).columns).toBe(10);
  });
});
