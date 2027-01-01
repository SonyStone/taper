import {
  besideRect,
  cellGap,
  clamp,
  cornerAt,
  findPart,
  frameAt,
  freePlacement,
  fromOrigin,
  nearestCell,
  newId,
  padded,
  panelPadding,
  partsBounds,
  placeBlock,
  placePart,
  pruneOwned,
  putPanel,
  spanAfter,
  viewFraction,
  movedFrame,
  movedRect,
  type Attachment,
  type Board,
  type Panel,
  type Part,
  type Placement,
  type Point,
  type Rect,
  type Span,
  type View
} from '../board';
import {
  boardTiles,
  boundsOf,
  fillRows,
  freeGroupBases,
  placementAt,
  snap,
  tileBox,
  vacancy,
  type SnapTarget
} from '../layout';
import { resizedPanel, shownSize } from '../panelSize';
import { attachmentOf, meets, obstacles, restingMove, surroundings, withAttached } from '../panelPlaces';
import { movePanels, placedAt, stackOf, takeOut } from '../panelStacks';
import { partGrows, partStretch } from '../parts';
import { isSection } from '../sectionFit';
import type { ChipsOf } from '../panelHeader';
import { dockAt, dockMarks, dockPanels, dockZones, type DockMark, type DockZone } from '../sections';
import { movedEdge, type WallEdge } from '../wallRuns';
import { canDropParts, container, inSection, type VisiblePanelEntry } from '../windows';
import { overlap } from './boardGeometry';

/** All geometry is in board pixels. A gesture holds the same immutable scene until release. */
export type Scene = {
  board: Board;
  entries: VisiblePanelEntry[];
  pitch: number;
  view: View;
  editing: boolean;
  /** What the headers of `entries` show. */
  chipsOf: ChipsOf;
};

/** Local grid carried by a board selection, new part or unpacked kit. */
export type Cargo = {
  parts: Part[];
  panels: Panel[];
  floating?: true;
  span: Span;
  grab: Point;
  panelId: string;
  pressed?: string;
  fromBox?: boolean;
  spawnAt?: Point;
};

/** Discriminated pointer state, with positions relative to the board. `finger` tells one of a hand from the pen or mouse. */
export type Gesture = { pointer: number; finger?: boolean; start: Point; point: Point; carried: boolean; scene: Scene } & (
  | { type: 'select' }
  | { type: 'bar'; origin: Point }
  | {
      type: 'panel';
      entry: VisiblePanelEntry;
      /** The tab dragged out of its stack or along it; `entry` is its panel by itself. */
      tab?: string;
      /** It is held by the Close of this panel, which a tap closes. */
      closes?: Panel;
      /** The folder `entry` is being taken out of; the scene's board already has it out. */
      folder?: string;
      /** It has left the stack or the section it lay in, and shows beside the entries of the scene, which are what stays. */
      apart?: true;
      /** It is new: a kit out of the box. A tap puts it down at the point `at` where there is one. */
      fresh?: { at?: Point };
      /** Where among the others it can go as a tab or a section, and the one of these it is over; see `aimed`. */
      docks?: readonly DockZone[];
      dock?: DockZone;
    }
  /** A floating panel stretched by its left or right edge, its bottom or a corner. */
  | { type: 'size'; entry: VisiblePanelEntry; dirX: -1 | 0 | 1; dirY: 0 | 1; folder?: string }
  /** Tiles along a wall of the screen stretched by their edge or by a seam between them. */
  | { type: 'wall'; edge: WallEdge }
  | { type: 'resize'; entry: VisiblePanelEntry; part: Part; dirX?: -1 | 0 | 1; dirY?: -1 | 0 | 1 }
  | ({ type: 'part' } & Cargo)
);

/** Pointer travel in CSS pixels before a press becomes a drag rather than a tap. */
export const tapDistance = 6;

/** What a drag comes to if it ends now. */
export type Landing = {
  /** The places to mark, in board pixels. */
  slots: readonly Rect[];
  /** Where a dragged panel becomes a tab or a section. */
  marks?: readonly DockMark[];
  /** Where a dragged panel comes to lie, if that is not where it shows. */
  rest?: Rect;
  /** The panel that is changed or made. */
  panelId?: string;
  /** How far a dragged panel shows from where it lay. */
  move?: Point;
  /** What a dragged panel is flush to where it shows. */
  attached?: Attachment;
  /** Gives the board with the proposal applied. */
  commit: () => Board;
};

