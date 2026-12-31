import {
  cellGap,
  newId,
  panelPadding,
  sectionKind,
  tabWidth,
  viewFraction,
  type Board,
  type Panel,
  type Part,
  type Point,
  type Rect,
  type StretchResolver
} from './board';
import { distanceTo } from './boardView/boardGeometry';
import { raisePanels, placedAt, stackPanels } from './panelStacks';
import { corneredAt, docked, follows, inColumn, isSection, leastColumns, leastRows, rowsFor, withRows, type Cornered } from './sectionFit';
import type { VisiblePanelEntry } from './windows';
import { cornerOf, runRect, upright, wallRuns, type WallRun, type WallScene } from './wallRuns';

/*
 * Panels as parts of a column at a side wall. A section is a tile of the board like its neighbours, so the column gives it
 * room and resizes it as it does them; the floating panels put in it say so (`Panel.docked`) and keep all they had over the
 * drawing, to which they return as they were. A tile that another panel is dropped on becomes the first tab of a section
 * in its place, and that tile again when it is left alone there.
 */

/** Where a dragged panel would go: with others as a tab, before a band of tiles of a column, or back where it came from. */
export type Dock =
  | { kind: 'tabs'; entry: VisiblePanelEntry; /** Over the header, where the pointer chooses the place among the tabs. */ header: boolean }
  | { kind: 'tile'; part: Part; tile: Rect; run: WallRun }
  | { kind: 'between'; run: WallRun; band: number }
  | { kind: 'stay'; tile: Rect };

/** A place on the screen, in board pixels, over which the pointer puts what it drags into `dock`. */
export type DockZone = { rect: Rect; dock: Dock };

/** What shows where a panel would go: the area it joins, and a line where it comes between others. */
export type DockMark = { rect: Rect; line: boolean };

/**
 * The zones for the panels `moving`, those that win where two meet first. The header of any panel takes them as tabs. In a
 * column at a side wall so does the rest of a section, and a tile that stretches both ways; between those, and at the ends
 * of the column, they become a section of their own. Buttons and rows of small fields take nothing.
 */
export function dockZones(scene: WallScene, moving: ReadonlySet<string>): DockZone[] {
  const headers = scene.entries
    .toReversed()
    .filter(({ panel, tabs = [panel], frame, called, section }) => panel.floating && !panel.pen && !called && !section && frame.grip && !tabs.every(({ id }) => moving.has(id)))
    .map((entry): DockZone => ({ rect: grown(entry.frame.grip!, headerReach), dock: { kind: 'tabs', entry, header: true } }));
  return [...headers, ...columnsOf(scene).flatMap((run) => columnZones(scene, run, moving))];
}

/**
 * The zone at `point`. The one it was over before, `current`, stays while it is found a little to any side of the pointer, so
 * a hand at a border changes nothing.
 */
export function dockAt(zones: readonly DockZone[], point: Point, current?: DockZone): DockZone | undefined {
  const found = (x: number, y: number) => zones.find(({ rect }) => distanceTo({ x: point.x + x, y: point.y + y }, rect) === 0);
  const near = [[0, -hold], [0, hold], [-hold, 0], [hold, 0]] as const;
  return current && near.some(([x, y]) => found(x, y) === current) ? current : found(0, 0);
}

/** What to mark for `dock` while the pointer is at `point`. */
export function dockMarks(dock: Dock, point: Point, { view }: Pick<WallScene, 'view'>): DockMark[] {
  switch (dock.kind) {
    case 'tabs': {
      const { frame, tabs, panel, section } = dock.entry;
      const grip = frame.grip!;
      const count = (tabs ?? [panel]).length;
      const left = grip.left + tabIndex(dock, point) * tabWidth(grip.width, count);
      const caret = { ...grip, left: Math.min(left, grip.left + grip.width - markWidth / 2) - markWidth / 2, width: markWidth };
      return [{ rect: section ? frame.rect : grip, line: false }, { rect: caret, line: true }];
    }

    case 'between': {
      const { run, band } = dock;
      const plate = runRect(run, view);
      const middle = edgeBefore(run, band);
      const top = Math.max(0, Math.min(view.height - markWidth, middle - markWidth / 2));
      return [{ rect: { left: plate.left + panelPadding, width: plate.width - 2 * panelPadding, top, height: markWidth }, line: true }];
    }

    default:
      return [{ rect: dock.tile, line: false }];
  }
}

