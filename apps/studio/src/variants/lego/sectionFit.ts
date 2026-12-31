import {
  capacity,
  findPart,
  floatingGripHeight,
  fromOrigin,
  hasHeader,
  padded,
  partsBounds,
  sectionKind,
  type Board,
  type Panel,
  type PanelFrame,
  type Part,
  type Placement,
  type Point,
  type Rect,
  type Span,
  type StretchResolver,
  type View
} from './board';
import { fitParts } from './fitParts';
import { cellGap } from './grid';
import { growing, resizeParts, smallest, type Limit } from './panelSize';

/*
 * How sections and what lies in them fit the room there is. A section is a tile of the board that is counted in cells, with
 * one row more than its panels ask for. Inside it is laid out in pixels, from its top: what its panels are held by, then
 * their parts on a grid of their own, and the pixels under the last whole row for a part that stretches. Everything here is
 * worked out for the screen as it is, and the board keeps what the user made.
 */

/**
 * `parts` of a panel as they lie in a section of `columns`, and with `rows` in that many rows of it. The parts
 * that can stretch do, but nothing leaves room empty in itself that others can use, or that is better left under them all;
 * a panel of nothing but buttons is laid out again in rows of that width. What cannot get as small as the room is fitted as
 * a panel is to a small screen.
 */
export function contentsIn(parts: readonly Part[], columns: number, stretch: StretchResolver, rows?: number): Part[] {
  const own = fromOrigin(parts);
  const grows = growing(stretch);

  if (own.length === 0) {
    return own;
  }

  const stretches = own.some((part) => grows(part, 'columns') || grows(part, 'rows'));
  const wide = stretches
    ? fromOrigin(resizeParts(own, { columns: columns - partsBounds(own).columns, rows: 0 }, grows))
    : partsBounds(own).columns === columns ? own : inRows(own, columns);
  const within = partsBounds(wide).columns > columns ? fitParts(wide, columns, unlimited) : wide;

  if (rows === undefined) {
    return within;
  }

  const high = withHeight(within, rows, stretch);
  return partsBounds(high).rows > rows ? fitParts(high, columns, rows) : high;
}

/** `parts` stretched to `rows` cells, which need not be whole, each as far as it has use for them: the others have what it leaves. */
function withHeight(parts: readonly Part[], rows: number, stretch: StretchResolver): Part[] {
  const grows = growing(stretch);
  const most: Limit = (part) => stretch(part)?.mostRows ?? Infinity;
  let high = fromOrigin(resizeParts(parts, { columns: 0, rows: rows - partsBounds(parts).rows }, grows, undefined, most));

  for (const _ of parts) {
    const left = rows - partsBounds(high).rows;

    if (left <= 0) {
      break;
    }

    high = resizeParts(high, { columns: 0, rows: left }, (part, axis) => grows(part, axis) && part.span.rows < most(part, 'rows'), undefined, most);
  }

  return high;
}

/** The rows a section of `columns` has when one of `panels` lies in it as large as it is by itself. */
export function rowsFor(panels: readonly Panel[], columns: number, stretch: StretchResolver) {
  return 1 + Math.max(1, ...panels.map(({ parts }) => partsBounds(contentsIn(parts, columns, stretch)).rows));
}

