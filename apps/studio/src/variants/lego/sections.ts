import {
  capacity,
  cellGap,
  cellsIn,
  newId,
  panelPadding,
  partsBounds,
  sectionKind,
  viewFraction,
  type Board,
  type Panel,
  type Part,
  type Point,
  type Rect,
  type StretchResolver
} from './board';
import { distanceTo } from './boardView/boardGeometry';
import { chipIndex, handleWidth, type Chip, type ChipsOf } from './panelHeader';
import { growing } from './panelSize';
import { raisePanels, placedAt, stackPanels } from './panelStacks';
import { corneredAt, docked, exactly, follows, hasFilling, inColumn, isSection, leastColumns, leastRows, rowsFor, withRows, type Cornered } from './sectionFit';
import type { VisiblePanelEntry } from './windows';
import { cornerOf, runRect, upright, wallRuns, type WallRun, type WallScene } from './wallRuns';

/*
 * Panels as parts of a column at a side wall. A section is a tile of the board like its neighbours, so the column gives it
 * room and resizes it as it does them; the floating panels put in it say so (`Panel.docked`) and keep all they had over the
 * drawing, to which they return as they were. A tile that another panel is dropped on becomes the first tab of a section
 * in its place, and that tile again when it is left alone there. A panel brought to a side wall where no column stands makes
 * one of a single section. A column with sections is as high as its wall lets it be: one of them fills it (`Part.fills`).
 */

/**
 * Where a dragged panel would go: with others as a tab, before a band of tiles of a column, into a column of its own at a
 * wall, or back where it came from.
 */
export type Dock =
  | {
      kind: 'tabs';
      entry: VisiblePanelEntry;
      /** The tabs of the header, where the pointer is over it and chooses the place among them. */
      chips?: readonly Chip[];
    }
  | { kind: 'tile'; part: Part; tile: Rect; run: WallRun }
  | { kind: 'between'; run: WallRun; band: number }
  | { kind: 'wall'; tile: Rect; placement: Cornered; columns: number }
  | { kind: 'stay'; tile: Rect };

/**
 * A place on the screen, in board pixels, over which the pointer puts what it drags into `dock`. For a column at a wall it
 * is enough that the dragged panel has come up to that `wall`, with the pointer at the height of the place: the panel is
 * held by its middle, which is then still far from the wall.
 */
export type DockZone = { rect: Rect; dock: Dock; wall?: { side: ColumnWall; at: number } };
type ColumnWall = 'left' | 'right';

/** What shows where a panel would go: the area it joins, and a line where it comes between others. */
export type DockMark = { rect: Rect; line: boolean };

/**
 * The zones for the panels `moving`, of which `held` is dragged, those that win where two meet first. The header of any
 * panel takes them as tabs. In a column at a side wall so does the rest of a section, and a tile that stretches both ways;
 * between those, and at the ends of the column, they become a section of their own. Buttons and rows of small fields take
 * nothing. At a side wall without a column they become one, unless what is dragged is a toolbar.
 */
export function dockZones(scene: WallScene, moving: ReadonlySet<string>, held: VisiblePanelEntry, chipsOf: ChipsOf): DockZone[] {
  const headers = scene.entries
    .toReversed()
    .filter(({ panel, tabs = [panel], frame, called, section }) => panel.floating && !panel.pen && !called && !section && frame.grip && !tabs.every(({ id }) => moving.has(id)))
    .map((entry): DockZone => ({ rect: grown(entry.frame.grip!, headerReach), dock: { kind: 'tabs', entry, chips: chipsOf(entry) } }));
  return [...headers, ...columnsOf(scene).flatMap((run) => columnZones(scene, run, moving, chipsOf)), ...wallZones(scene, held)];
}

/**
 * The zone for a panel at `held` with the pointer at `point`. The one it was over before, `current`, stays while it is found
 * a little to any side, so a hand at a border changes nothing.
 */
export function dockAt(zones: readonly DockZone[], point: Point, held: Rect, current?: DockZone): DockZone | undefined {
  const found = (x: number, y: number) =>
    zones.find(({ rect, wall }) => {
      const room = wall && (wall.side === 'left' ? held.left + x - wall.at : wall.at - held.left - x - held.width);
      const across = room !== undefined && room <= wallReach ? rect.left : point.x + x;
      return distanceTo({ x: across, y: point.y + y }, rect) === 0;
    });
  const near = [[0, -hold], [0, hold], [-hold, 0], [hold, 0]] as const;
  return current && near.some(([x, y]) => found(x, y) === current) ? current : found(0, 0);
}

