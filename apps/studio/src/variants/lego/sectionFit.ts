import {
  agreed,
  cellsIn,
  findPart,
  floatingGripHeight,
  fromOrigin,
  hasHeader,
  padded,
  partsBounds,
  rim,
  sectionKind,
  type Board,
  type Panel,
  type PanelFrame,
  type Part,
  type Placement,
  type Rect,
  type Span,
  type StretchResolver,
  type TileSize,
  type View
} from './board';
import { fitParts } from './fitParts';
import { cellGap } from './grid';
import { growing, pushed, resizeParts, rounding, smallest, type Limit } from './panelSize';

/*
 * How sections and what lies in them fit the room there is. A section is a tile of the board: its size is counted in cells
 * that need not be whole (`TileSize`), and `span` has it in whole ones, with one row more than its panels ask for. Inside, it
 * is laid out from its top left: what its panels are held by, then their parts on a grid of their own, on which those that
 * stretch take what is left of a cell. Everything here is worked out for the screen as it is, and the board keeps what the
 * user made.
 */

/**
 * `parts` of a panel as they lie in a section of `columns`, and with `rows` in that many rows of it; neither need be whole.
 * The parts that can stretch do, but nothing leaves room empty in itself that others can use, or that is better left under
 * them all; a panel of nothing but buttons is laid out again in rows of that width. What cannot get as small as the room is
 * fitted in whole cells, as a panel is to a small screen.
 */
export function contentsIn(parts: readonly Part[], columns: number, stretch: StretchResolver, rows?: number): Part[] {
  const own = fromOrigin(parts);

  if (own.length === 0) {
    return own;
  }

  const wide = trimmed(withWidth(own, columns, stretch), stretch);

  if (rows === undefined) {
    return proportioned(wide, own, stretch);
  }

  const high = withHeight(wide, rows, stretch);

  if (partsBounds(high).rows <= rows + rounding) {
    return high;
  }

  const [across, down] = [wholeCells(columns), wholeCells(rows)];
  const fitted = fitParts(withHeight(withWidth(own, across, stretch), down, stretch), across, down);
  return withHeight(filled(fitted, columns, stretch), Math.max(rows, partsBounds(fitted).rows), stretch);
}

function withWidth(parts: readonly Part[], columns: number, stretch: StretchResolver): Part[] {
  const grows = growing(stretch);
  const own = partsBounds(parts).columns;
  const whole = wholeCells(columns);

  if (!parts.some((part) => grows(part, 'columns') || grows(part, 'rows'))) {
    return own === whole ? [...parts] : inRows(parts, whole);
  }

  const wide = widened(parts, columns, stretch);
  return partsBounds(wide).columns <= columns + rounding ? wide : filled(fitParts(widened(parts, whole, stretch), whole, unlimited), columns, stretch);
}

/** `parts` that were fitted in whole cells, over all of `columns`: what stretches also takes what fitting left of its rows. */
function filled(parts: readonly Part[], columns: number, stretch: StretchResolver): Part[] {
  const grows = growing(stretch);
  const wide = widened(parts, columns, stretch);
  return wide.map((part) => {
    const end = part.cell.column + part.span.columns;
    const inRows = (other: Part) => other.cell.row < part.cell.row + part.span.rows && part.cell.row < other.cell.row + other.span.rows;
    const next = wide.filter((other) => other.cell.column >= end - rounding && inRows(other));
    const room = Math.min(columns, ...next.map(({ cell }) => cell.column)) - end;
    return room > rounding && grows(part, 'columns') ? { ...part, span: { ...part.span, columns: part.span.columns + room } } : part;
  });
}

/** `parts` with none higher than it has use for. */
function trimmed(parts: readonly Part[], stretch: StretchResolver): Part[] {
  const grows = growing(stretch);
  const most = mostRows(stretch);
  return fromOrigin(resizeParts(parts, { columns: 0, rows: -unlimited }, (part, axis) => grows(part, axis) && part.span.rows > most(part, axis), most));
}

/**
 * `wide`, the parts of `own` in another width, with those as much higher that have use for it now that they are wider: a wheel
 * grows both ways.
 */
