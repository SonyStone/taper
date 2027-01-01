import type { NoticePlace } from '../../features/notifications';
import { cellGap, panelPadding } from './grid';
export { cellGap, panelPadding } from './grid';

/** Panel records retain v1–5 identities and metadata. Only folders and floating plates contain a local grid. */
export type Board = {
  panels: Panel[];
  /** Where notifications come up; without it in the place that `noticeRoom` finds between the panels. */
  notices?: NoticePlace;
};
/**
 * How a part stretches: along `columns` and `rows` with the panel or the column it lies in, and at a side wall over all the
 * rows left under it where it `fills`. One with `mostRows` has no use for more of them.
 */
export type Stretch = { columns: boolean; rows: boolean; fills: boolean; mostRows?: number };
/** Tells how a part stretches; nothing for one that keeps its size. */
export type StretchResolver = (part: Pick<Part, 'kind' | 'span' | 'fills'>) => Stretch | undefined;
/** `scale` is how many pixels of the device one CSS pixel has, on which sizes that are not whole cells begin and end. */
export type View = { width: number; height: number; scale?: number };
export type Rect = { left: number; top: number; width: number; height: number };

/**
 * Inward grid distances leave the viewport remainder between opposite anchors. Free placements store a viewport
 * fraction origin (`at`) plus optional whole-cell offsets so multi-tile groups stay rigid across resizes.
 */
export type Placement = ({ corner: 'TL' | 'TR' | 'BL' | 'BR' } & Cell) | ({ at: Point } & Partial<Cell>);

/** Build a free placement from a shared viewport-fraction anchor and optional whole-cell offsets. */
export function freePlacement(at: Point, column = 0, row = 0): Placement {
  return {
    at,
    ...(column !== 0 ? { column } : {}),
    ...(row !== 0 ? { row } : {})
  };
}

/** The optional legacy alignment fields are read only by the v1–5 adapter. */
export type Panel = {
  id: string;
  at: Point;
  parts: Part[];

  /** The size a floating panel was stretched to, in cells that need not be whole; the bounds of `parts` round it, as `Part.size`. */
  size?: Partial<Span>;

  /** The swatch whose transient folder this is. Floating panels are always free panels. */
  owner?: string;

  /** Legacy input only. New placements are stored on each tile. */
  dock?: 'left' | 'right';

  /** View fraction of the docked grid origin. 0 and 1 pin the outer top and bottom edges respectively. */
  dockY?: number;

  /** The neighbour's edge to follow and the fraction along it. `at` remains the fallback if the neighbour disappears. */
  attachment?: {
    target: string;
    side: 'left' | 'right' | 'top' | 'bottom';
    along: number;
    sourcePart?: string;
    targetPart?: string;
  };

  /** A movable plate with a top grip. `at` stores its top-left; empty plates survive unless `removeWhenEmpty` is set. */
  floating?: true;

  /**
   * The name on the panel's header, which a panel taken out of a folder has, with a button to close it. A floating panel
   * without one has only a thin grip, until it lies in a stack.
   */
  title?: string;

  /** The part whose folder this floating panel was taken out of; see `keepFolder`. */
  opener?: string;

  /** Floating panels with the same stack lie in one place as tabs, in the board's order; see `panelStacks.ts`. */
  stack?: string;

  /** The tab of its stack that shows; without one the first does. */
  front?: true;

  /** What this floating panel lies against and goes along with; without it, `at` alone says where it lies. */
  attached?: Attachment;

  /**
   * The section this floating panel lies in, a tile of the board (`sectionKind`). It shows there, sharing the place with the
   * others of its stack as tabs, and `at` stays the place to fall back to without that tile. See `sections.ts`.
   */
  docked?: string;

  /** Its one part was a tile of the board, which it is again once it is left alone in its section. */
  tile?: true;

  /** The pen menu, a floating plate only while the layout is edited; see `penMenu.ts`. */
  pen?: true;

  /** Remove this plate when its last part leaves; absent preserves empty floating plates. */
  removeWhenEmpty?: true;

  /**
   * Where an owned panel lies from its part: its cell (0, 0) this many cells from the part's top-left cell, which may
   * put it over the part. Without it the panel lies beside the part where there is room.
   */
  offset?: Cell;

  /**
   * The stored record of a panel some of whose fields could not be read, with those fields replaced by safe ones
   * (`initial`). Saving writes the record back with the user's changes, so unread fields survive.
   */
  [panelData]?: { record: unknown; repaired: readonly string[]; initial: Record<string, unknown> };
};