/** `scene.board`, which has every placement stored, with the panels `ids`, a whole stack or one of its tabs, put into `dock`. */
export function dockPanels(scene: WallScene, ids: readonly string[], dock: Dock, point: Point): Board {
  const { board, stretch, pitch, view } = scene;

  switch (dock.kind) {
    case 'stay':
      return board;
    case 'tabs':
      return grownSection(stackPanels(board, ids, dock.entry.panel.id, tabIndex(dock, point)), dock.entry.panel.docked, stretch);
    case 'tile': {
      const { part, tile, run } = dock;
      const stored = tilesOf(board).find(({ id }) => id === part.id)!;
      const { placement: _, ...own } = stored;
      const placement = corneredAt(stored) ?? cornerOf({ part, rect: tile }, scene) ?? corner(tile, scene, run.wall === 'right');
      const fills = !!stretch(stored)?.fills;
      const rows = stored.span.rows + (fills ? 0 : 1);
      const section: Part = {
        id: newId('section'),
        kind: sectionKind,
        cell: stored.cell,
        span: { columns: columnsIn(run, pitch), rows: stored.span.rows },
        placement,
        ...(fills && { fills })
      };
      const panel: Panel = {
        id: newId('panel'),
        at: viewFraction({ x: tile.left - panelPadding, y: tile.top - panelPadding }, view, { x: 0, y: 0 }),
        floating: true,
        tile: true,
        docked: section.id,
        parts: [{ ...own, cell: { column: 0, row: 0 } }]
      };
      const tiles = withTiles(board, (parts) => withRows(parts.map((one) => (one.id === part.id ? section : one)), new Map([[section.id, rows]])));
      const placed = rehung({ ...tiles, panels: [...tiles.panels, panel] }, part.id, section.id);
      return grownSection(stackPanels(placed, ids, panel.id, 1), section.id, stretch);
    }

    case 'between': {
      const { board: placed, section } = sectionBefore(scene, dock, board.panels.filter(({ id }) => ids.includes(id)));
      const raised = raisePanels(placed, ids);
      const alone = ids.length === 1;
      return {
        ...raised,
        panels: raised.panels.map((panel) => {
          if (!ids.includes(panel.id)) {
            return panel;
          }

          const { stack: _, front: __, ...single } = panel;
          return { ...placedAt(alone ? single : panel, panel.at), docked: section };
        })
      };
    }
  }
}

/**
 * `board` without sections that nothing lies in any more, whose rows the column takes back, and with a tile that is alone in
 * its section in the column again. What was attached to one of them is attached to what stands there now.
 */