/** The fewest rows of a section of `columns` in which all `panels` can be used. */
export function leastRows(panels: readonly Panel[], columns: number, stretch: StretchResolver) {
  const least = ({ parts }: Panel) =>
    partsBounds(resizeParts(contentsIn(parts, columns, stretch), { columns: 0, rows: -unlimited }, growing(stretch))).rows;
  return 1 + Math.max(1, ...panels.map(least));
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
export function leastOf(board: Board, stretch: StretchResolver): Limit {
  return (part, axis) => {
    if (!isSection(part)) {
      return smallest;
    }

    return axis === 'columns' ? leastColumns : leastRows(docked(board, part.id), part.span.columns, stretch);
  };
}

/**
 * `panel`, one of `count` in a section at `tile`, with its parts as they lie there, and its frame. By itself it is held by
 * the grip that it has over the drawing; with others it has a row for their tabs, and so it has for its name, where it has
 * one of its own or is `folded` and shows nothing else.
 */
export function layoutIn(
  tile: Rect,
  section: Part,
  panel: Panel,
  count: number,
  folded: boolean,
  pitch: number,
  stretch: StretchResolver
): { parts: Part[]; frame: PanelFrame } {
  const header = folded || count > 1 || hasHeader(panel);
  const handle = header ? pitch : floatingGripHeight;
  const rows = (tile.height - handle + cellGap) / pitch;
  const parts = folded ? [] : contentsIn(panel.parts, section.span.columns, stretch, Math.max(1, Math.floor(rows + rounding)));
  const origin = { x: tile.left, y: tile.top + handle };
  // The parts keep whole cells, which their looks and an edit go by; only where they show has the pixels left over.
  const shown = parts.length > 0 ? withHeight(parts, Math.max(rows, partsBounds(parts).rows), stretch) : parts;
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
  const changed = parts.flatMap((part) => {
    const at = corneredAt(part);
    const rows = sizes.get(part.id);
    return at && rows !== undefined && rows !== part.span.rows ? [{ part, at, by: rows - part.span.rows }] : [];
  });

  if (changed.length === 0) {
    return [...parts];
  }

  return parts.flatMap((part) => {
    const at = corneredAt(part);
    const rows = sizes.get(part.id) ?? part.span.rows;
    const shift = at
      ? changed.reduce((sum, one) => sum + (one.part !== part && follows(part, one.part) ? one.by : 0), 0)
      : 0;

    if (rows === 0) {
      return [];
    }

    return shift === 0 && rows === part.span.rows
      ? [part]
      : [{ ...part, span: { ...part.span, rows }, ...(at && { placement: { ...at, row: Math.max(0, at.row + shift) } }) }];
  });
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
 * The rows each section shows at, where those differ from the stored: enough for its panels, and in a column the screen has
 * no room for, fewer. First those with a list give rows, down to half of what they ask for, then all of them, always the one
 * with the most to spare: the section that fills the column asks for its stored rows like the others, and a tile that does
 * keeps the height it has elsewhere until now. Then that tile gives rows, and when that is not enough, one section
 * after another folds to its header, those used last staying open the longest. The last one shows its panel as small as it
 * must, while there are some rows for that, so that a press on a folded section always opens it. A section that nothing
 * lies in is gone.
 */
export function sectionRows(tiles: readonly Part[], board: Board, pitch: number, view: View, stretch: StretchResolver): ReadonlyMap<string, number> {
  const all = tiles.filter(isSection);
  const sizes = new Map(all.filter(({ id }) => docked(board, id).length === 0).map(({ id }) => [id, 0]));
  const room = capacity(view.height, pitch);

  for (const side of ['L', 'R']) {
    const sections = all.filter((part) => corneredAt(part)?.corner.endsWith(side) && !sizes.has(part.id));
    const column = tiles.filter((part) => sections.some((section) => inColumn(part, section)));
    const least = new Map(sections.map(({ id, span }) => [id, Math.min(room, leastRows(docked(board, id), span.columns, stretch))]));
    const used = ({ id }: Part) => board.panels.indexOf(docked(board, id).at(-1)!);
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
      while (excess(rows, tight) > 0) {
        const spare = (id: string) => rows.get(id)! - least(id);
        const most = ids.reduce<string | undefined>((best, id) => (spare(id) > (best === undefined ? 0 : spare(best)) ? id : best), undefined);

        if (most === undefined) {
          return false;
        }

        rows.set(most, rows.get(most)! - 1);
      }

      return true;
    };
    const ids = giving.map(({ id }) => id);
    const rows = new Map(sections.map(({ id, span }) => [id, Math.max(least.get(id)!, span.rows)]));
    const asked = new Map(rows);
    const lists = sections.filter(({ id }) => hasFilling(docked(board, id), stretch)).map(({ id }) => id);
    let fits =
      shrink(rows, lists, (id) => Math.max(least.get(id)!, Math.ceil(asked.get(id)! / 2)), false) ||
      shrink(rows, [...rows.keys()], (id) => least.get(id)!, false) ||
      excess(rows, true) <= 0;

    for (const [index, id] of ids.entries()) {
      if (fits) {
        break;
      }

      fits = index === ids.length - 1 && shrink(rows, [id], (last) => Math.min(least.get(last)!, leastOpen), true);

      if (!fits) {
        rows.set(id, 1);
        fits = excess(rows, true) <= 0;
      }
    }

    ids.forEach((id) => sizes.set(id, rows.get(id)!));
  }

  return sizes;
}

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
/** What a count of rows may lack for being whole, from working in pixels. */
const rounding = 1e-6;
