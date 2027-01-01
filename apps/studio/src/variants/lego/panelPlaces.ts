import {
  clamp,
  findPart,
  movedFrame,
  movedRect,
  padded,
  viewFraction,
  type Attachment,
  type Board,
  type Panel,
  type Part,
  type Point,
  type Rect,
  type Side,
  type Span,
  type View
} from './board';
import { boundsOf } from './layout';
import { stackOf } from './panelStacks';
import { sectionOf } from './sectionFit';
import { opposite, runRect, upright, wallRuns, type WallRun } from './wallRuns';
import type { VisiblePanelEntry } from './windows';

/*
 * Where floating panels lie among the tiles of the board and one another. None lies over another while the screen has
 * room, and one left flush to something is attached to it: the board says to what (`Attachment`), and where the panel
 * shows follows from where that is now.
 */

/**
 * Gives each of the floating `panels`, which come at their own `at`, its place on the screen: an attached one beside its
 * host, and one that something else has grown or moved into beside that, for as long as it is there; the board keeps its
 * own place. Attached panels are placed first, then the others from the last, which was moved last, so that the older give
 * way. Where there is no room at all they lie over one another, inside the screen.
 */
export function spreadPanels(tiles: readonly VisiblePanelEntry[], panels: readonly VisiblePanelEntry[], pitch: number, view: View) {
  const fixed = { tiles, panels: [], view, runs: wallRuns(tiles, view) };
  const walls = obstacles(tiles);
  const placed = new Map<string, VisiblePanelEntry>();

  const put = (entry: VisiblePanelEntry, corner: Point, host?: VisiblePanelEntry['joined']) => {
    const { rect } = entry.frame;
    const wanted = {
      ...rect,
      left: clamp(corner.x, view.width - rect.width),
      top: clamp(corner.y, view.height - rect.height)
    };
    const taken = [...walls, ...[...placed.values()].map(({ frame }) => frame.rect)];
    const { left, top } = movedRect(wanted, freeMove([wanted], taken, view) ?? { x: 0, y: 0 });
    const under = taken.some((other) => {
      const gap = top - other.top - other.height;
      return gap > -slack && gap < gripReach && other.left < left + rect.width && left < other.left + other.width;
    });
    const joined = host && isNear(left, corner.x) && isNear(top, corner.y) && !taken.some((other) => meets({ ...rect, left, top }, other));
    const shown = {
      ...entry, frame: movedFrame(entry.frame, { x: left - rect.left, y: top - rect.top }), ...(under && { under }), ...(joined && { joined: host })
    };
    placed.set(entry.panel.id, shown);

    for (const next of panels) {
      const host = hostPanel(next.panel);

      if (host !== undefined && !placed.has(next.panel.id) && shows(entry, host)) {
        put(next, besideHost(shown.frame.rect, next.frame.rect, next.panel.attached!, pitch), { to: entry.panel.id });
      }
    }
  };
  const own = ({ frame }: VisiblePanelEntry) => ({ x: frame.rect.left, y: frame.rect.top });
  const waiting = panels.toReversed();
  const free: VisiblePanelEntry[] = [];

  for (const entry of waiting) {
    const { attached } = entry.panel;
    const rect = attached && hostRect(attached, fixed);
    const host = hostPanel(entry.panel);

    if (attached && rect) {
      put(entry, besideHost(rect, entry.frame.rect, attached, pitch), {});
    } else if (host === undefined || !panels.some((other) => shows(other, host))) {
      free.push(entry);
    }
  }

  // Panels that a damaged board attaches to one another in a ring are reached from none of the others.
  for (const entry of [...free, ...waiting]) {
    if (!placed.has(entry.panel.id)) {
      put(entry, own(entry));
    }
  }

  return panels.map(({ panel }) => placed.get(panel.id)!);
}

/**
 * The plates to draw, each of the `entries` that share one: a panel that lies flush to what it is attached to grows
 * together with it. The first has what is drawn with the board. The others are drawn with the first of theirs, which lies
 * under the rest. A panel in a section is a part of the board's. The panels `moving` have left those that stay.
 */
