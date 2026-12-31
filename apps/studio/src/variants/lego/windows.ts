import {
  besideRect,
  capacity,
  clamp,
  findPart,
  frameAt,
  fromOrigin,
  handleHeight,
  ownedPanel,
  panelFrame,
  panelPadding,
  partsBounds,
  type Board,
  type Panel,
  type PanelFrame,
  type Part,
  type Point,
  type StretchResolver,
  type View
} from './board';
import { fitParts } from './fitParts';
import { boardTiles } from './layout';
import { spreadPanels } from './panelPlaces';
import { growing, shownParts } from './panelSize';
import { stackOf, tabShown } from './panelStacks';
import { penStand } from './penMenu';
import { docked, layoutIn, sectionOf } from './sectionFit';

/** A visible board surface paired with its computed pixel frame. */
export type VisiblePanelEntry = {
  panel: Panel;
  frame: PanelFrame;
  /** The panels of its stack in the order of their tabs, this one among them; absent for a panel by itself. */
  tabs?: readonly Panel[];
  /** The tile of the board it lies in as a section, which draws its plate; absent for one over the drawing. */
  section?: Part;
  /** Its section has no room for more than a header with its name. */
  folded?: true;
  /** Something lies right over it, so its grip must keep to itself. */
  under?: true;
  /** It lies flush to what it is attached to: the shown panel `to`, or without that the tiles or a wall of the board. */
  joined?: { to?: string };
  /** The pen menu as it was called, or a folder its parts opened in its place. */
  called?: true;
};

/**
 * Paint order is board, the panels in its sections, floating plates, the pen menu, then open folders from outermost to innermost. The pen
 * menu shows while `penMenu` is given: around that point, in board pixels, or as a floating plate in its own place while
 * the layout is edited. Of a stack only the tab in front shows, and floating panels keep clear of the board and of one
 * another (`spreadPanels`). A folder one of the menu's parts opens takes its place, as the brush library does.
 */
export function visiblePanels(
  pitch: number,
  board: Board,
  open: string | undefined,
  editing: boolean,
  view: View,
  stretch: StretchResolver = () => undefined,
  penMenu?: Point
) {
  const entries: VisiblePanelEntry[] = boardTiles(board, pitch, view, stretch);
  const fronts = board.panels.filter(
    (panel) => panel.floating && !panel.owner && (!panel.pen || (editing && penMenu)) && tabShown(board, panel)
  );
  const withTabs = (panel: Panel, entry: VisiblePanelEntry): VisiblePanelEntry => {
    const tabs = stackOf(board, panel);
    return { ...entry, ...(tabs.length > 1 && { tabs }) };
  };
  entries.push(
    ...fronts.flatMap((panel) => {
      const section = sectionOf(board, panel);
      return section ? [withTabs(panel, inSection(board, panel, section.id, entries, pitch, stretch))] : [];
    })
  );
  const floating = fronts
    .filter((panel) => !sectionOf(board, panel))
    .map((panel) => withTabs(panel, container(panel, pitch, view, editing, entries, stretch)));
  const spread = spreadPanels(entries, floating.filter(({ panel }) => !panel.pen), pitch, view);
  entries.push(...floating.map((entry) => spread.find(({ panel }) => panel.id === entry.panel.id) ?? entry));

  const menu = !editing && penMenu && board.panels.find((panel) => panel.pen);
  const called = menu ? [calledPanel(menu, pitch, view, penMenu, penStand)] : [];
  let folders = 0;

  for (const owner of [...openChain(board, open)].reverse()) {
    const host = [...entries, ...called].find((entry) => entry.frame.tiles.has(owner));
    const panel = ownedPanel(board, owner);

    if (!host) {
      break;
    }

    if (!panel && !editing) {
      continue;
    }

    folders++;
    entries.push(
      panel && host.panel.pen && host.called
        ? // The pen has left the menu for this folder, which comes to it instead of lying a menu's width away.
          calledPanel(panel, pitch, view, penMenu!, middleOf)
        : {
            ...container(
              panel ?? { owner, id: owner + '-panel', at: { x: 0, y: 0 }, parts: [] },
              pitch,
              view,
              editing,
              entries,
              stretch
            ),
            ...(host.called && { called: true })
          }
    );
  }

  if (!entries.some((entry) => entry.called)) {
    entries.splice(entries.length - folders, 0, ...called);
  }

  return entries;
}

/**
 * Frame a panel called to the pen, without a grip: its `stand`, in cells from its parts' origin, comes over `at`, or as
 * near as the whole panel fits the view.
 */