/** Compute only proposed footprints. The closure applies the proposal once, on release. */
export function landing(drag: Gesture): Landing | undefined {
  const { point, start, scene } = drag;
  const { pitch, view, entries, board } = scene;
  const delta = { x: point.x - start.x, y: point.y - start.y };

  if (drag.type === 'bar' || drag.type === 'select') {
    return;
  }

  if (drag.type === 'size' || drag.type === 'wall') {
    return { slots: [], ...(drag.type === 'size' && { panelId: drag.entry.panel.id }), commit: () => sizedBoard(drag) };
  }

  if (drag.type === 'panel') {
    const { frame, panel } = drag.entry;
    const stored = board.panels.find((p) => p.id === panel.id) ?? panel;
    const moving = drag.tab === undefined ? stackOf(board, stored).map(({ id }) => id) : [drag.tab];

    if (stored.floating && !stored.pen) {
      return panelLanding(drag, stored, moving);
    }

    const at = viewFraction({ x: frame.rect.left + delta.x, y: frame.rect.top + delta.y }, view, panel.at);
    const anchor = panel.owner && entries.find((e) => e.frame.tiles.has(panel.owner!))?.frame.tiles.get(panel.owner);
    const next = anchor
      ? {
          ...stored,
          offset: nearestCell(
            pitch,
            { x: anchor.left, y: anchor.top },
            { x: frame.origin.x + delta.x, y: frame.origin.y + delta.y }
          )
        }
      : { ...stored, at };
    // The panel itself shows where it goes.
    return { ...localLanding(scene, next, []), slots: [] };
  }

  if (drag.type === 'resize') {
    const { part, entry } = drag;
    const dirX = drag.dirX ?? 1;
    const dirY = drag.dirY ?? 1;
    const scaledDelta = { x: delta.x * dirX, y: delta.y * dirY };

    if (entry.panel.owner || entry.panel.floating) {
      const stored = storedOr(board, entry);
      const storedPart = stored.parts.find((p) => p.id === part.id) ?? part;
      const span = spanAfter(pitch, part.span, scaledDelta);
      const dCols = span.columns - storedPart.span.columns;
      const dRows = span.rows - storedPart.span.rows;
      const cell = {
        column: storedPart.cell.column - (dirX === -1 ? dCols : 0),
        row: storedPart.cell.row - (dirY === -1 ? dRows : 0)
      };
      const oldBounds = partsBounds(stored.parts);
      const placed = placePart(stored.parts, { ...storedPart, cell, span });
      const newBounds = partsBounds(placed);
      const shiftCols = newBounds.column - oldBounds.column;
      const shiftRows = newBounds.row - oldBounds.row;
      const parts = newBounds.column < 0 || newBounds.row < 0 || shiftCols !== 0 || shiftRows !== 0 ? fromOrigin(placed) : placed;
      const local: Panel = { ...stored, parts };

      if (shiftCols !== 0 || shiftRows !== 0) {
        if (stored.owner) {
          if (stored.offset) {
            local.offset = { column: stored.offset.column + shiftCols, row: stored.offset.row + shiftRows };
          }
        } else {
          local.at = viewFraction(
            { x: entry.frame.rect.left + shiftCols * pitch, y: entry.frame.rect.top + shiftRows * pitch },
            view,
            stored.at
          );
        }
      }

      if (stored.attached) {
        // The edge away from the drag stays, also where that is not the one the panel was attached by.
        const { rect } = entry.frame;
        const size = container(local, pitch, view, scene.editing, entries, partStretch).frame.rect;
        const corner = {
          left: rect.left + (dirX === -1 ? rect.width - size.width : 0),
          top: rect.top + (dirY === -1 ? rect.height - size.height : 0)
        };
        return localLanding(scene, restingAt(scene, local, { ...size, ...corner }), [part.id]);
      }

      return localLanding(scene, local, [part.id]);
    }

    const storedPart = findPart(board, part.id)?.part ?? part;
    const box = entry.frame.tiles.get(part.id)!;
    const placement = part.placement ?? storedPart.placement ?? placementAt(box, pitch, view);
    const stretched = 'corner' in placement && placement.column === 0 && partStretch(part).fills;
    const baseSpan = stretched ? { columns: part.span.columns, rows: storedPart.span.rows } : part.span;
    const nextSpan = spanAfter(pitch, baseSpan, scaledDelta);
    const span = stretched && dirY === 0 ? { columns: nextSpan.columns, rows: storedPart.span.rows } : nextSpan;
    const dCols = span.columns - baseSpan.columns;
    const dRows = span.rows - baseSpan.rows;
    const anchored = anchoredResizePlacement(placement, dCols, dRows, dirX, dirY);

    return boardResizeLanding(scene, entry, { ...storedPart, size: undefined, span, placement: anchored });
  }

  const origin = { x: point.x - drag.grab.x, y: point.y - drag.grab.y };

  if (drag.floating) {
    const plate: Panel = { id: drag.panelId, floating: true, at: { x: 0, y: 0 }, parts: drag.parts };
    const { rect } = container(plate, pitch, view, scene.editing, entries, partStretch).frame;
    const by = { x: origin.x - panelPadding - rect.left, y: origin.y - panelPadding - rect.top };
    const { move } = restingMove([rect], by, obstaclesAround(scene, [plate.id]), view);

    return localLanding(scene, restingAt(scene, plate, movedRect(rect, move)), [], drag.panels);
  }

  const ids = new Set(drag.parts.map((p) => p.id));
  const carriedBounds = partsBounds(drag.parts);
  const footprints = drag.parts.length
    ? drag.parts.map((p) =>
        padded({
          left: origin.x + (p.cell.column - carriedBounds.column) * pitch,
          top: origin.y + (p.cell.row - carriedBounds.row) * pitch,
          width: p.span.columns * pitch - cellGap,
          height: p.span.rows * pitch - cellGap
        })
      )
    : [
        padded({
          left: origin.x,
          top: origin.y,
          width: drag.span.columns * pitch - cellGap,
          height: drag.span.rows * pitch - cellGap
        })
      ];
  // Sections lie on the board only.
  const onBoard = drag.parts.some(isSection);
  const target = entries.findLast(
    ({ panel, frame, folded }) =>
      !onBoard &&
      !folded &&
      (panel.owner || panel.floating) &&
      frame.regions.some((r) => footprints.some((box) => overlap(box, r) > 0))
  );

  if (target) {
    if (!canDropParts(board, target.panel, ids)) {
      return;
    }

    const stored = storedOr(board, target);
    const storedBounds = partsBounds(stored.parts);
    const cell = nearestCell(pitch, target.frame.origin, origin);
    const parts = placeBlock(
      stored.parts.filter((p) => !ids.has(p.id)),
      drag.parts,
      {
        column: storedBounds.column + Math.max(0, cell.column),
        row: storedBounds.row + Math.max(0, cell.row)
      }
    );

    return localLanding(scene, { ...stored, parts }, [...ids], drag.panels);
  }

  return boardLanding(scene, drag.parts, origin, drag.panelId, drag.panels);
}