export function platesOf(entries: readonly VisiblePanelEntry[], moving: ReadonlySet<string> = new Set()): [board: VisiblePanelEntry[], ...VisiblePanelEntry[][]] {
  const floats = ({ panel, section }: VisiblePanelEntry) => !section && !!(panel.floating || panel.owner);
  /** The entry whose plate `entry` is a part of, or nothing for the board's. */
  const rootOf = (entry: VisiblePanelEntry): VisiblePanelEntry | undefined => {
    if (!floats(entry)) {
      return undefined;
    }

    const { joined, panel } = entry;
    const host = joined?.to === undefined ? undefined : entries.find((other) => other.panel.id === joined.to);
    if (host && moving.has(host.panel.id) === moving.has(panel.id)) {
      return rootOf(host);
    }

    return joined && !host && !moving.has(panel.id) ? undefined : entry;
  };
  const plates = new Map<VisiblePanelEntry | undefined, VisiblePanelEntry[]>([[undefined, []]]);

  for (const entry of entries) {
    const root = rootOf(entry);
    plates.set(root, [...(plates.get(root) ?? []), entry]);
  }

  const [board, ...others] = plates.values();
  return [board!, ...others];
}

/** `entries` with the panels `ids` moved by `move`, where panel `id` of them comes to lie flush to what it is `attached` to. */
export function joinedWhere(entries: readonly VisiblePanelEntry[], id: string, ids: ReadonlySet<string>, { to }: Attachment, move: Point): VisiblePanelEntry[] {
  const host = 'panel' in to ? entries.find((entry) => shows(entry, to.panel))?.panel.id : undefined;
  return entries.map((entry) => {
    const { panel, frame, joined } = entry;
    return ids.has(panel.id)
      ? { ...entry, frame: movedFrame(frame, move), joined: panel.id === id ? { ...(host !== undefined && { to: host }) } : joined }
      : entry;
  });
}

/**
 * The sides by which the panel of `entry` can be stretched: across and down if a part of it `grows` so, and never by its top,
 * which is what it is moved by. Where it lies flush to its host, or to the edge of the screen, there is none: a line between
 * two things is one, and moves the host's edge, with which the panel goes along.
 */
export function stretchedSides({ panel, frame: { rect }, joined }: VisiblePanelEntry, grows: (part: Part, axis: keyof Span) => boolean, view: View): Side[] {
  const { attached } = panel;
  const inner = joined && attached && !('screen' in attached.to) ? opposite[attached.side] : undefined;
  const room = { left: rect.left, right: view.width - rect.left - rect.width, top: 0, bottom: view.height - rect.top - rect.height };
  const [across, down] = [panel.parts.some((part) => grows(part, 'columns')), panel.parts.some((part) => grows(part, 'rows'))];
  return [...(across ? (['left', 'right'] as const) : []), ...(down ? (['bottom'] as const) : [])].filter(
    (side) => side !== inner && room[side] > slack
  );
}

/** What a panel is dragged among: everything on the board but itself and what goes along with it. */
export type Surroundings = { tiles: readonly VisiblePanelEntry[]; panels: readonly VisiblePanelEntry[]; pitch: number; view: View };

/** `entries` without the panels `ids`, and without those that may lie over the others: folders and the pen menu. */
export function surroundings(entries: readonly VisiblePanelEntry[], ids: ReadonlySet<string>, pitch: number, view: View): Surroundings {
  return {
    tiles: entries.filter(({ panel }) => !panel.floating && !panel.owner),
    panels: entries.filter(({ panel, called, section }) => panel.floating && !panel.owner && !panel.pen && !called && !section && !ids.has(panel.id)),
    pitch,
    view
  };
}

/** The plates of `entries` as few rectangles that no panel may lie over. */
export function obstacles(entries: readonly VisiblePanelEntry[]): Rect[] {
  const tiles = entries.filter(({ panel }) => !panel.floating).flatMap(({ frame }) => frame.regions);
  const rows = joined(tiles, 'top', 'height', 'left', 'width');
  return [...joined(rows, 'left', 'width', 'top', 'height'), ...entries.filter(({ panel }) => panel.floating).map(({ frame }) => frame.rect)];
}