/** What to mark for `dock` while the pointer is at `point`. */
export function dockMarks(dock: Dock, point: Point, { entries, view }: Pick<WallScene, 'entries' | 'view'>): DockMark[] {
  switch (dock.kind) {
    case 'tabs': {
      const { frame, section } = dock.entry;
      const grip = frame.grip!;

      if (!frame.header) {
        return [{ rect: section ? frame.rect : grip, line: false }];
      }

      const area = { rect: section ? frame.rect : grip, line: false };
      const { chips } = dock;

      if (!chips) {
        return [area];
      }

      const before = chips[tabIndex(dock, point) - 1];
      const middle = before ? before.left + before.width + cellGap / 2 : 0;
      const last = grip.width - handleWidth;
      return [area, { rect: { ...grip, left: grip.left + Math.max(0, Math.min(last, middle) - markWidth / 2), width: markWidth }, line: true }];
    }

    case 'between': {
      const { run, band } = dock;
      const plate = runRect(run, view);
      const [before] = run.bands[band - 1] ?? [];
      const section = before && entries.find((entry) => entry.section?.id === before.part.id);
      // The rest that a section keeps empty is taken by what comes under it.
      const middle = section && !run.bands[band] ? section.frame.rect.top + usedOf(section) + cellGap / 2 : edgeBefore(run, band);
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
      const { rows: high } = stored.size ?? {};
      const { span, size } = widthOf(run, pitch);
      const section: Part = {
        id: newId('section'),
        kind: sectionKind,
        cell: stored.cell,
        span: { ...span, rows: stored.span.rows },
        size: { ...size, rows: typeof high === 'number' && !fills ? high + 1 : 'contents' },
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
      return dockedIn(placed, ids, section);
    }

    case 'wall': {
      const { tile, placement, columns } = dock;
      const rows = rowsFor(board.panels.filter(({ id }) => ids.includes(id)), columns, stretch);
      const section: Part = { id: newId('section'), kind: sectionKind, cell: { column: 0, row: 0 }, span: { columns, rows }, size: { rows: 'contents' }, placement, fills: true };
      return dockedIn({ ...board, panels: [...board.panels, tileRecord(section, tile, view)] }, ids, section.id);
    }
  }
}

/** `board` with panels `ids`, a whole stack or a panel out of one, in the empty section `section`. */
function dockedIn(board: Board, ids: readonly string[], section: string): Board {
  const raised = raisePanels(board, ids);
  return {
    ...raised,
    panels: raised.panels.map((panel) => {
      if (!ids.includes(panel.id)) {
        return panel;
      }

      const { stack: _, front: __, ...single } = panel;
      return { ...placedAt(ids.length === 1 ? single : panel, panel.at), docked: section };
    })
  };
}

/** The record of a tile of the board by itself, which lies at `at`. */
function tileRecord(part: Part, at: Pick<Rect, 'left' | 'top'>, view: WallScene['view']): Panel {
  return { id: newId('panel'), at: viewFraction({ x: at.left, y: at.top }, view, { x: 0, y: 0 }), parts: [part] };
}

/**
 * `board` as an edit leaves it: without sections that nothing lies in any more, whose rows the column takes back, with a
 * tile that is alone in its section in the column again, and with every column of sections filled. What was attached to a
 * section or tile that is gone is attached to what stands there now.
 */
export function tidySections(board: Board, stretch: StretchResolver): Board {
  // A tile that is one again may leave its column to another section to fill.
  return filledColumns(settledSections(filledColumns(board, stretch), stretch), stretch);
}

function settledSections(board: Board, stretch: StretchResolver): Board {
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
      withRows(parts, shown.fills && stretch(part)?.fills ? new Map() : new Map([[section.id, part.span.rows]])).map((one) =>
        one.id === section.id
          ? {
              ...part,
              cell: one.cell,
              span: { ...part.span, columns: one.span.columns },
              size: { ...part.size, columns: one.size?.columns },
              ...(one.placement && { placement: one.placement })
            }
          : one
      )
    );
    current = rehung({ ...tiles, panels: tiles.panels.filter(({ id }) => id !== first.id) }, section.id, part.id);
  }

  return current;
}

/**
 * `board` with a tile in each column of sections that takes the rows the others leave: the one that fills it already, as a
 * tile does by its kind, else a section with a list, else one with another part that has use for more rows, else the last,
 * which keeps them empty under its contents. What is over it counts from the top of the screen, what is under it from the
 * bottom. Buttons at the lower end of a column stay where they are, and nothing fills it unless it is a list.
 */