function proportioned(wide: readonly Part[], own: readonly Part[], stretch: StretchResolver): Part[] {
  const grows = growing(stretch);
  const most = mostRows(stretch);
  const before = new Map(own.map((part) => [part.id, part]));
  const gain = (part: Part) => {
    const was = before.get(part.id)!;
    const factor = most(part, 'rows') / most(was, 'rows');
    return grows(part, 'rows') && factor > 1 ? Math.max(0, was.span.rows * factor - part.span.rows) : 0;
  };
  const gains = new Map(wide.map((part) => [part, gain(part)]));

  if ([...gains.values()].every((by) => by <= rounding)) {
    return [...wide];
  }

  const inLine = (a: Part, b: Part) =>
    a.cell.column < b.cell.column + b.span.columns - rounding && b.cell.column < a.cell.column + a.span.columns - rounding;
  const moved = pushed(wide, { start: ({ cell }) => cell.row, length: ({ span }) => span.rows, inLine }, (part) => gains.get(part)!);
  return wide.map((part) => {
    const { shift, growth } = moved.get(part)!;
    return { ...part, cell: { ...part.cell, row: part.cell.row + shift }, span: { ...part.span, rows: part.span.rows + growth } };
  });
}

const widened = (parts: readonly Part[], columns: number, stretch: StretchResolver) =>
  fromOrigin(resizeParts(parts, { columns: columns - partsBounds(parts).columns, rows: 0 }, growing(stretch)));

/** `parts` stretched to `rows` cells, each as far as it has use for them: the others have what it leaves. */
function withHeight(parts: readonly Part[], rows: number, stretch: StretchResolver): Part[] {
  const grows = growing(stretch);
  const most = mostRows(stretch);
  let high = fromOrigin(resizeParts(parts, { columns: 0, rows: rows - partsBounds(parts).rows }, grows, undefined, most));

  for (const _ of parts) {
    const left = rows - partsBounds(high).rows;

    if (left <= rounding) {
      break;
    }

    high = resizeParts(high, { columns: 0, rows: left }, (part, axis) => grows(part, axis) && part.span.rows < most(part, 'rows'), undefined, most);
  }

  return high;
}

const mostRows =
  (stretch: StretchResolver): Limit =>
  (part) =>
    stretch(part)?.mostRows ?? Infinity;

/** The whole cells in `length`, at least one. */
const wholeCells = (length: number) => Math.max(1, Math.floor(length + rounding));

/** The rows that `panels` in a section of `columns` have when one of them lies in it as large as it is by itself. */
function contentRows(panels: readonly Panel[], columns: number, stretch: StretchResolver) {
  return Math.max(1, ...panels.map(({ parts }) => partsBounds(contentsIn(parts, columns, stretch)).rows));
}

/** The fewest rows in which all `panels` can be used in a section of `columns`. */
function leastContentRows(panels: readonly Panel[], columns: number, stretch: StretchResolver) {
  const least = ({ parts }: Panel) =>
    partsBounds(resizeParts(contentsIn(parts, columns, stretch), { columns: 0, rows: -unlimited }, growing(stretch))).rows;
  return Math.max(1, ...panels.map(least));
}

/** The whole rows of a section of `columns` that is as high as its `panels`; a row of them has what these are held by. */
export function rowsFor(panels: readonly Panel[], columns: number, stretch: StretchResolver) {
  return 1 + Math.ceil(contentRows(panels, columns, stretch) - rounding);
}

/** The fewest whole rows of a section of `columns` in which all `panels` can be used. */
export function leastRows(panels: readonly Panel[], columns: number, stretch: StretchResolver) {
  return 1 + Math.ceil(leastContentRows(panels, columns, stretch) - rounding);
}

/** The height of what `panels` in a section are held by over their parts, in CSS pixels. */
function heldBy(panels: readonly Panel[], pitch: number) {
  return panels.length > 1 || panels.some(hasHeader) ? pitch : floatingGripHeight;
}

/** The size a tile is stretched to along `axis`, or the whole cells it has there. */
export function exactly({ size, span }: Part, axis: keyof Span) {
  const exact = size?.[axis];
  return agreed(exact === 'contents' ? undefined : exact, span[axis]);
}

/** Whether the height of `section` was never set, so that it is as high as `panels`, which lie in it. */
export function hugs(section: Part, panels: readonly Panel[], stretch: StretchResolver) {
  return section.size?.rows === 'contents' && panels.length > 0 && section.span.rows === rowsFor(panels, exactly(section, 'columns'), stretch);
}