/**
 * How far panels at `rects` move when they are dragged `by` and let go. Near an edge of something, or of the screen, they
 * come flush to it and in line with its ends; over something, they go to the nearest place that is free, and `over` tells
 * so. Without any they stay where they are let go. They never leave the screen.
 */
export function restingMove(rects: readonly Rect[], by: Point, taken: readonly Rect[], view: View): { move: Point; over: boolean } {
  const bounds = boundsOf(rects.map((rect) => movedRect(rect, by)));
  const inside = {
    x: by.x + clamp(bounds.left, view.width - bounds.width) - bounds.left,
    y: by.y + clamp(bounds.top, view.height - bounds.height) - bounds.top
  };
  const at = rects.map((rect) => movedRect(rect, inside));
  const x = nearestEdge(at, taken, view, 'left', 'width', 'top', 'height');
  const y = nearestEdge(at, taken, view, 'top', 'height', 'left', 'width');
  const snapped = [{ x, y }, { x, y: 0 }, { x: 0, y }, { x: 0, y: 0 }].find((move) => isFree(at, move, taken));
  const { x: dx, y: dy } = snapped ?? freeMove(at, taken, view) ?? { x: 0, y: 0 };
  return { move: { x: inside.x + dx, y: inside.y + dy }, over: !snapped };
}

/** The shortest move of `rects` that lays none of them over `taken` and all of them inside the screen, if there is one. */
export function freeMove(rects: readonly Rect[], taken: readonly Rect[], view: View): Point | undefined {
  const bounds = boundsOf(rects);
  // The nearest free place touches something on each axis it is moved along.
  const moves = (start: 'left' | 'top', size: 'width' | 'height') => {
    const least = -bounds[start];
    const most = view[size] - bounds[start] - bounds[size];
    const flush = rects.flatMap((rect) =>
      taken.flatMap((other) => [other[start] - rect[start] - rect[size], other[start] + other[size] - rect[start]])
    );
    return [...new Set([0, least, most, ...flush])]
      .filter((move) => move >= least - slack && move <= most + slack)
      .sort((a, b) => Math.abs(a) - Math.abs(b));
  };
  const downwards = moves('top', 'height');
  let best: Point | undefined;
  let length = Infinity;

  for (const x of moves('left', 'width')) {
    for (const y of downwards) {
      if (Math.hypot(x, y) >= length) {
        break;
      }

      if (isFree(rects, { x, y }, taken)) {
        best = { x, y };
        length = Math.hypot(x, y);
        break;
      }
    }
  }

  return best;
}

/** What a panel at `rect` is flush to, and where along it: what it touches the longest, and the screen last. */
export function attachmentOf(rect: Rect, around: Surroundings): Attachment | undefined {
  const { tiles, panels, pitch, view } = around;
  const hosts: { to: Attachment['to']; rect: Rect }[] = [
    ...tiles.flatMap(({ frame }) => [...frame.tiles].map(([tile, box]) => ({ to: { tile }, rect: padded(box) }))),
    ...panels.map(({ panel, frame }) => ({ to: { panel: panel.id }, rect: frame.rect }))
  ];
  const touched = hosts
    .flatMap(({ to, rect: host }) => sides.map((side) => ({ to, side, length: contact(host, rect, side) })))
    .filter(({ length }) => length > slack)
    .sort((a, b) => b.length - a.length);
  const room = { left: rect.left, right: view.width - rect.left - rect.width, top: rect.top, bottom: view.height - rect.top - rect.height };
  const edges = sides.filter((side) => isNear(room[side], 0)).map((side) => ({ to: { screen: true } as const, side }));
  const known = { ...around, runs: wallRuns(tiles, view) };

  for (const { to, side } of [...touched, ...edges]) {
    const host = hostRect({ to, side }, known);

    if (host) {
      const attached: Attachment = { to, side, ...alongside(host, rect, side, pitch) };
      // The run of a tile may reach further than the tile the panel touches.
      const { x, y } = besideHost(host, rect, attached, pitch);

      if (isNear(x, rect.left) && isNear(y, rect.top)) {
        return attached;
      }
    }
  }

  return undefined;
}