/**
 * A floating panel flush to a side of something, at a distance along that side. Every panel of a stack has the same one.
 * It decides where the panel is shown; `at` stays the place to fall back to while the host is not on the board. See
 * `panelPlaces.ts`.
 */
export type Attachment = {
  /**
   * The host: a floating panel, or any tab of its stack; a tile of the board, which stands for the whole run of tiles
   * along the wall it belongs to; or the screen.
   */
  to: { panel: string } | { tile: string } | { screen: true };

  /** The side of the host the panel lies at. It lies inside the screen, and outside any other host. */
  side: Side;

  /** Cells from the start of that side, its top or left end, to the start of the panel; with `end`, between the ends. */
  offset: number;
  end?: true;
};

export type Side = 'left' | 'right' | 'top' | 'bottom';

/** Storage metadata of a repaired panel, a symbol like `partData`. */
export const panelData = Symbol('stored panel data');

/**
 * A part on a panel: what it is (`kind`, see `parts.tsx`), its top-left cell and the cells it covers. A part with
 * several looks keeps the ones the user chose per size (see `looks.ts`).
 */
export type Part = {
  /** Absent for local grids and unconverted legacy records. */
  placement?: Placement;
  id: string;
  kind: string;
  cell: Cell;
  span: Span;

  /** On a tile of the board, the size it was stretched to, which `span` has in whole cells. */
  size?: TileSize;

  /** Restore a wide brush card when its compact toolbar icon is dragged back out. */
  cardSpan?: Span;

  /** At a side wall it takes all the rows left under it, whatever its kind; a section in the place of a part that does. */
  fills?: true;

  /** Look ids by `spanKey` of the size they were chosen at. */
  looks?: Record<string, string>;

  /** Original persisted data, retained across moves and copies, including fields this version cannot read. */
  [partData]?: { record: unknown; invalid: boolean; initial?: Pick<Part, 'id' | 'cell' | 'span'> };
};

/**
 * A size in cells that need not be whole. A section is as high as its `contents` until its height is set. Everything that
 * counts in cells goes by the rounded size beside it, and so does an older version, which may change that one alone: an axis
 * holds only while the two agree. One that is absent is as many whole cells.
 */
export type TileSize = { columns?: number; rows?: number | 'contents' };

/** The kind of a tile of the board that holds floating panels, as the sections of a column at a wall do; see `Panel.docked`. */
export const sectionKind = 'section';

/** Internal storage metadata uses a symbol so future JSON fields cannot be mistaken for it. */
export const partData = Symbol('stored part data');

export type Point = { x: number; y: number };
export type Cell = { column: number; row: number };
export type Span = { columns: number; rows: number };

/**
 * `point` in pixels as fractions of `view`, or `fallback` while the view has no size: a hidden or unlaid-out view
 * reports 0, and a stored `NaN` or `Infinity` would come back as `null`.
 */
export function viewFraction(point: Point, view: { width: number; height: number }, fallback: Point): Point {
  const x = point.x / view.width;
  const y = point.y / view.height;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : fallback;
}

/** The largest span of a part in either direction. A section of a column may have more rows, as many as the screen. */
export const maxSpan = 36;

/** Height of the grip strip, outside the tile grid. */
export const floatingGripHeight = 16;

/** Height of a panel's header, outside the tile grid: its name or tabs, which move it, and Close. */
export const panelHeaderHeight = 28;

/** The room of Close at the right end of a header, in CSS pixels. */
export const closeWidth = 30;

/** The width of each of `count` tabs in a header `width` wide, in CSS pixels. */
export function tabWidth(width: number, count: number) {
  return Math.min(110, Math.max(1, width - closeWidth) / count);
}

/** Whether a panel has a header in place of the thin grip: a folder, a panel taken out of one, and a tab. */
export function hasHeader({ owner, title, stack }: Pick<Panel, 'owner' | 'title' | 'stack'>) {
  return [owner, title, stack].some((mark) => mark !== undefined);
}