function calledPanel(
  stored: Panel,
  pitch: number,
  view: View,
  at: Point,
  stand: (parts: readonly Part[]) => Point
): VisiblePanelEntry {
  const parts = fitParts(fromOrigin(stored.parts), capacity(view.width, pitch), capacity(view.height, pitch));
  const plate = { ...stored, parts, floating: undefined };
  const { rect } = frameAt(pitch, plate, { x: 0, y: 0 });
  const { x, y } = stand(parts);

  return {
    called: true,
    panel: { ...stored, parts },
    frame: frameAt(pitch, plate, {
      x: clamp(at.x - x * pitch + rect.left, view.width - rect.width) - rect.left,
      y: clamp(at.y - y * pitch + rect.top, view.height - rect.height) - rect.top
    })
  };
}

/** Frames `panel` in the section that is tile `id` of `board`. */
export function inSection(
  board: Board,
  panel: Panel,
  id: string,
  entries: readonly VisiblePanelEntry[],
  pitch: number,
  stretch: StretchResolver
): VisiblePanelEntry {
  const host = entries.find(({ frame }) => frame.tiles.has(id))!;
  const section = host.panel.parts.find((part) => part.id === id)!;
  const tile = host.frame.tiles.get(id)!;
  const folded = tile.height < pitch;
  const { parts, frame } = layoutIn(tile, panel, docked(board, id).length, folded, pitch, stretch);
  return {
    panel: { ...panel, parts },
    section,
    frame,
    // At the top of the screen its grip reaches up to the edge, elsewhere over it is a seam.
    ...(tile.top > panelPadding && { under: true }),
    ...(folded && { folded })
  };
}

function middleOf(parts: readonly Part[]): Point {
  const { column, row, columns, rows } = partsBounds(parts);
  return { x: column + columns / 2, y: row + rows / 2 };
}

/**
 * Frame a movable floating plate or owned folder as a fitted local grid, at the size it was stretched to where the viewport
 * has room for it. Stored parts are copied and fitted without mutating the board record.
 */
export function container(
  stored: Panel,
  pitch: number,
  view: View,
  editing: boolean,
  entries: VisiblePanelEntry[],
  stretch: StretchResolver
): VisiblePanelEntry {
  const margin = stored.owner ? 4 : 0;
  const columns = capacity(view.width - 2 * margin, pitch);
  const rows = capacity(view.height - 2 * margin - handleHeight(stored), pitch);
  const own = fromOrigin(stored.parts);
  const parts = fitParts(own, columns, rows);
  const panel = { ...stored, parts };
  // Its parts keep whole cells, which an edit goes by; where they show has the pixels it was stretched by.
  const shown = parts === own ? { ...panel, parts: shownParts(parts, stored.size, growing(stretch)) } : panel;
  const host = panel.owner === undefined ? undefined : entries.find((e) => e.frame.tiles.has(panel.owner!));
  const tile = panel.owner === undefined ? undefined : host?.frame.tiles.get(panel.owner);
  // A folder of the pen menu's plate opens beside the whole plate, so that it covers none of it.
  const anchor =
    tile && host?.panel.pen ? { ...tile, left: host.frame.rect.left, width: host.frame.rect.width } : tile;

  if (!anchor) {
    return { panel, frame: panelFrame(pitch, shown, view, editing) };
  }

  const { rect } = frameAt(pitch, shown, { x: 0, y: 0 });
  const spot = panel.offset
    ? {
        x: anchor.left + panel.offset.column * pitch - panelPadding,
        // The header lies over the cells, which keep their distance from the part.
        y: anchor.top + panel.offset.row * pitch - panelPadding - handleHeight(panel)
      }
    : besideRect(anchor, rect, view);
  const inset = (n: number, limit: number) => clamp(n - margin, limit - margin * 2) + margin + panelPadding;

  return {
    panel,
    frame: frameAt(pitch, shown, {
      x: inset(spot.x, view.width - rect.width),
      y: inset(spot.y, view.height - rect.height) + handleHeight(panel)
    })
  };
}

/** Refuses drops into any carried part's descendants, including blocks and malformed existing owner cycles. */
export function canDropParts(board: Board, panel: Panel, carried: ReadonlySet<string>) {
  const seen = new Set<string>();
  let current: Panel | undefined = panel;
  while (current?.owner !== undefined) {
    if (carried.has(current.owner) || seen.has(current.id)) {
      return false;
    }

    seen.add(current.id);
    current = findPart(board, current.owner)?.panel;
  }

  return true;
}

/** Swatch `open` and the swatches whose panels it lies in, innermost first; empty when nothing is open or it is gone. */
export function openChain(board: Board, open: string | undefined) {
  const chain = new Set<string>();

  for (let owner = open; owner !== undefined && !chain.has(owner);) {
    const found = findPart(board, owner);

    if (!found) {
      break;
    }

    chain.add(owner);
    owner = found.panel.owner;
  }

  return chain;
}