/**
 * Where floating panel `stored`, or the panels `moving` of its stack, comes to rest among the others: as tabs or a section
 * where it is over a `DockZone`, else flush to what it is near, or beside what it lies over; see `restingMove`.
 * `move` is how far it shows from where it lay, which is where the pointer has it unless it snapped to an edge. What is
 * attached to it goes along.
 */
function panelLanding(drag: Extract<Gesture, { type: 'panel' }>, stored: Panel, moving: readonly string[]): Landing {
  const { point, start, scene, entry, tab } = drag;
  const { board, entries, view } = scene;
  const { rect } = entry.frame;
  const delta = { x: point.x - start.x, y: point.y - start.y };
  const along = draggedPanels(drag);
  const over = aimed(drag).dock?.dock;

  if (over) {
    return {
      slots: [],
      marks: dockMarks(over, point, scene),
      panelId: stored.id,
      move: delta,
      commit: () => (over.kind === 'stay' ? board : dockPanels({ ...scene, stretch: partStretch, board: withPlacements(scene) }, moving, over, point))
    };
  }

  const rects = [rect, ...entries.filter(({ panel }) => panel.id !== entry.panel.id && along.has(panel.id)).map(({ frame }) => frame.rect)];
  const rest = restingMove(rects, delta, obstaclesAround(scene, [...along]), view);
  const lands = movedRect(rect, rest.move);
  const { at, attached } = restingAt(scene, stored, lands, along);

  return {
    slots: [],
    ...(rest.over ? { rest: lands } : { attached }),
    panelId: stored.id,
    move: rest.over ? delta : rest.move,
    commit: () =>
      tab === undefined ? movePanels(withPlacements(scene), moving, at, attached) : takeOut(withPlacements(scene), tab, at, attached)
  };
}