/** Height of what `panel` is held by, above its tiles. */
export function handleHeight(panel: Panel) {
  return hasHeader(panel) ? panelHeaderHeight : panel.floating ? floatingGripHeight : 0;
}

/**
 * A way a part can be pushed. Only right and down: a push then never moves a panel's parts toward the top or left,
 * so a panel grows only on its right and bottom, and one lying at the view's right or bottom edge is the only kind
 * that shifts on screen.
 */
export type Direction = 'right' | 'down';

/**
 * Puts `moving` among `parts` (replacing the part of the same id) and pushes every part it would overlap out of its
 * way: `way` picks the direction for each part `moving` overlaps (by default the shorter way, see `shorterWay`), and
 * parts a pushed part then overlaps move on in the same direction. `moving` itself stays where it is asked to be.
 * Keeps the parts' order.
 */
export function placePart(
  parts: readonly Part[],
  moving: Part,
  way: (part: Part, moving: Part) => Direction = shorterWay
) {
  return pushNeighbours(parts, [moving], way);
}

function pushNeighbours(parts: readonly Part[], moving: Part[], way: (part: Part, moving: Part) => Direction) {
  const placed = new Map([...parts, ...moving].map((part) => [part.id, part]));
  const fixed = new Set(moving.map((part) => part.id));
  const queue: { id: string; direction?: Direction }[] = moving.map(({ id }) => ({ id }));

  // Pushes only move away from their pusher, so the queue drains; the guard only stops a malformed board.
  for (let guard = 0; queue.length > 0 && guard < 10_000; guard++) {
    const { id, direction } = queue.shift()!;
    const pusher = placed.get(id)!;

    for (const other of [...placed.values()]) {
      if (other.id === pusher.id || fixed.has(other.id) || !overlaps(other, pusher)) {
        continue;
      }

      const toward = direction ?? way(other, pusher);
      placed.set(other.id, { ...other, cell: pushedCell(other, pusher, toward) });
      queue.push({ id: other.id, direction: toward });
    }
  }

  return [...placed.values()];
}

/**
 * Gives part `id` a new `span` from its top-left cell, clamped to 1…`maxSpan`. Parts in the way are pushed right
 * or down, the ways a corner handle drags: right when they lie beside the part's old rows, down when they lie
 * under its old columns, and the shorter way when they lie diagonally.
 */
export function resizePart(parts: readonly Part[], id: string, span: Span) {
  const part = parts.find((candidate) => candidate.id === id);

  if (!part) {
    return [...parts];
  }

  const clamped = { columns: clampSpan(span.columns), rows: clampSpan(span.rows) };
  return placePart(parts, { ...part, span: clamped }, (other, grown) => {
    if (bandsMeet(other.cell.row, other.span.rows, part.cell.row, part.span.rows)) {
      return 'right';
    }

    if (bandsMeet(other.cell.column, other.span.columns, part.cell.column, part.span.columns)) {
      return 'down';
    }

    return shorterWay(other, grown);
  });
}

/** The cells `parts` cover together; one empty cell at (0, 0) for none. */
export function partsBounds(parts: readonly Part[]) {
  if (parts.length === 0) {
    return { column: 0, row: 0, columns: 1, rows: 1 };
  }

  const column = Math.min(...parts.map((part) => part.cell.column));
  const row = Math.min(...parts.map((part) => part.cell.row));
  const right = Math.max(...parts.map((part) => part.cell.column + part.span.columns));
  const bottom = Math.max(...parts.map((part) => part.cell.row + part.span.rows));

  return { column, row, columns: right - column, rows: bottom - row };
}

/** `parts` moved so that their bounds start at cell (0, 0). */
export function fromOrigin(parts: readonly Part[]) {
  const bounds = partsBounds(parts);
  return parts.map((part) => ({
    ...part,
    cell: { column: part.cell.column - bounds.column, row: part.cell.row - bounds.row }
  }));
}

/**
 * Display geometry in board-local CSS pixels. Tile rectangles include any final partial stretch row. `grip` is what the
 * panel is held by: a thin grip, or with `header` a bar with its name or tabs.
 */