/** The rows of a section of `columns` that is just as high as its `panels`. */
export function huggingRows(panels: readonly Panel[], columns: number, pitch: number, stretch: StretchResolver) {
  return heldBy(panels, pitch) / pitch + contentRows(panels, columns, stretch);
}

/** The panels in the section `id`, in the order of their tabs. */
export function docked(board: Board, id: string): readonly Panel[] {
  return board.panels.filter((panel) => panel.floating && panel.docked === id);
}

/** The section `panel` lies in; nothing for one that floats, as one does whose section is gone. */
export function sectionOf(board: Board, { floating, docked }: Pick<Panel, 'floating' | 'docked'>) {
  const found = floating && docked !== undefined ? findPart(board, docked) : undefined;
  return found && isSection(found.part) && !found.panel.floating && found.panel.owner === undefined ? found.part : undefined;
}

export function isSection({ kind }: Pick<Part, 'kind'>) {
  return kind === sectionKind;
}

/** How small a tile gets as its column is resized: a section keeps the room its panels need. */
export function leastOf(board: Board, pitch: number, stretch: StretchResolver): Limit {
  return (part, axis) => {
    if (!isSection(part)) {
      return smallest;
    }

    const panels = docked(board, part.id);
    return axis === 'columns' ? leastColumns : heldBy(panels, pitch) / pitch + leastContentRows(panels, part.span.columns, stretch);
  };
}

/**
 * `panel`, one of `count` in a section at `tile`, with its parts as they lie there, and its frame. By itself it is held by
 * the grip that it has over the drawing; with others it has a row for their tabs, and so it has for its name, where it has
 * one of its own or is `folded` and shows nothing else.
 */
export function layoutIn(
  tile: Rect,
  panel: Panel,
  count: number,
  folded: boolean,
  pitch: number,
  stretch: StretchResolver
): { parts: Part[]; frame: PanelFrame } {
  const header = folded || count > 1 || hasHeader(panel);
  const handle = header ? pitch : floatingGripHeight;
  const [columns, rows] = [cellsIn(tile.width, pitch), Math.max(1, cellsIn(tile.height - handle, pitch))];
  // The parts keep whole cells, which an edit goes by; where they show has the pixels left over.
  const parts = folded ? [] : contentsIn(panel.parts, wholeCells(columns), stretch, wholeCells(rows));
  const shown = folded ? [] : contentsIn(panel.parts, columns, stretch, rows);
  const origin = { x: tile.left, y: tile.top + handle };
  const tiles = shown.map(({ id, cell, span }): [string, Rect] => [
    id,
    {
      left: origin.x + cell.column * pitch,
      top: origin.y + cell.row * pitch,
      width: span.columns * pitch - cellGap,
      height: span.rows * pitch - cellGap
    }
  ]);
  const grip = { ...tile, height: header ? pitch - cellGap : handle };
  return { parts, frame: { origin, rect: tile, regions: [padded(tile)], tiles: new Map(tiles), grip, ...(header && { header }) } };
}

/** A corner placement, which counts cells from a corner of the screen. */
export type Cornered = Extract<Placement, { corner: string }>;

/** The rows that `sizes` give sections in place of those stored, 0 for one that is gone; what lies after one moves along. */
export function withRows(parts: readonly Part[], sizes: ReadonlyMap<string, number>): Part[] {
  return withSpans(parts, new Map([...sizes].map(([id, rows]) => [id, { rows }])));
}

/**
 * `parts`, tiles that count from corners, in the `spans` given, 0 for one that is gone; what lies after one moves along: under
 * it in its column, and right beside it farther from the wall, which takes the `screen` to tell where tiles that count from
 * different corners lie.
 */