/** `drag` with the dock it is over now, which depends on the one it was over; an empty plate goes in none. */
export function aimed(drag: Extract<Gesture, { type: 'panel' }>): Extract<Gesture, { type: 'panel' }> {
  const { scene, entry, point, start } = drag;
  const { floating, pen, parts } = scene.board.panels.find(({ id }) => id === entry.panel.id) ?? entry.panel;

  if (!floating || pen || parts.length === 0) {
    return drag;
  }

  const docks = drag.docks ?? dockZones({ ...scene, stretch: partStretch }, draggedPanels(drag), entry, scene.chipsOf);
  const held = movedRect(entry.frame.rect, { x: point.x - start.x, y: point.y - start.y });
  return { ...drag, docks, dock: dockAt(docks, point, held, drag.dock) };
}

/** The panels a drag moves: a folder or a tab alone, or a whole stack with everything attached to it. */
export function draggedPanels({ entry, tab, scene }: Extract<Gesture, { type: 'panel' }>): ReadonlySet<string> {
  const { board } = scene;
  const stored = board.panels.find(({ id }) => id === entry.panel.id);
  return tab !== undefined || !stored?.floating ? new Set([entry.panel.id]) : withAttached(board, stackOf(board, stored).map(({ id }) => id));
}

/** `panel` left at `rect`: its place, and what it is attached to there, which is none of the panels `along` with it. */
function restingAt(scene: Scene, panel: Panel, rect: Rect, along: ReadonlySet<string> = withAttached(scene.board, [panel.id])): Panel {
  const { entries, pitch, view } = scene;
  return placedAt(
    panel,
    viewFraction({ x: rect.left, y: rect.top }, view, panel.at),
    attachmentOf(rect, surroundings(entries, along, pitch, view))
  );
}

function obstaclesAround({ entries, pitch, view }: Scene, ids: readonly string[]) {
  const { tiles, panels } = surroundings(entries, new Set(ids), pitch, view);
  return obstacles([...tiles, ...panels]);
}

/** How far the pointer that stretches something has gone, in cells across the screen and down it, to a pixel of the device. */
export function sizeSteps({ point, start, scene: { pitch, view } }: Gesture): Span {
  const { scale = 1 } = view;
  const cells = (pixels: number) => Math.round(pixels * scale) / scale / pitch;
  return { columns: cells(point.x - start.x), rows: cells(point.y - start.y) };
}

/** How far the edge of the tiles at a wall is moved by a drag, in cells: a seam comes to where a section fits what is in it. */
export function edgeSteps(drag: Extract<Gesture, { type: 'wall' }>) {
  const { edge, scene } = drag;
  const steps = sizeSteps(drag);

  if (edge.seam === undefined) {
    return { left: steps.columns, right: -steps.columns, top: steps.rows, bottom: -steps.rows }[edge.run.wall];
  }

  const distance = (by: number) => Math.abs(by - steps.rows) * scene.pitch;
  const [fit] = [...edge.fits].sort((a, b) => distance(a) - distance(b));
  return fit !== undefined && distance(fit) <= fitReach ? fit : steps.rows;
}

/** How near the height of its contents, in CSS pixels, a section is given just that. */
const fitReach = 5;