export function tidySections(board: Board, stretch: StretchResolver): Board {
  let current = board;

  for (const section of tilesOf(board).filter(isSection)) {
    const [first, ...others] = docked(current, section.id);
    const shown = tilesOf(current).find(({ id }) => id === section.id)!;

    if (!first) {
      const at = corneredAt(shown)?.row ?? 0;
      const neighbour = tilesOf(current)
        .filter((part) => part !== shown && inColumn(part, shown))
        .map((part) => ({ part, same: corneredAt(part)!.corner === corneredAt(shown)!.corner, distance: Math.abs(corneredAt(part)!.row - at) }))
        .sort((a, b) => Number(b.same) - Number(a.same) || a.distance - b.distance)[0];
      current = withTiles(neighbour ? rehung(current, section.id, neighbour.part.id) : current, (parts) => withRows(parts, new Map([[section.id, 0]])));
      continue;
    }

    const [part, ...more] = first.parts;

    // A tile that fills its column does so downwards, so at the lower end it stays in a section.
    if (others.length > 0 || !first.tile || !part || more.length > 0 || (stretch(part)?.fills && corneredAt(shown)?.corner.startsWith('B'))) {
      continue;
    }

    // It has the height again that it had before; the rows of one that fills its column are what it has elsewhere.
    const tiles = withTiles(current, (parts) =>
      withRows(parts, shown.fills ? new Map() : new Map([[section.id, part.span.rows]])).map((one) =>
        one.id === section.id
          ? { ...part, cell: one.cell, span: { ...part.span, columns: one.span.columns }, ...(one.placement && { placement: one.placement }) }
          : one
      )
    );
    current = rehung({ ...tiles, panels: tiles.panels.filter(({ id }) => id !== first.id) }, section.id, part.id);
  }

  return current;
}

/** Makes a section high enough for what lies in it now. One that fills its column is as high as that lets it be. */
function grownSection(board: Board, id: string | undefined, stretch: StretchResolver): Board {
  const section = tilesOf(board).find((part) => part.id === id);

  if (!section || section.fills) {
    return board;
  }

  const least = leastRows(docked(board, section.id), section.span.columns, stretch);
  return least <= section.span.rows ? board : withTiles(board, (parts) => withRows(parts, new Map([[section.id, least]])));
}

/**
 * The board with an empty section for `panels` before a band of a column, or at its end: in a column that a tile fills, at
 * the bottom of the screen. It has the rows its panels ask for, of which it shows as many as there is room for.
 */
function sectionBefore(scene: WallScene, { run, band }: Extract<Dock, { kind: 'between' }>, panels: readonly Panel[]) {
  const { stretch, pitch, view } = scene;
  const stands = run.bands.flat();
  const places = new Map(stands.map((stand) => [stand.part.id, cornerOf(stand, scene) ?? corner(stand.rect, scene, run.wall === 'right')]));
  const board = withTiles(scene.board, (parts) => parts.map((part) => (corneredAt(part) || !places.has(part.id) ? part : { ...part, placement: places.get(part.id)! })));
  const tiles = new Map(tilesOf(board).map((part) => [part.id, part]));
  const inBand = (stands: WallRun['bands'][number] | undefined) => (stands ?? []).flatMap(({ part }) => tiles.get(part.id) ?? []);
  const [before, after] = [inBand(run.bands[band - 1]), inBand(run.bands[band])];
  const strip = stands.some(({ part }) => stretch(part)?.fills);
  const columns = columnsIn(run, pitch);
  const rows = rowsFor(panels, columns, stretch);
  const fills = !strip && after.length === 0 && panels.some(({ parts }) => parts.some((part) => stretch(part)?.fills));
  const side = run.wall === 'right' ? 'R' : 'L';
  const fromTop = after.length > 0 ? fromCorner(after, 'T') : strip ? [] : fromCorner(before, 'T');
  const fromBottom = fromCorner(after, 'B');
  const placement: Cornered =
    fromTop.length > 0
      ? { corner: `T${side}`, column: 0, row: after.length > 0 ? Math.min(...fromTop.map(({ row }) => row)) : Math.max(...fromTop.map(({ end }) => end)) }
      : { corner: `B${side}`, column: 0, row: Math.max(0, ...fromBottom.map(({ end }) => end)) };
  // A thin tile in that place stands for the section while the rest makes room for it.
  const section: Part = {
    id: newId('section'),
    kind: sectionKind,
    cell: { column: 0, row: 0 },
    span: { columns, rows: 0 },
    placement,
    ...(fills && { fills })
  };
  const moved = withTiles(board, (parts) =>
    parts.map((part) => (follows(part, section) ? { ...part, placement: { ...corneredAt(part)!, row: corneredAt(part)!.row + rows } } : part))
  );
  const record: Panel = { id: newId('panel'), at: viewFraction({ x: runRect(run, view).left, y: edgeBefore(run, band) }, view, { x: 0, y: 0 }), parts: [{ ...section, span: { columns, rows } }] };
  return { board: { ...moved, panels: [...moved.panels, record] }, section: section.id };
}