export function withSpans(parts: readonly Part[], spans: ReadonlyMap<string, Partial<Span>>, screen?: TileScreen): Part[] {
  const placed = parts.filter((part) => corneredAt(part));
  const asked = ({ id, span }: Part): Span => ({ ...span, ...spans.get(id) });

  if (placed.every((part) => asked(part).columns === part.span.columns && asked(part).rows === part.span.rows)) {
    return [...parts];
  }

  const along = (axis: keyof Span) => {
    const line = axis === 'columns' ? 'column' : 'row';
    const inLine = axis === 'columns' ? (a: Part, b: Part) => corneredAt(a)!.column === corneredAt(b)!.column + b.span.columns && inRow(a, b, screen) : (a: Part, b: Part) => inColumn(a, b) && corneredAt(a)!.corner === corneredAt(b)!.corner;
    return pushed(
      placed,
      { start: (part) => corneredAt(part)![line], length: ({ span }) => span[axis], inLine },
      (part) => asked(part)[axis] - part.span[axis]
    );
  };
  const [across, down] = [along('columns'), along('rows')];
  /** Where a tile that began at `start` cells and was `length` long begins now, and its length. */
  const moved = (start: number, length: number, { shift, growth }: { shift: number; growth: number }) => {
    if (shift === 0 && growth === 0) {
      return [start, length] as const;
    }

    const snap = screen?.snap ?? ((cells: number) => cells);
    const from = Math.max(0, snap(start + shift));
    return [from, snap(start + shift + length + growth) - from] as const;
  };

  return parts.flatMap((part) => {
    const at = corneredAt(part);

    if (!at) {
      return [part];
    }

    const [column, columns] = moved(at.column, part.span.columns, across.get(part)!);
    const [row, rows] = moved(at.row, part.span.rows, down.get(part)!);

    if (rows <= 0) {
      return [];
    }

    const same = column === at.column && row === at.row && columns === part.span.columns && rows === part.span.rows;
    return same ? [part] : [{ ...part, span: { ...part.span, columns, rows }, placement: { ...at, column, row } }];
  });
}

/**
 * `parts`, tiles of `board`, stretched to the `sizes` given to some of them: `span` has these in whole cells, by which what
 * lies after a tile moves along, and `size` as they are. A section as high as its contents is so at its new width too, and
 * one becomes so that an older version made with just the rows its panels ask for.
 */
export function resizedTiles(parts: readonly Part[], sizes: ReadonlyMap<string, TileSize>, board: Board, stretch: StretchResolver, screen: TileScreen): Part[] {
  const sized = new Map(
    parts.flatMap((part) => {
      const given = sizes.get(part.id);
      const panels = isSection(part) ? docked(board, part.id) : [];
      const asks = part.size?.rows === undefined ? { ...part, size: { ...part.size, rows: 'contents' as const } } : part;
      const rows = given?.rows ?? (hugs(asks, panels, stretch) ? 'contents' : undefined);
      const size: TileSize = {
        ...part.size,
        ...(given?.columns !== undefined && { columns: rounded(given.columns) }),
        ...(rows !== undefined && { rows: rows === 'contents' ? rows : rounded(rows) })
      };

      if (!given || (given.columns === undefined && given.rows === undefined)) {
        return [];
      }

      const columns = Math.max(1, Math.round(given.columns ?? part.span.columns));
      const high = rows === 'contents' ? rowsFor(panels, agreed(size.columns, columns), stretch) : Math.max(1, Math.round(rows ?? part.span.rows));
      return [[part.id, { size, span: { columns, rows: high } }] as const];
    })
  );
  const spans = new Map([...sized].map(([id, { span }]) => [id, span]));
  return withSpans(parts, spans, screen).map((part) => (sized.has(part.id) ? { ...part, size: sized.get(part.id)!.size } : part));
}

/** What tiles are laid out on: how high it is in cells, which tiles fill the rows under them, and where edges may lie. */
export type TileScreen = { rows: number; fills: (part: Part) => boolean; snap: (cells: number) => number };

/** The screen of `view`, on which what is not whole cells ends at a pixel of the device. */
export function tileScreen(pitch: number, view: View, stretch: StretchResolver): TileScreen {
  const step = pitch * (view.scale ?? 1);
  return {
    rows: (view.height - rim) / pitch,
    fills: (part) => corneredAt(part)?.column === 0 && !!stretch(part)?.fills,
    snap: (cells) => (Math.abs(cells - Math.round(cells)) < rounding ? Math.round(cells) : Math.round(cells * step + rounding) / step)
  };
}

/** Whether both stand at the same side of the screen, in rows that meet. */
function inRow(a: Part, b: Part, screen?: TileScreen) {
  const [one, other] = [corneredAt(a)!, corneredAt(b)!];
  const rows = (part: Part, { corner, row }: Cornered) => {
    const [from, to] = corner.startsWith('T') || !screen ? [row, row + part.span.rows] : [screen.rows - row - part.span.rows, screen.rows - row];
    return [from, screen?.fills(part) ? Infinity : to] as const;
  };
  const [[from, to], [otherFrom, otherTo]] = [rows(a, one), rows(b, other)];
  return one.corner.at(-1) === other.corner.at(-1) && (!!screen || one.corner === other.corner) && from < otherTo - rounding && otherFrom < to - rounding;
}