/** The board while a panel or a wall's tiles are stretched, with the edges away from the drag where they were. */
export function sizedBoard(drag: Extract<Gesture, { type: 'size' | 'wall' }>): Board {
  const { scene } = drag;
  const { pitch, view, board, entries } = scene;

  if (drag.type === 'wall') {
    const by = edgeSteps(drag);
    return by === 0 ? board : movedEdge(withPlacements(scene), { board, entries, pitch, view, stretch: partStretch }, drag.edge, by);
  }

  const { entry, dirX, dirY } = drag;
  const { rect } = entry.frame;
  const steps = sizeSteps(drag);

  if (steps.columns * dirX === 0 && steps.rows * dirY === 0) {
    return board;
  }

  const stack = stackOf(board, board.panels.find(({ id }) => id === entry.panel.id) ?? entry.panel).map(({ id }) => id);
  const along = withAttached(board, stack);
  // It grows up to the edges of the screen and what lies beside it, but for what is attached to it, which goes along.
  const taken = obstaclesAround(scene, [...along]).filter((other) => !meets(rect, other));
  const before = shownSize(entry.panel, partGrows);
  const wide = panelStretched(entry.panel, { columns: before.columns + Math.min(steps.columns * dirX, roomBeside(rect, taken, view, dirX) / pitch) }, dirX);
  const width = rect.width + (shownSize(wide, partGrows).columns - before.columns) * pitch;
  const across = { ...rect, left: rect.left - (dirX < 0 ? width - rect.width : 0), width };
  const sized = panelStretched(wide, { rows: before.rows + Math.min(steps.rows, roomUnder(across, taken, view) / pitch) }, dirY);
  const lands = { ...across, height: rect.height + (shownSize(sized, partGrows).rows - before.rows) * pitch };
  const { at, attached } = restingAt(scene, entry.panel, lands, along);
  return {
    ...board,
    panels: board.panels.map((panel) =>
      stack.includes(panel.id)
        ? { ...placedAt(panel, at, attached), ...(panel.id === entry.panel.id && { parts: sized.parts, size: sized.size }) }
        : panel
    )
  };
}

/** `panel` stretched to `size` along the axis that has one, unless `along` is 0. */
function panelStretched(panel: Panel, size: Partial<Span>, along: number): Panel {
  return along === 0 ? panel : resizedPanel(panel, size, partGrows);
}

/** The pixels between `rect` and what is beside it, at its left end where `dirX` is negative. */
function roomBeside(rect: Rect, taken: readonly Rect[], view: View, dirX: number) {
  const right = rect.left + rect.width;
  const inRows = taken.filter(({ top, height }) => top < rect.top + rect.height - 0.5 && rect.top < top + height - 0.5);
  const ways = dirX < 0
    ? [rect.left, ...inRows.map((other) => rect.left - other.left - other.width)]
    : [view.width - right, ...inRows.map((other) => other.left - right)];
  return Math.min(...ways.filter((way) => way >= -0.5));
}

function roomUnder(rect: Rect, taken: readonly Rect[], view: View) {
  const bottom = rect.top + rect.height;
  const inColumns = taken.filter(({ left, width }) => left < rect.left + rect.width - 0.5 && rect.left < left + width - 0.5);
  return Math.min(...[view.height - bottom, ...inColumns.map(({ top }) => top - bottom)].filter((way) => way >= -0.5));
}

/** The scene's board with every part's placement kept, as an edit leaves it. */
function withPlacements(scene: Scene) {
  return without(scene, new Set());
}

/** The panel of `entry` as its parts are edited: as stored, or in a section as it is laid out there, which is where they go. */
function storedOr(board: Board, { panel, section, folded }: VisiblePanelEntry) {
  const stored = board.panels.find(({ id }) => id === panel.id);
  return !stored ? panel : section && !folded ? { ...stored, parts: panel.parts } : stored;
}

function localLanding(scene: Scene, panel: Panel, ids: string[], extra: Panel[] = []) {
  // A panel that keeps its stored place changes where it is shown, which something it is attached to may decide.
  const shown = scene.entries.find((entry) => entry.panel.id === panel.id && entry.panel.at === panel.at)?.frame.rect;
  const at = shown ? viewFraction({ x: shown.left, y: shown.top }, scene.view, panel.at) : panel.at;
  const section = scene.entries.find((entry) => entry.panel.id === panel.id)?.section;
  const { frame } = section
    ? inSection(scene.board, panel, section.id, scene.entries, scene.pitch, partStretch)
    : container({ ...panel, at }, scene.pitch, scene.view, scene.editing, scene.entries, partStretch);

  return {
    slots: ids.length
      ? ids.map((id) => frame.tiles.get(id)!)
      : frame.tiles.size
        ? [...frame.tiles.values()]
        : [frame.rect],
    panelId: panel.id,
    commit: () => pruneOwned(putPanel(without(scene, new Set(ids), extra, panel.id), panel))
  };
}