function filledColumns(board: Board, stretch: StretchResolver): Board {
  return (['L', 'R'] as const).reduce((current, side) => {
    const tiles = tilesOf(current);
    const sections = tiles.filter((part) => isSection(part) && corneredAt(part)?.corner.endsWith(side) && docked(current, part.id).length > 0);
    const column = tiles
      .filter((part) => sections.some((section) => inColumn(part, section)))
      .sort((a, b) => downwards(corneredAt(a)!, corneredAt(b)!));
    const filler = fillerOf(current, column, stretch);
    return filler ? withTiles(current, (parts) => filledBy(parts, column, filler, (part) => rowsFor(docked(current, part.id), exactly(part, 'columns'), stretch))) : current;
  }, board);
}

function fillerOf(board: Board, column: readonly Part[], stretch: StretchResolver): Part | undefined {
  const own = column.find((part) => !isSection(part) && corneredAt(part)!.column === 0 && stretch(part)?.fills);

  if (own) {
    return own;
  }

  const grows = growing(stretch);
  const use = (section: Part) => {
    const panels = docked(board, section.id);
    return hasFilling(panels, stretch) ? 2 : panels.some(({ parts }) => parts.some((part) => grows(part, 'rows') && stretch(part)?.mostRows === undefined)) ? 1 : 0;
  };
  const candidates = column
    .map((part, index) => ({ part, use: isSection(part) ? use(part) : 0, under: column.slice(index + 1) }))
    .filter(({ part, use, under }) => isSection(part) && (use === 2 || !under.some((other) => !isSection(other) && corneredAt(other)!.corner.startsWith('T'))));
  const most = Math.max(...candidates.map(({ use }) => use));
  const best = candidates.filter(({ use }) => use === most);
  return (most > 0 ? best.find(({ part }) => part.fills) ?? best.at(-1) : best.at(-1))?.part;
}

/** `parts` with those of `column`, from the top down, arranged around `filler`; a section that filled it has the rows it asks for. */
function filledBy(parts: Part[], column: readonly Part[], filler: Part, asks: (section: Part) => number): Part[] {
  const freed = column.filter((part) => part !== filler && isSection(part) && part.fills);
  const sized = new Map(withRows(parts, new Map(freed.map((part) => [part.id, asks(part)]))).map((part) => [part.id, part]));
  const order = column.map(({ id }) => sized.get(id)!);
  const at = column.indexOf(filler);
  const moved = new Map([...countedFrom('T', order.slice(0, at + 1)), ...countedFrom('B', order.slice(at + 1))].map((part) => [part.id, part]));

  return [...sized.values()].map((part) => {
    const placed = moved.get(part.id) ?? part;

    if (freed.some(({ id }) => id === part.id)) {
      const { fills: _, ...rest } = placed;
      return { ...rest, size: { ...rest.size, rows: 'contents' } };
    }

    return part.id === filler.id && isSection(filler) && !placed.fills ? { ...placed, fills: true } : placed;
  });
}

/** `parts`, which follow one another, all counted from the `edge` of the screen: those that were not come after those that were. */
function countedFrom(edge: 'T' | 'B', parts: readonly Part[]): Part[] {
  const taken = Math.max(0, ...fromCorner(parts, edge).map(({ end }) => end));
  const other = Math.max(0, ...fromCorner(parts, edge === 'T' ? 'B' : 'T').map(({ end }) => end));
  return parts.map((part) => {
    const { corner, column, row } = corneredAt(part)!;
    const side = corner.endsWith('R') ? 'R' : 'L';
    return corner.startsWith(edge) ? part : { ...part, placement: { corner: `${edge}${side}`, column, row: taken + other - row - part.span.rows } };
  });
}

/** Orders places at one side of the screen from its top down. */
function downwards(a: Cornered, b: Cornered) {
  const [top, other] = [a.corner.startsWith('T'), b.corner.startsWith('T')];
  return top !== other ? Number(other) - Number(top) : top ? a.row - b.row : b.row - a.row;
}

/** Makes a section high enough for what lies in it now. One that fills its column is as high as that lets it be. */
function grownSection(board: Board, id: string | undefined, stretch: StretchResolver): Board {
  const section = tilesOf(board).find((part) => part.id === id);

  if (!section || section.fills) {
    return board;
  }

  const least = leastRows(docked(board, section.id), exactly(section, 'columns'), stretch);
  return least <= section.span.rows ? board : withTiles(board, (parts) => withRows(parts, new Map([[section.id, least]])));
}