export type PanelFrame = { origin: Point; rect: Rect; regions: Rect[]; tiles: Map<string, Rect>; grip?: Rect; header?: true };

/** Frame a local grid. A header is as wide as the panel; a grip follows the longest run on the first occupied row. */
export function frameAt(pitch: number, panel: Panel, origin: Point, editing = true): PanelFrame {
  const bounds = partsBounds(panel.parts);
  const handle = handleHeight(panel);
  const empty = !panel.parts.length;
  const rect = {
    left: origin.x + bounds.column * pitch - panelPadding,
    top: origin.y + bounds.row * pitch - panelPadding - handle,
    width: (empty ? 3 : bounds.columns) * pitch + rim,
    height: empty && handle && !editing ? handle + panelPadding : bounds.rows * pitch + rim + handle
  };
  const tiles = new Map(
    panel.parts.map(({ id, cell, span }) => [
      id,
      {
        left: origin.x + cell.column * pitch,
        top: origin.y + cell.row * pitch,
        width: span.columns * pitch - cellGap,
        height: span.rows * pitch - cellGap
      }
    ])
  );
  const regions = [...tiles.values()].map(padded);

  if (empty) {
    regions.push(rect);
  }

  if (!handle) {
    return { origin, rect, tiles, regions };
  }

  if (hasHeader(panel)) {
    const grip = { left: rect.left, top: rect.top, width: rect.width, height: handle };
    regions.push({ ...grip, height: handle + panelPadding });
    return { origin, rect, tiles, regions, grip, header: true };
  }

  const runs: Rect[] = [];

  for (const box of regions.filter((r) => Math.abs(r.top - rect.top - handle) < 0.01).sort((a, b) => a.left - b.left)) {
    const last = runs.at(-1);

    if (last && box.left <= last.left + last.width) {
      last.width = Math.max(last.width, box.left + box.width - last.left);
    } else {
      runs.push({ ...box });
    }
  }

  const top = runs.sort((a, b) => b.width - a.width)[0] ?? rect;
  const grip = { left: top.left, top: rect.top, width: top.width, height: handle + panelPadding };

  if (!empty) {
    regions.push({ ...grip, height: grip.height + panelPadding });
  }

  return { origin, rect, tiles, regions, grip };
}

/** `frame` moved by `move`. */
export function movedFrame(frame: PanelFrame, move: Point): PanelFrame {
  const moved = (rect: Rect) => movedRect(rect, move);
  return {
    origin: { x: frame.origin.x + move.x, y: frame.origin.y + move.y },
    rect: moved(frame.rect),
    regions: frame.regions.map(moved),
    tiles: new Map([...frame.tiles].map(([id, rect]) => [id, moved(rect)])),
    ...(frame.grip && { grip: moved(frame.grip) }),
    ...(frame.header && { header: true })
  };
}

export function movedRect(rect: Rect, { x, y }: Point): Rect {
  return { ...rect, left: rect.left + x, top: rect.top + y };
}

/** Position a floating plate by its top left, or recover the cell origin for old stored records. */
export function panelFrame(pitch: number, panel: Panel, view: View, editing = true) {
  const { rect } = frameAt(pitch, panel, { x: 0, y: 0 }, editing);
  const axis = (at: number, start: number, size: number, extent: number) =>
    clamp(at * extent + (panel.floating ? 0 : start), extent - size) - start;
  return frameAt(
    pitch,
    panel,
    { x: axis(panel.at.x, rect.left, rect.width, view.width), y: axis(panel.at.y, rect.top, rect.height, view.height) },
    editing
  );
}

/** Grow a tile to its plate footprint. Adjacent cells share their padding. */
export function padded(r: Rect): Rect {
  return {
    left: r.left - panelPadding,
    top: r.top - panelPadding,
    width: r.width + 2 * panelPadding,
    height: r.height + 2 * panelPadding
  };
}

/** Extra plate width or height beyond `cells * pitch` (padding on both sides minus one trailing cell gap). */
export const rim = 2 * panelPadding - cellGap;

/** The cells that `length` CSS pixels of a tile take with the gap after them, which need not be whole. */
export function cellsIn(length: number, pitch: number) {
  return Math.round(((length + cellGap) / pitch) * 1e6) / 1e6;
}