/** One snap for the whole selection, so a remainder between opposite grids cannot split a kit. */
function boardLanding(scene: Scene, parts: Part[], origin: Point, panelId: string | undefined, extra: Panel[]) {
  const { pitch, view, entries } = scene;
  const ids = new Set(parts.map((p) => p.id));
  const otherParts: Part[] = [];
  const others: SnapTarget[] = entries.flatMap(({ panel, frame }) => {
    if (panel.owner || panel.floating) {
      return [];
    }

    return panel.parts
      .filter((part) => !ids.has(part.id))
      .map((part) => {
        otherParts.push(part);

        return { ...frame.tiles.get(part.id)!, placement: part.placement };
      });
  });
  const bounds = partsBounds(parts);
  const width = bounds.columns * pitch - cellGap;
  const height = bounds.rows * pitch - cellGap;
  const rect = { left: origin.x, top: origin.y, width, height };
  const anchor = snap(rect, others, pitch, view);
  const placed = parts.map((part) => {
    const column = part.cell.column - bounds.column;
    const row = part.cell.row - bounds.row;
    const placement: Placement =
      'corner' in anchor
        ? {
            corner: anchor.corner,
            column: anchor.column + (anchor.corner.endsWith('R') ? bounds.columns - column - part.span.columns : column),
            row: anchor.row + (anchor.corner.startsWith('B') ? bounds.rows - row - part.span.rows : row)
          }
        : freePlacement(anchor.at, (anchor.column ?? 0) + column, (anchor.row ?? 0) + row);
    // It comes in whole cells.
    const next: Part = { ...part, placement, size: undefined };

    // A bottom-aligned strip still expands downward from its first visible row.
    if ('corner' in placement && placement.column === 0 && partStretch(part).fills) {
      const right = placement.corner.endsWith('R');
      next.placement = cornerAt(
        tileBox(next, pitch, view, () => undefined),
        pitch,
        view,
        right,
        false
      );
      const requested = tileBox(next, pitch, view, partStretch);
      const clear = vacancy(requested, others, pitch, view);
      next.placement = cornerAt(clear, pitch, view, right, false);
    } else if (partStretch(part).fills && parts.length === 1) {
      const requested = tileBox(next, pitch, view, partStretch);
      const clear = vacancy(requested, others, pitch, view);

      if (clear !== requested) {
        next.placement = placementAt(clear, pitch, view);
      }
    }

    return next;
  });
  const bases = freeGroupBases([...otherParts, ...placed], pitch, view, partStretch);
  const boxes = placed.map((p) => tileBox(p, pitch, view, partStretch, bases));
  const slots = boxes.map((r, i) => (partStretch(placed[i]!).fills ? fillRows(r, [...others, ...boxes], view) : r));

  return {
    slots,
    panelId,
    commit() {
      const base = without(scene, ids, platesBeside(scene, extra, boundsOf(slots)));
      const record = scene.board.panels.find((p) => p.id === panelId);
      const next = plainRecord({
        ...record,
        id: panelId ?? newId('panel'),
        at: viewFraction(origin, view, { x: 0, y: 0 }),
        parts: placed
      });

      // Earlier tiles win collisions. Remaining tiles cascade cleanly in spatial order.
      return settleBoard(pruneOwned({ ...base, panels: [next, ...base.panels] }), pitch, view, next.id);
    }
  };
}

/** The floating plates a kit brings, laid beside the tiles it placed instead of over them; its folders stay as they are. */
function platesBeside({ pitch, view }: Scene, panels: Panel[], placed: Rect) {
  return panels.map((panel) => {
    if (!panel.floating || panel.owner) {
      return panel;
    }

    const { rect } = frameAt(pitch, panel, { x: 0, y: 0 });
    return { ...panel, at: viewFraction(besideRect(padded(placed), rect, view), view, panel.at) };
  });
}