/**
 * The board with an empty section for `panels` before a band of a column, or at its end: in a column that a tile fills, at
 * the bottom of the screen. It has the rows its panels ask for, of which it shows as many as there is room for; with a list
 * it takes at most half from the list that fills the column.
 */
function sectionBefore(scene: WallScene, { run, band }: Extract<Dock, { kind: 'between' }>, panels: readonly Panel[]) {
  const { stretch, pitch, view } = scene;
  const stands = run.bands.flat();
  const places = new Map(stands.map((stand) => [stand.part.id, cornerOf(stand, scene) ?? corner(stand.rect, scene, run.wall === 'right')]));
  const board = withTiles(scene.board, (parts) => parts.map((part) => (corneredAt(part) || !places.has(part.id) ? part : { ...part, placement: places.get(part.id)! })));
  const tiles = new Map(tilesOf(board).map((part) => [part.id, part]));
  const inBand = (stands: WallRun['bands'][number] | undefined) => (stands ?? []).flatMap(({ part }) => tiles.get(part.id) ?? []);
  const [before, after] = [inBand(run.bands[band - 1]), inBand(run.bands[band])];
  const strip = stands.find(({ part }) => stretch(part)?.fills);
  const { span: { columns }, size } = widthOf(run, pitch);
  const wide = size.columns ?? columns;
  const asked = rowsFor(panels, wide, stretch);
  const shared = strip && hasFilling(panels, stretch) && (!isSection(strip.part) || hasFilling(docked(board, strip.part.id), stretch));
  const rows = shared ? Math.min(asked, Math.max(leastRows(panels, wide, stretch), Math.floor(rowsIn(strip.rect, pitch) / 2))) : asked;
  const side = run.wall === 'right' ? 'R' : 'L';
  const fromTop = after.length > 0 ? fromCorner(after, 'T') : strip ? [] : fromCorner(before, 'T');
  const fromBottom = fromCorner(after, 'B');
  const placement: Cornered =
    fromTop.length > 0
      ? { corner: `T${side}`, column: 0, row: after.length > 0 ? Math.min(...fromTop.map(({ row }) => row)) : Math.max(...fromTop.map(({ end }) => end)) }
      : { corner: `B${side}`, column: 0, row: Math.max(0, ...fromBottom.map(({ end }) => end)) };
  // A thin tile in that place stands for the section while the rest makes room for it.
  const section: Part = { id: newId('section'), kind: sectionKind, cell: { column: 0, row: 0 }, span: { columns, rows: 0 }, placement };
  const moved = withTiles(board, (parts) =>
    parts.map((part) => (follows(part, section) ? { ...part, placement: { ...corneredAt(part)!, row: corneredAt(part)!.row + rows } } : part))
  );
  const record = tileRecord({ ...section, span: { columns, rows }, size: { ...size, rows: 'contents' } }, { left: runRect(run, view).left, top: edgeBefore(run, band) }, view);
  return { board: { ...moved, panels: [...moved.panels, record] }, section: section.id };
}

/** The runs of tiles at the side walls that take sections: wide enough for a header, and columns rather than ends of a bar. */
function columnsOf(scene: WallScene) {
  return wallRuns(scene.entries, scene.view).filter(
    (run) =>
      upright(run.wall) &&
      columnsIn(run, scene.pitch) >= leastColumns &&
      (isUpright(run) || run.bands.some((_, band) => takes(scene, run, band)))
  );
}

/**
 * A column of its own for the panel `held` at each side wall where none stands: over all the wall between the tiles that
 * reach into its columns, as bars and buttons in the corners do. A panel of fewer columns than a section has, or of a single
 * row, is a toolbar, which lies at a wall as it does elsewhere.
 */