/** Whether `part` counts from the same corner as `other` and lies beyond it, in the columns it takes. */
export function follows(part: Part, other: Part) {
  const [a, b] = [corneredAt(part), corneredAt(other)];
  return !!a && !!b && a.corner === b.corner && inColumn(part, other) && a.row >= b.row + other.span.rows;
}

/** Whether both stand at the same side of the screen, in columns that meet. */
export function inColumn(a: Part, b: Part) {
  const [one, other] = [corneredAt(a), corneredAt(b)];
  return (
    !!one &&
    !!other &&
    one.corner.at(-1) === other.corner.at(-1) &&
    one.column < other.column + b.span.columns &&
    other.column < one.column + a.span.columns
  );
}

export function corneredAt({ placement }: Part): Cornered | undefined {
  return placement && 'corner' in placement ? placement : undefined;
}

/** Whether something in one of `panels` fills a column by itself, as a list does: it has use for any height. */
export function hasFilling(panels: readonly Panel[], stretch: StretchResolver) {
  return panels.some(({ parts }) => parts.some((part) => stretch(part)?.fills));
}

/**
 * The spans the `tiles` show with, where those are not the stored. A tile has the size it was stretched to, and the sections of
 * a column that are as many cells wide are equally wide: one that an older version put there has no width of its own.
 */
export function shownSpans(tiles: readonly Part[], board: Board, pitch: number, view: View, stretch: StretchResolver): ReadonlyMap<string, Span> {
  const sections = tiles.filter(isSection);
  const wide = new Map(
    tiles.map((part) => {
      const same = (other: Part) =>
        inColumn(part, other) && other.span.columns === part.span.columns && corneredAt(other)!.column === corneredAt(part)!.column;
      const like = isSection(part) && !part.size?.columns ? sections.find((other) => other.size?.columns && same(other)) : undefined;
      const columns = exactly(like ?? part, 'columns');
      return [part.id, columns === part.span.columns ? part : { ...part, span: { ...part.span, columns } }];
    })
  );
  const rows = sectionRows([...wide.values()], board, pitch, view, stretch);
  return new Map(
    [...wide.values()].flatMap((part) => {
      const span = { columns: part.span.columns, rows: rows.get(part.id) ?? (isSection(part) ? part.span.rows : exactly(part, 'rows')) };
      const stored = tiles.find(({ id }) => id === part.id)!.span;
      return span.columns === stored.columns && span.rows === stored.rows ? [] : [[part.id, span] as const];
    })
  );
}

/**
 * The rows each section shows with: enough for its panels, and in a column the screen has no room for, fewer. First those
 * with a list give rows, down to half of what they ask for, then all of them, always the one with the most to spare: the
 * section that fills the column asks for its stored rows like the others, and a tile that does keeps the height it has
 * elsewhere until now. Then that tile gives rows, and when that is not enough, one section after another folds to its header,
 * those used last staying open the longest. The last one shows its panel as small as it must, while there are some rows for
 * that, so that a press on a folded section always opens it. A section that nothing lies in is gone. Only what was stretched
 * to a height gives less than whole rows.
 */