/** Keep the edge opposite the dragged resize handle anchored for both corner and free placements. */
function anchoredResizePlacement(
  placement: Placement,
  dCols: number,
  dRows: number,
  dirX: -1 | 0 | 1,
  dirY: -1 | 0 | 1
): Placement {
  if ('corner' in placement) {
    const anchoredRight = placement.corner.endsWith('R');
    const anchoredBottom = placement.corner.startsWith('B');
    const column = dirX !== 0 && (dirX === -1) !== anchoredRight ? Math.max(0, placement.column - dCols) : placement.column;
    const row = dirY !== 0 && (dirY === -1) !== anchoredBottom ? Math.max(0, placement.row - dRows) : placement.row;

    return { ...placement, column, row };
  }

  return freePlacement(
    placement.at,
    (placement.column ?? 0) - (dirX === -1 ? dCols : 0),
    (placement.row ?? 0) - (dirY === -1 ? dRows : 0)
  );
}

/** Resize a board tile in place on its existing anchor so right- and bottom-wall tiles never detach into open space. */
function boardResizeLanding(scene: Scene, entry: VisiblePanelEntry, resized: Part) {
  const { pitch, view, entries } = scene;
  const ids = new Set([resized.id]);
  const otherParts: Part[] = [];
  const others = entries.flatMap(({ panel, frame }) => {
    if (panel.owner || panel.floating) {
      return [];
    }

    return panel.parts
      .filter((part) => part.id !== resized.id)
      .map((part) => {
        otherParts.push(part);

        return frame.tiles.get(part.id)!;
      });
  });
  const bases = freeGroupBases([...otherParts, resized], pitch, view, partStretch);
  const box = tileBox(resized, pitch, view, partStretch, bases);
  const slot = partStretch(resized).fills ? fillRows(box, others, view) : box;
  const panelId = entry.panel.parts.length === 1 ? entry.panel.id : undefined;

  return {
    slots: [slot],
    panelId,
    commit() {
      const base = without(scene, ids);
      const record = scene.board.panels.find((p) => p.id === panelId);
      const next = plainRecord({
        ...record,
        id: panelId ?? newId('panel'),
        at: viewFraction({ x: box.left, y: box.top }, view, { x: 0, y: 0 }),
        parts: [{ ...resized, cell: { column: 0, row: 0 } }]
      });

      return settleBoard(pruneOwned({ ...base, panels: [next, ...base.panels] }), pitch, view, next.id);
    }
  };
}

/**
 * The parts `ids` of `scene` as a group: a panel `id` over the drawing, where they are, with a grip of its own. At a wall where
 * they were all that stood it makes a column. `show` gives the entries of a board.
 */
export function grouped(scene: Scene, ids: ReadonlySet<string>, id: string, show: (board: Board) => VisiblePanelEntry[]): Board | undefined {
  const { parts, origin } = selectedBlock(scene, ids);

  if (parts.length === 0) {
    return undefined;
  }

  const { pitch, view, editing } = scene;
  const left = without(scene, new Set(ids));
  const panel: Panel = { id, at: { x: 0, y: 0 }, floating: true, parts };
  const own = container(panel, pitch, view, editing, [], partStretch);
  // Its parts stay where they are, under the grip.
  const entry = { ...own, frame: movedFrame(own.frame, { x: origin.x - own.frame.origin.x, y: origin.y - own.frame.origin.y }) };
  const after = { ...scene, board: { ...left, panels: [...left.panels, panel] }, entries: show(left) };
  const { rect } = entry.frame;
  // By its middle: over parts at the top of the screen the grip is past the edge.
  const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  const docks = dockZones({ ...after, stretch: partStretch }, new Set([id]), entry, after.chipsOf).filter(({ dock }) => dock.kind === 'wall');
  return landing({ type: 'panel', pointer: 0, start: point, point, carried: true, scene: after, entry, docks })?.commit();
}

/** The parts of group `id`, which lies over the drawing, as tiles of the board where they are. */
export function ungrouped(scene: Scene, id: string, show: (board: Board) => VisiblePanelEntry[]): Board | undefined {
  const entry = scene.entries.find(({ panel }) => panel.id === id);
  const stored = scene.board.panels.find((panel) => panel.id === id);

  if (!entry || !stored?.floating) {
    return undefined;
  }

  const board = { ...scene.board, panels: scene.board.panels.filter((panel) => panel !== stored) };
  const after = { ...scene, board, entries: show(board) };
  return boardLanding(after, fromOrigin(stored.parts), entry.frame.origin, newId('panel'), []).commit();
}