function wallZones(scene: WallScene, { panel, tabs = [panel] }: VisiblePanelEntry): DockZone[] {
  const { entries, pitch, view, stretch } = scene;
  const { columns, rows } = partsBounds(panel.parts);

  if (columns < leastColumns || rows < 2 || columns > capacity(view.width, pitch)) {
    return [];
  }

  const columnar = columnsOf(scene);
  const stands = wallRuns(entries, view).filter(
    (run) => columnar.some(({ wall, from }) => wall === run.wall && from === run.from) || (run.bands.length > 1 && isUpright(run))
  );
  const width = columns * pitch - cellGap;
  const least = leastRows(tabs, columns, stretch);

  return (['left', 'right'] as const)
    .filter((side) => !stands.some(({ wall }) => wall === side))
    .flatMap((side) => {
      const left = side === 'left' ? panelPadding : view.width - panelPadding - width;
      const inWay = entries
        .flatMap(({ panel, frame }) => (panel.floating || panel.owner !== undefined ? [] : [...frame.tiles.values()]))
        .filter((rect) => rect.left < left + width + cellGap && left < rect.left + rect.width + cellGap)
        .sort((a, b) => a.top - b.top);
      const at = side === 'left' ? 0 : view.width;
      const zones: DockZone[] = [];
      let from = panelPadding;
      let above = 0;

      for (const { top: to, height } of [...inWay, { top: view.height - panelPadding + cellGap, height: 0 }]) {
        const row = Math.ceil((from - panelPadding) / pitch - 0.01);
        const top = panelPadding + row * pitch;
        const tile = { left, top, width, height: to - cellGap - top };

        if (rowsIn(tile, pitch) >= least) {
          const rect = { left: side === 'left' ? 0 : at - wallReach, width: wallReach, top: above, height: to - above };
          const placement: Cornered = { corner: side === 'left' ? 'TL' : 'TR', column: 0, row };
          zones.push({ rect, wall: { side, at }, dock: { kind: 'wall', tile, placement, columns } });
          above = to;
        }

        from = Math.max(from, to + height + cellGap);
      }

      return zones.map((zone, index) =>
        index === zones.length - 1 ? { ...zone, rect: { ...zone.rect, height: view.height - zone.rect.top } } : zone
      );
    });
}

function columnZones(scene: WallScene, run: WallRun, moving: ReadonlySet<string>, chipsOf: ChipsOf): DockZone[] {
  const { entries, pitch, view } = scene;
  const plate = runRect(run, view);
  const side = run.wall === 'left' ? 'left' : 'right';
  const wall: DockZone['wall'] = { side, at: side === 'left' ? 0 : view.width };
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

    // What it leaves empty under its contents belongs to the place under it.
    const used = usedOf(entry);
    const beside = Math.max(seamReach, used / 4);
    reaches[band] = { up: entry.folded ? headerRim : rect.height - used + beside, down: entry.frame.header ? headerRim : beside };

    if (entry.frame.header) {
      headers.push({ rect: across(rect.top + headerRim, rect.top + pitch - (entry.folded ? headerRim : 0)), dock: { kind: 'tabs', entry, chips: chipsOf(entry) } });
    }

    bodies.push({ rect: across(rect.top, rect.top + rect.height), dock: { kind: 'tabs', entry } });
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

  return [...headers, ...seams, ...bodies].map((zone) => ({ ...zone, wall }));
}

/** The height that the panel of a section has use for, in pixels from its top; all of it where it shows no parts. */
function usedOf({ frame: { rect, tiles } }: VisiblePanelEntry) {
  return tiles.size === 0 ? rect.height : Math.max(...[...tiles.values()].map(({ top, height }) => top + height)) - rect.top;
}

/** Whether `run` is longer along its wall than it reaches from it, as a column is and the end of a bar is not. */
function isUpright(run: WallRun) {
  return run.to - run.from >= run.depth - panelPadding;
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
function tabIndex({ entry: { panel, tabs = [panel], frame }, chips }: Extract<Dock, { kind: 'tabs' }>, { x }: Point) {
  return chips ? chipIndex(chips, x - frame.grip!.left) : tabs.length;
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

/** The columns of a tile that is as wide as `run`, in whole cells and, where it was stretched, as it is. */
function widthOf(run: WallRun, pitch: number) {
  const exact = cellsIn(run.depth - panelPadding, pitch);
  const columns = columnsIn(run, pitch);
  return { span: { columns }, size: exact === columns ? {} : { columns: exact } };
}

function grown(rect: Rect, by: number): Rect {
  return { left: rect.left - by, top: rect.top - by, width: rect.width + 2 * by, height: rect.height + 2 * by };
}

const columnsIn = (run: WallRun, pitch: number) => Math.round(cellsIn(run.depth - panelPadding, pitch));
const rowsIn = (rect: Rect, pitch: number) => Math.floor((rect.height + cellGap + 0.5) / pitch);

/** How near a side wall, in CSS pixels, a dragged panel has come up to it: as near as one comes flush to an edge. */
const wallReach = 12;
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