function sectionRows(tiles: readonly Part[], board: Board, pitch: number, view: View, stretch: StretchResolver): ReadonlyMap<string, number> {
  const all = tiles.filter(isSection);
  const sizes = new Map(all.filter(({ id }) => docked(board, id).length === 0).map(({ id }) => [id, 0]));
  const room = Math.max(1, (view.height - rim) / pitch);

  for (const side of ['L', 'R']) {
    const sections = all.filter((part) => corneredAt(part)?.corner.endsWith(side) && !sizes.has(part.id));
    const column = tiles
      .filter((part) => sections.some((section) => inColumn(part, section)))
      .map((part) => (isSection(part) ? part : { ...part, span: { ...part.span, rows: exactly(part, 'rows') } }));
    const panels = new Map(sections.map(({ id }) => [id, docked(board, id)]));
    const hugging = new Set(sections.filter((part) => hugs(part, panels.get(part.id)!, stretch)).map(({ id }) => id));
    const stretched = new Set(sections.filter((part) => part.size?.rows === exactly(part, 'rows')).map(({ id }) => id));
    const least = new Map(
      sections.map((part) => {
        const own = hugging.has(part.id) || stretched.has(part.id)
          ? leastOf(board, pitch, stretch)(part, 'rows')
          : leastRows(panels.get(part.id)!, part.span.columns, stretch);
        return [part.id, Math.min(wholeCells(room), own)];
      })
    );
    const used = ({ id }: Part) => board.panels.indexOf(panels.get(id)!.at(-1)!);
    const giving = sections.filter((section) => !stretch(section)?.fills).sort((a, b) => used(a) - used(b));
    /** The rows the column is too long by with `rows` for its sections, and with the tile that fills it at its least or not. */
    const excess = (rows: ReadonlyMap<string, number>, tight: boolean) => {
      const placed = withRows(column, new Map([...sizes, ...rows]));
      const end = (edge: 'T' | 'B') =>
        Math.max(
          0,
          ...placed.flatMap((part) => {
            const at = corneredAt(part)!;
            const fills = !isSection(part) && stretch(part)?.fills && at.column === 0;
            const smallest = Math.min(part.span.rows, leastStrip);
            return at.corner.startsWith(edge) ? [at.row + (!fills ? part.span.rows : tight ? smallest : Math.max(smallest, part.span.rows))] : [];
          })
        );
      return end('T') + end('B') - room;
    };
    /** Takes rows from the `rows` of the sections `ids` until the column fits or each has its `least`; tells whether it fits. */
    const shrink = (rows: Map<string, number>, ids: readonly string[], least: (id: string) => number, tight: boolean) => {
      for (let over = excess(rows, tight); over > rounding; over = excess(rows, tight)) {
        const spare = (id: string) => rows.get(id)! - least(id);
        const most = ids.reduce<string | undefined>((best, id) => (spare(id) > (best === undefined ? rounding : spare(best)) ? id : best), undefined);

        if (most === undefined) {
          return false;
        }

        rows.set(most, Math.max(least(most), rows.get(most)! - (stretched.has(most) ? Math.min(1, over) : 1)));
      }

      return true;
    };
    const ids = giving.map(({ id }) => id);
    const rows = new Map(
      sections.map((part) => {
        const asks = hugging.has(part.id) ? huggingRows(panels.get(part.id)!, part.span.columns, pitch, stretch) : exactly(part, 'rows');
        return [part.id, Math.max(least.get(part.id)!, asks)];
      })
    );
    const asked = new Map(rows);
    const lists = sections.filter(({ id }) => hasFilling(panels.get(id)!, stretch)).map(({ id }) => id);
    let fits =
      shrink(rows, lists, (id) => Math.max(least.get(id)!, Math.ceil(asked.get(id)! / 2)), false) ||
      shrink(rows, [...rows.keys()], (id) => least.get(id)!, false) ||
      excess(rows, true) <= rounding;

    for (const [index, id] of ids.entries()) {
      if (fits) {
        break;
      }

      fits = index === ids.length - 1 && shrink(rows, [id], (last) => Math.min(least.get(last)!, leastOpen), true);

      if (!fits) {
        rows.set(id, 1);
        fits = excess(rows, true) <= rounding;
      }
    }

    ids.forEach((id) => sizes.set(id, rows.get(id)!));
  }

  return sizes;
}

/** A size in cells as it is stored: exact far below a pixel. */
const rounded = (length: number) => Math.round(length * 1e4) / 1e4;

/** Buttons in reading order, in rows of `columns`. */
function inRows(parts: readonly Part[], columns: number): Part[] {
  let column = 0;
  let row = 0;
  let height = 0;
  return [...parts]
    .sort((a, b) => a.cell.row - b.cell.row || a.cell.column - b.cell.column)
    .map((part) => {
      const span: Span = { ...part.span, columns: Math.min(columns, part.span.columns) };

      if (column + span.columns > columns) {
        column = 0;
        row += height;
        height = 0;
      }

      const cell = { column, row };
      column += span.columns;
      height = Math.max(height, span.rows);
      return { ...part, cell, span };
    });
}

/** The fewest columns of a section, whose header has room for a name and Close; a narrower panel is a toolbar. */
export const leastColumns = 3;
/** The rows that a tile that fills its column keeps before the sections beside it fold. */
const leastStrip = 3;
/** The fewest rows of a section that shows more than its header. */
const leastOpen = 3;
const unlimited = 1000;