/** The runs of tiles at the side walls that take sections: wide enough for a header, and columns rather than ends of a bar. */
function columnsOf(scene: WallScene) {
  return wallRuns(scene.entries, scene.view).filter(
    (run) =>
      upright(run.wall) &&
      columnsIn(run, scene.pitch) >= leastColumns &&
      (run.to - run.from >= run.depth - panelPadding || run.bands.some((_, band) => takes(scene, run, band)))
  );
}

function columnZones(scene: WallScene, run: WallRun, moving: ReadonlySet<string>): DockZone[] {
  const { entries, pitch, view } = scene;
  const plate = runRect(run, view);
  const across = (top: number, bottom: number): Rect => ({ left: plate.left, width: plate.width, top, height: bottom - top });
  const headers: DockZone[] = [];
  const bodies: DockZone[] = [];
  /** How far into a band the place beside it reaches, and whether the band is where what is dragged comes from. */
  const reaches: { up: number; down: number; own?: Rect }[] = run.bands.map(() => ({ up: seamReach, down: seamReach }));

  run.bands.forEach((stands, band) => {
    const taker = takes(scene, run, band);

    if (!taker) {
      return;
    }

    const { part, rect } = stands[0]!;
    const quarter = Math.max(seamReach, Math.min(tileReach, rect.height / 4));

    if (taker === 'tile') {
      reaches[band] = { up: quarter, down: quarter };
      bodies.push({ rect: across(rect.top, rect.top + rect.height), dock: { kind: 'tile', part, tile: rect, run } });
      return;
    }

    const entry = entries.find(({ section }) => section?.id === part.id);

    if (!entry || (entry.tabs ?? [entry.panel]).every(({ id }) => moving.has(id))) {
      reaches[band] = { up: 0, down: 0, own: rect };
      bodies.push({ rect: across(rect.top, rect.top + rect.height), dock: { kind: 'stay', tile: rect } });
      return;
    }

    reaches[band] = { up: rowsIn(rect, pitch) > 1 ? quarter : headerRim, down: headerRim };
    headers.push({ rect: across(rect.top + headerRim, rect.top + pitch - (rowsIn(rect, pitch) > 1 ? 0 : headerRim)), dock: { kind: 'tabs', entry, header: true } });
    bodies.push({ rect: across(rect.top, rect.top + rect.height), dock: { kind: 'tabs', entry, header: false } });
  });

  const seams = [...run.bands, undefined].flatMap((_, band): DockZone[] => {
    const [above, below] = [reaches[band - 1], reaches[band]];
    const inside = band > 0 && band < run.bands.length;

    // Buttons that lie row on row belong together.
    if (inside && !takes(scene, run, band - 1) && !takes(scene, run, band)) {
      return [];
    }

    const edge = edgeBefore(run, band);
    const top = above ? edge - above.up - cellGap / 2 : 0;
    const bottom = below ? edge + below.down + cellGap / 2 : Math.min(view.height, edge + endReach * pitch);
    const own = above?.own ?? below?.own;
    return [{ rect: across(Math.max(0, top), bottom), dock: own ? { kind: 'stay', tile: own } : { kind: 'between', run, band } }];
  });

  return [...headers, ...seams, ...bodies];
}

/** What the tile that has a band of a column to itself makes of a panel dropped on it, if it takes one. */
function takes({ stretch }: WallScene, run: WallRun, band: number) {
  const [stand, ...others] = run.bands[band]!;

  if (!stand || others.length > 0 || Math.abs(stand.far - run.depth) > 0.5) {
    return undefined;
  }

  const { part } = stand;
  const { columns, rows } = stretch(part) ?? {};
  return isSection(part) ? 'section' : columns && rows && part.span.rows > 1 ? 'tile' : undefined;
}