/** `exact` while `whole` is that size rounded, else `whole`; see `TileSize`. */
export function agreed(exact: number | undefined, whole: number) {
  return exact !== undefined && Math.abs(exact - whole) <= 0.5 + 1e-6 ? exact : whole;
}

/** Whole grid cells that fit inside `length` CSS pixels after subtracting the outer plate rim; at least 1. */
export function capacity(length: number, pitch: number) {
  return Math.max(1, Math.floor((length - rim) / pitch));
}

/** Clamp `value` into `[0, limit]`, pinning to `0` when `limit` is negative. */
export function clamp(value: number, limit: number) {
  return Math.max(0, Math.min(value, limit));
}

/**
 * Where a box of `size` goes beside `anchor`: to its right, else its left, else below or above it, and always inside
 * `area` (defaulting to `view`). Popups and owned panels go there: over other parts, but never over the part that
 * opened them.
 */
export function besideRect(
  anchor: Rect,
  size: { width: number; height: number },
  view: { width: number; height: number },
  area?: Rect
) {
  const gap = 10;
  const bounds = area ?? { left: 0, top: 0, width: view.width, height: view.height };
  const boundsRight = bounds.left + bounds.width;
  const boundsBottom = bounds.top + bounds.height;
  const right = anchor.left + anchor.width;
  const bottom = anchor.top + anchor.height;
  const clampX = (x: number) =>
    Math.max(bounds.left + 4, Math.min(Math.max(bounds.left + 4, boundsRight - size.width - 4), x));
  const clampY = (y: number) =>
    Math.max(bounds.top + 4, Math.min(Math.max(bounds.top + 4, boundsBottom - size.height - 4), y));
  const middleY = clampY(anchor.top + anchor.height / 2 - size.height / 2);

  if (right + gap + size.width <= boundsRight) {
    return { x: Math.max(bounds.left + 4, right + gap), y: middleY };
  }

  if (anchor.left - gap - size.width >= bounds.left) {
    return { x: Math.min(boundsRight - size.width - 4, anchor.left - gap - size.width), y: middleY };
  }

  const x = clampX(anchor.left + anchor.width / 2 - size.width / 2);
  return bottom + gap + size.height <= boundsBottom
    ? { x, y: Math.max(bounds.top + 4, bottom + gap) }
    : { x, y: clampY(anchor.top - gap - size.height) };
}

/**
 * The top-left corner of a panel of `size` that a control at `anchor` opened: beside a control in a column at the
 * board's side and under one in a strip along its top, where there is room, so that the controls next to it stay in
 * reach. A place without a size, as the pen's, has the panel beside it.
 */
export function placeBeside(anchor: Rect, size: View, view: View, area: Rect) {
  const gap = 8;
  const under = anchor.top + anchor.height + gap;
  const inStrip = anchor.top < Math.min(anchor.left, view.width - anchor.left - anchor.width);
  return inStrip && anchor.height > 0 && under + size.height <= view.height - gap
    ? { x: Math.max(0, Math.min(Math.max(area.left, anchor.left), view.width - size.width - gap)), y: under }
    : besideRect(anchor, size, view, area);
}

/** The cell whose top-left corner is nearest to `point`, on a grid whose cell (0, 0) starts at `origin`. */
export function nearestCell(pitch: number, origin: Point, point: Point): Cell {
  return { column: Math.round((point.x - origin.x) / pitch), row: Math.round((point.y - origin.y) / pitch) };
}

/** The span a part dragged by its corner gets after the pointer moved `delta` CSS pixels from `from`. */
export function spanAfter(pitch: number, from: Span, delta: Point): Span {
  return {
    columns: clampSpan(from.columns + Math.round(delta.x / pitch)),
    rows: clampSpan(from.rows + Math.round(delta.y / pitch))
  };
}

/** `board` with `panel` replaced by `next`, or removed when `next` has no parts left and no grip strip. */
export function replacePanel(board: Board, id: string, next: Panel): Board {
  return {
    ...board,
    panels: board.panels.flatMap((panel) =>
      panel.id !== id ? [panel] : next.parts.length > 0 || (next.floating && !next.removeWhenEmpty) ? [next] : []
    )
  };
}