/** `ids`, whole stacks, with every panel that goes along with them, directly or by another. */
export function withAttached(board: Board, ids: readonly string[]): ReadonlySet<string> {
  const all = new Set(ids);

  // A set gives also what is added while it is gone through.
  for (const id of all) {
    for (const panel of board.panels) {
      if (hostPanel(panel) === id) {
        stackOf(board, panel).forEach((member) => all.add(member.id));
      }
    }
  }

  return all;
}

/** `board` with the panels whose host is gone left where `entries` show them, attached to nothing. */
export function leftInPlace(board: Board, entries: readonly VisiblePanelEntry[], view: View): Board {
  if (board.panels.every(({ attached }) => !attached || isThere(board, attached.to))) {
    return board;
  }

  return {
    ...board,
    panels: board.panels.map((panel) => {
      if (!panel.attached || isThere(board, panel.attached.to)) {
        return panel;
      }

      const { attached: _, ...rest } = panel;
      const shown = entries.find((entry) => shows(entry, panel.id))?.frame.rect;
      return shown ? { ...rest, at: viewFraction({ x: shown.left, y: shown.top }, view, panel.at) } : rest;
    })
  };
}

function isThere(board: Board, to: Attachment['to']) {
  if ('panel' in to) {
    return board.panels.some((panel) => panel.floating && panel.id === to.panel && !sectionOf(board, panel));
  }

  const host = 'tile' in to ? findPart(board, to.tile)?.panel : undefined;
  return 'screen' in to || (!!host && !host.floating && !host.owner);
}

/** What `attached` lies at: the plate of its run for a tile that has one on that side. Nothing without the host. */
function hostRect(
  { to, side }: Pick<Attachment, 'to' | 'side'>,
  { tiles, panels, view, runs }: Omit<Surroundings, 'pitch'> & { runs: readonly WallRun[] }
): Rect | undefined {
  if ('screen' in to) {
    return screen(view);
  }

  if ('panel' in to) {
    return panels.find((entry) => shows(entry, to.panel))?.frame.rect;
  }

  const run = runs.find(({ wall, bands }) => wall === opposite[side] && bands.some((band) => band.some(({ part }) => part.id === to.tile)));
  const tile = tiles.find(({ frame }) => frame.tiles.has(to.tile))?.frame.tiles.get(to.tile);
  return run ? runRect(run, view) : tile && padded(tile);
}

/** The top left of a panel of `size` attached to a host at `host`. */
function besideHost(host: Rect, size: View, { to, side, offset, end }: Attachment, pitch: number): Point {
  const inside = 'screen' in to;
  const along = (start: number, length: number, own: number) => (end ? start + length - own - offset * pitch : start + offset * pitch);
  const before = (start: number, own: number) => start - (inside ? 0 : own);
  const after = (start: number, length: number, own: number) => start + length - (inside ? own : 0);

  switch (side) {
    case 'left':
      return { x: before(host.left, size.width), y: along(host.top, host.height, size.height) };
    case 'right':
      return { x: after(host.left, host.width, size.width), y: along(host.top, host.height, size.height) };
    case 'top':
      return { x: along(host.left, host.width, size.width), y: before(host.top, size.height) };
    case 'bottom':
      return { x: along(host.left, host.width, size.width), y: after(host.top, host.height, size.height) };
  }
}

/** Where along `side` of `host` a panel lies, from the end it is nearer to. */
function alongside(host: Rect, rect: Rect, side: Side, pitch: number): Pick<Attachment, 'offset' | 'end'> {
  const [start, size] = upright(side) ? (['top', 'height'] as const) : (['left', 'width'] as const);
  const before = rect[start] - host[start];
  const after = host[start] + host[size] - rect[start] - rect[size];
  const cells = (pixels: number) => Math.round((pixels / pitch) * 1e6) / 1e6;
  return Math.abs(after) < Math.abs(before) - slack ? { offset: cells(after), end: true } : { offset: cells(before) };
}