/** Before which of the other tabs of a header a panel at `point` would lie; over the rest of the panel, after all of them. */
function tabIndex({ entry: { panel, tabs = [panel], frame }, header }: Extract<Dock, { kind: 'tabs' }>, { x }: Point) {
  const { left, width } = frame.grip!;
  return header ? Math.max(0, Math.min(tabs.length, Math.round((x - left) / tabWidth(width, tabs.length)))) : tabs.length;
}

/** The middle of the gap before a band of `run`, or of the one after the last. */
function edgeBefore(run: WallRun, band: number) {
  const next = run.bands[band];
  return next ? Math.min(...next.map(({ from }) => from)) - cellGap / 2 : run.to + cellGap / 2;
}

function fromCorner(parts: readonly Part[], edge: 'T' | 'B') {
  return parts.flatMap((part) => {
    const at = corneredAt(part);
    return at?.corner.startsWith(edge) ? [{ row: at.row, end: at.row + part.span.rows }] : [];
  });
}

/** The nearest place on the grid of the corner at the top of a side wall. */
function corner(rect: Rect, { pitch }: WallScene, right: boolean): Cornered {
  return { corner: right ? 'TR' : 'TL', column: 0, row: Math.max(0, Math.round((rect.top - panelPadding) / pitch)) };
}

/** The tiles of the board. */
function tilesOf(board: Board) {
  return board.panels.flatMap((panel) => (panel.floating || panel.owner !== undefined ? [] : panel.parts));
}

/** `board` with its tiles changed; one that `change` leaves out is gone, and a record of tiles without any too. */
function withTiles(board: Board, change: (parts: Part[]) => Part[]): Board {
  const before = tilesOf(board);
  const changed = change(before);
  /** A tile that another takes the place of is followed by it: they are in the same order. */
  const next = new Map(changed.length === before.length ? before.map(({ id }, index) => [id, changed[index]!]) : changed.map((part) => [part.id, part]));
  return {
    ...board,
    panels: board.panels.flatMap((panel) => {
      if (panel.floating || panel.owner !== undefined || panel.parts.length === 0) {
        return [panel];
      }

      const parts = panel.parts.flatMap(({ id }) => next.get(id) ?? []);
      return parts.length > 0 ? [{ ...panel, parts }] : [];
    })
  };
}

/** `board` with what is attached to tile `from` attached to `to`. */
function rehung(board: Board, from: string, to: string): Board {
  return {
    ...board,
    panels: board.panels.map((panel) =>
      panel.attached && 'tile' in panel.attached.to && panel.attached.to.tile === from ? { ...panel, attached: { ...panel.attached, to: { tile: to } } } : panel
    )
  };
}

function grown(rect: Rect, by: number): Rect {
  return { left: rect.left - by, top: rect.top - by, width: rect.width + 2 * by, height: rect.height + 2 * by };
}

const columnsIn = (run: WallRun, pitch: number) => Math.round((run.depth - panelPadding + cellGap) / pitch);
const rowsIn = (rect: Rect, pitch: number) => Math.floor((rect.height + cellGap + 0.5) / pitch);

/** How near the header of a panel over the drawing, in CSS pixels, a carried panel joins it. */
const headerReach = 6;
/** How far past its border, in CSS pixels, a zone keeps the pointer. */
const hold = 8;
/** How far into the band beside it, in CSS pixels, a place between two reaches: into buttons, and at most into a tile. */
const seamReach = 12;
const tileReach = 32;
/** The upper edge of a header, in CSS pixels, that belongs to the place over it. */
const headerRim = 5;
/** How many cells under the end of a column still mean that end. */
const endReach = 3;
/** The width of a mark between tabs or tiles, in CSS pixels. */
const markWidth = 4;