/** Persist placements of tiles displaced by a collision so stored positions match the drawn board. */
function settleBoard(board: Board, pitch: number, view: View, fixedPanelId?: string): Board {
  const resolved = new Map(
    boardTiles(board, pitch, view, partStretch, fixedPanelId).flatMap(({ panel }) =>
      panel.parts.map((part) => [part.id, part])
    )
  );
  let changed = false;
  const panels = board.panels.map((panel) => {
    if (panel.owner || panel.floating) {
      return panel;
    }

    let panelChanged = false;
    const parts = panel.parts.map((part) => {
      const next = resolved.get(part.id)?.placement;

      if (!next || next === part.placement) {
        return part;
      }

      panelChanged = true;

      return { ...part, placement: next };
    });

    if (!panelChanged) {
      return panel;
    }

    changed = true;

    return { ...panel, parts };
  });

  return changed ? { ...board, panels } : board;
}

/** Materialize legacy placements only on an actual edit. Keep unreadable records and original spans. */
export function without(scene: Scene, ids: Set<string>, extra: Panel[] = [], replace?: string) {
  const shown = new Map(scene.entries.flatMap(({ panel }) => panel.parts.map((p) => [p.id, p] as const)));
  const panels = scene.board.panels.flatMap((panel) => {
    if (panel.id === replace) {
      return [panel];
    }

    const parts = panel.parts.filter((part) => !ids.has(part.id));

    if (!parts.length && panel.parts.length && (!panel.floating || panel.removeWhenEmpty)) {
      return [];
    }

    if (panel.owner || panel.floating) {
      return [{ ...panel, parts }];
    }

    return [
      plainRecord({
        ...panel,
        parts: parts.map((part) => {
          const display = shown.get(part.id);

          if (!display || part.placement) {
            return part;
          }

          const cell = part.cell.column < 0 || part.cell.row < 0 ? display.cell : part.cell;

          return { ...part, cell, placement: display.placement };
        })
      })
    ];
  });

  return { ...scene.board, panels: [...panels, ...extra] };
}

function plainRecord(panel: Panel) {
  const record = { ...panel };
  delete record.dock;
  delete record.dockY;
  delete record.attachment;
  return record;
}

/** Build a portable local grid from actual screen positions, using stored sizes for stretched strips. */
export function selectedBlock(scene: Scene, ids: ReadonlySet<string>) {
  const chosen = scene.entries.flatMap(({ panel, frame }) =>
    panel.parts
      .filter((p) => ids.has(p.id))
      .map((p) => ({ part: findPart(scene.board, p.id)!.part, rect: frame.tiles.get(p.id)! }))
  );
  const rect = boundsOf(chosen.map((p) => p.rect));
  const origin = { x: rect.left, y: rect.top };
  const parts = chosen.reduce<Part[]>(
    (parts, { part, rect }) =>
      placePart(parts, {
        ...part,
        placement: undefined,
        cell: nearestCell(scene.pitch, origin, { x: rect.left, y: rect.top })
      }),
    []
  );
  const host = scene.entries.find(
    ({ panel }) =>
      !panel.owner && !panel.floating && panel.parts.length === ids.size && panel.parts.every((p) => ids.has(p.id))
  );

  return {
    parts: fromOrigin(parts),
    origin,
    rect,
    panelId: host?.panel.id ?? newId('panel'),
    span: partsBounds(parts)
  };
}

/** Map a press on a stretched strip proportionally onto its natural-size ghost so lifting never snaps away. */
export function grabBlock(block: ReturnType<typeof selectedBlock>, point: Point, pitch: number) {
  const axis = (distance: number, rendered: number, natural: number) => {
    if (rendered > natural + 0.01) {
      return clamp((distance / rendered) * natural, natural);
    }

    return clamp(distance, natural);
  };

  return {
    x: axis(point.x - block.origin.x, block.rect.width, block.span.columns * pitch - cellGap),
    y: axis(point.y - block.origin.y, block.rect.height, block.span.rows * pitch - cellGap)
  };
}