/** For how many pixels `rect` lies flush to `side` of `host`, on its outside. */
function contact(host: Rect, rect: Rect, side: Side) {
  const gap = {
    left: host.left - rect.left - rect.width,
    right: rect.left - host.left - host.width,
    top: host.top - rect.top - rect.height,
    bottom: rect.top - host.top - host.height
  }[side];
  const [start, size] = upright(side) ? (['top', 'height'] as const) : (['left', 'width'] as const);
  return Math.abs(gap) < slack ? Math.min(host[start] + host[size], rect[start] + rect[size]) - Math.max(host[start], rect[start]) : 0;
}

/** The shortest way for one of `rects` to an edge within `snapReach` along one axis: of the screen, or of a neighbour. */
function nearestEdge(
  rects: readonly Rect[],
  taken: readonly Rect[],
  view: View,
  start: 'left' | 'top',
  size: 'width' | 'height',
  across: 'left' | 'top',
  breadth: 'width' | 'height'
) {
  const bounds = boundsOf(rects);
  const ways = rects.flatMap((rect) =>
    taken
      .filter((other) => rect[across] < other[across] + other[breadth] + snapReach && other[across] < rect[across] + rect[breadth] + snapReach)
      .flatMap((other) => {
        const before = other[start] - rect[start];
        const after = before + other[size] - rect[size];
        return [before - rect[size], after + rect[size], before, after];
      })
  );
  return [-bounds[start], view[size] - bounds[start] - bounds[size], ...ways]
    .filter((way) => Math.abs(way) <= snapReach)
    .reduce((best, way) => (best === undefined || Math.abs(way) < Math.abs(best) ? way : best), undefined as number | undefined) ?? 0;
}

function isFree(rects: readonly Rect[], move: Point, taken: readonly Rect[]) {
  return rects.every((rect) => {
    const moved = movedRect(rect, move);
    return !taken.some((other) => meets(moved, other));
  });
}

/** Whether two plates lie over one another, not only side by side. */
export function meets(a: Rect, b: Rect) {
  return (
    a.left < b.left + b.width - slack && b.left < a.left + a.width - slack && a.top < b.top + b.height - slack && b.top < a.top + a.height - slack
  );
}

/** Joins rectangles in one line that touch or overlap. */
function joined(rects: readonly Rect[], line: 'left' | 'top', breadth: 'width' | 'height', start: 'left' | 'top', size: 'width' | 'height') {
  const runs: Rect[] = [];

  for (const rect of [...rects].sort((a, b) => a[start] - b[start])) {
    const run = runs.find(
      (other) => isNear(other[line], rect[line]) && isNear(other[breadth], rect[breadth]) && rect[start] <= other[start] + other[size] + slack
    );

    if (run) {
      run[size] = Math.max(run[size], rect[start] + rect[size] - run[start]);
    } else {
      runs.push({ ...rect });
    }
  }

  return runs;
}

/** Whether panel `id` is the one of `entry` or a tab of its stack. */
export function shows({ panel, tabs = [panel] }: VisiblePanelEntry, id: string) {
  return tabs.some((tab) => tab.id === id);
}

/** The floating panel that `panel` is attached to. */
function hostPanel({ attached }: Panel) {
  return attached && 'panel' in attached.to ? attached.to.panel : undefined;
}

const isNear = (a: number, b: number) => Math.abs(a - b) < slack;
const screen = (view: View): Rect => ({ left: 0, top: 0, width: view.width, height: view.height });

const sides = ['left', 'right', 'top', 'bottom'] as const;
/** Pixels by which places that are the same may differ. */
const slack = 0.5;
/** How near an edge, in CSS pixels, a dragged panel comes flush to it. */
const snapReach = 12;
/** How far over a panel its grip takes a press, in CSS pixels, where nothing lies there; see `FloatingGrip`. */
const gripReach = 14;