/** `board` with `next` in place of the panel of its id, or added after the others; an empty panel without a handle goes. */
export function putPanel(board: Board, next: Panel): Board {
  if (board.panels.some((panel) => panel.id === next.id)) {
    return replacePanel(board, next.id, next);
  }

  return next.parts.length > 0 || next.floating ? { ...board, panels: [...board.panels, next] } : board;
}

/** Move a rigid group to a cell. Only occupied tiles push their neighbours. */
export function placeBlock(parts: readonly Part[], block: readonly Part[], cell: Cell) {
  const moving = fromOrigin(block).map((part) => ({
    ...part,
    cell: { column: cell.column + part.cell.column, row: cell.row + part.cell.row }
  }));
  return pushNeighbours(parts, moving, shorterWay);
}

/** The panel part `owner` opens, if it has one. */
export function ownedPanel(board: Board, owner: string) {
  return board.panels.find((panel) => panel.owner === owner);
}

/** `board` without the panels of parts no longer on it, nor the panels of parts on those. */
export function pruneOwned(board: Board): Board {
  let current = board;

  for (;;) {
    const parts = new Set(current.panels.flatMap((panel) => panel.parts.map((part) => part.id)));
    const kept = current.panels.filter((panel) => panel.owner === undefined || parts.has(panel.owner));

    if (kept.length === current.panels.length) {
      return current;
    }

    current = { ...current, panels: kept };
  }
}

/** `board` without part `id`; an empty panel without a grip strip goes too. */
export function removePart(board: Board, id: string): Board {
  return {
    ...board,
    panels: board.panels.flatMap((panel) => {
      const parts = panel.parts.filter((part) => part.id !== id);
      return parts.length === 0 && (!panel.floating || panel.removeWhenEmpty)
        ? []
        : [parts.length === panel.parts.length ? panel : { ...panel, parts }];
    })
  };
}

/** The part `id` and the panel it lies on, if any. */
export function findPart(board: Board, id: string) {
  for (const panel of board.panels) {
    const part = panel.parts.find((candidate) => candidate.id === id);

    if (part) {
      return { panel, part };
    }
  }

  return undefined;
}

/** A fresh id for a new panel or part. */
export function newId(prefix: string) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function bandsMeet(start: number, length: number, otherStart: number, otherLength: number) {
  return start < otherStart + otherLength && otherStart < start + length;
}

/** True when two parts claim at least one common cell. */
export function overlaps(a: Part, b: Part) {
  return (
    a.cell.column < b.cell.column + b.span.columns &&
    b.cell.column < a.cell.column + a.span.columns &&
    a.cell.row < b.cell.row + b.span.rows &&
    b.cell.row < a.cell.row + a.span.rows
  );
}

/** The way `part` gets clear of `pusher` by fewer cells: right or down, right on a tie. */
export function shorterWay(part: Part, pusher: Part): Direction {
  const right = pushedCell(part, pusher, 'right').column - part.cell.column;
  const down = pushedCell(part, pusher, 'down').row - part.cell.row;
  return down < right ? 'down' : 'right';
}

/** Where `part` lands when pushed just clear of `pusher` toward `direction`. */
function pushedCell(part: Part, pusher: Part, direction: Direction): Cell {
  switch (direction) {
    case 'right':
      return { ...part.cell, column: pusher.cell.column + pusher.span.columns };
    case 'down':
      return { ...part.cell, row: pusher.cell.row + pusher.span.rows };
  }
}

function clampSpan(value: number) {
  return Math.max(1, Math.min(maxSpan, Math.round(value)));
}

/** Count inward from a chosen viewport corner, clamping an overshoot to the wall. */
export function cornerAt(rect: Rect, pitch: number, view: View, right: boolean, bottom: boolean): Placement {
  const cells = (n: number) => Math.max(0, Math.round((n - panelPadding) / pitch));

  return {
    corner: bottom ? (right ? 'BR' : 'BL') : right ? 'TR' : 'TL',
    column: cells(right ? view.width - rect.left - rect.width : rect.left),
    row: cells(bottom ? view.height - rect.top - rect.height : rect.top)
  };
}
