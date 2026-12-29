import {
  besideRect,
  cellGap,
  clamp,
  cornerAt,
  findPart,
  frameAt,
  freePlacement,
  fromOrigin,
  handleHeight,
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
import { resizeParts } from '../panelSize';
import { movePanels, stackOf, stackPanels, takeOut } from '../panelStacks';
import { partGrows, partStretch } from '../parts';
import { canDropParts, container, type VisiblePanelEntry } from '../windows';
import { distanceTo, overlap } from './boardGeometry';

/** All geometry is in board pixels. A gesture holds the same immutable scene until release. */
export type Scene = { board: Board; entries: VisiblePanelEntry[]; pitch: number; view: View; editing: boolean };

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

/** Discriminated pointer state, with positions relative to the board. */
export type Gesture = { pointer: number; start: Point; point: Point; carried: boolean; scene: Scene } & (
  | { type: 'select' }
  | { type: 'bar'; origin: Point }
  | {
      type: 'panel';
      entry: VisiblePanelEntry;
      /** The tab dragged out of its stack or along it; `entry` is its panel by itself. */
      tab?: string;
      /** The folder `entry` is being taken out of; the scene's board already has it out. */
      folder?: string;
    }
  /** A floating panel stretched by its left or right edge, its bottom or a corner. */
  | { type: 'size'; entry: VisiblePanelEntry; dirX: -1 | 0 | 1; dirY: 0 | 1; folder?: string }
  | { type: 'resize'; entry: VisiblePanelEntry; part: Part; dirX?: -1 | 0 | 1; dirY?: -1 | 0 | 1 }
  | ({ type: 'part' } & Cargo)
);

/** Pointer travel in CSS pixels before a press becomes a drag rather than a tap. */
export const tapDistance = 6;

/** Compute only proposed footprints. The closure applies the proposal once, on release. */
export function landing(drag: Gesture) {
  const { point, start, scene } = drag;
  const { pitch, view, entries, board } = scene;
  const delta = { x: point.x - start.x, y: point.y - start.y };

  if (drag.type === 'bar' || drag.type === 'select') {
    return;
  }

  if (drag.type === 'size') {
    const sized = sizedBoard(drag);
    return { slots: [], panelId: drag.entry.panel.id, commit: () => sized };
  }

  if (drag.type === 'panel') {
    const { frame, panel } = drag.entry;
    const stored = board.panels.find((p) => p.id === panel.id) ?? panel;
    const moving = drag.tab === undefined ? stackOf(board, stored).map(({ id }) => id) : [drag.tab];
    const over = stored.floating && !stored.pen ? stackUnder(drag, moving) : undefined;

    if (over) {
      const { grip } = over.entry.frame;
      return {
        slots: [grip!],
        panelId: panel.id,
        commit: () => stackPanels(withPlacements(scene), moving, over.entry.panel.id, over.index)
      };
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
    const local = localLanding(scene, next, []);

    return stored.floating && !stored.pen
      ? {
          ...local,
          commit: () =>
            drag.tab === undefined
              ? movePanels(withPlacements(scene), moving, at)
              : takeOut(withPlacements(scene), drag.tab, at)
        }
      : local;
  }

  if (drag.type === 'resize') {
    const { part, entry } = drag;
    const dirX = drag.dirX ?? 1;
    const dirY = drag.dirY ?? 1;
    const scaledDelta = { x: delta.x * dirX, y: delta.y * dirY };

    if (entry.panel.owner || entry.panel.floating) {
      const stored = board.panels.find((p) => p.id === entry.panel.id) ?? entry.panel;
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

      return localLanding(scene, local, [part.id]);
    }

    const storedPart = findPart(board, part.id)?.part ?? part;
    const box = entry.frame.tiles.get(part.id)!;
    const placement = part.placement ?? storedPart.placement ?? placementAt(box, pitch, view);
    const stretched = 'corner' in placement && placement.column === 0 && partStretch(part.kind) === 'rows';
    const baseSpan = stretched ? { columns: part.span.columns, rows: storedPart.span.rows } : part.span;
    const nextSpan = spanAfter(pitch, baseSpan, scaledDelta);
    const span = stretched && dirY === 0 ? { columns: nextSpan.columns, rows: storedPart.span.rows } : nextSpan;
    const dCols = span.columns - baseSpan.columns;
    const dRows = span.rows - baseSpan.rows;
    const anchored = anchoredResizePlacement(placement, dCols, dRows, dirX, dirY);

    return boardResizeLanding(scene, entry, { ...storedPart, span, placement: anchored });
  }

  const origin = { x: point.x - drag.grab.x, y: point.y - drag.grab.y };

  if (drag.floating) {
    const at = viewFraction({ x: origin.x - panelPadding, y: origin.y - panelPadding }, view, { x: 0, y: 0 });

    return localLanding(scene, { id: drag.panelId, floating: true, at, parts: drag.parts }, [], drag.panels);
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
  const target = entries.findLast(
    ({ panel, frame }) =>
      (panel.owner || panel.floating) &&
      frame.regions.some((r) => footprints.some((box) => overlap(box, r) > 0))
  );

  if (target) {
    if (!canDropParts(board, target.panel, ids)) {
      return;
    }

    const stored = board.panels.find((p) => p.id === target.panel.id) ?? target.panel;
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
 * The stack whose header the pointer carries panels `moving` over, and before which of its other tabs they would lie.
 * A tab over the header it was taken from changes its place there.
 */
function stackUnder({ scene, point }: Gesture, moving: readonly string[]) {
  const entry = scene.entries.findLast(
    ({ panel, tabs = [panel], frame, called }) =>
      panel.floating &&
      !panel.pen &&
      !called &&
      frame.grip &&
      tabs.some(({ id }) => !moving.includes(id)) &&
      distanceTo(point, frame.grip) <= stackReach
  );

  if (!entry) {
    return undefined;
  }

  const { panel, tabs = [panel], frame } = entry;
  return { entry, index: Math.round((point.x - frame.grip!.left) / tabWidth(frame.grip!.width, tabs.length)) };
}

/** How near a header, in CSS pixels, a carried panel joins it. */
const stackReach = 6;

/** The room of Close at the right end of a header, in CSS pixels. */
export const closeWidth = 30;

/** The width of each of `count` tabs in a header `width` wide, in CSS pixels. */
export function tabWidth(width: number, count: number) {
  return Math.min(110, Math.max(1, width - closeWidth) / count);
}

/** The board while a panel is stretched, with the edges away from the drag where they were. */
export function sizedBoard(drag: Extract<Gesture, { type: 'size' }>): Board {
  const { entry, dirX, dirY, start, point, scene } = drag;
  const { pitch, view, board } = scene;
  const { rect } = entry.frame;
  const { parts } = entry.panel;
  const before = partsBounds(parts);
  const fit = (room: number) => Math.floor((room - 2 * panelPadding + cellGap) / pitch);
  const most = {
    columns: fit(dirX < 0 ? rect.left + rect.width : view.width - rect.left),
    rows: fit(view.height - rect.top - handleHeight(entry.panel))
  };
  const by = (axis: keyof Span, moved: number) =>
    Math.min(Math.round(moved / pitch), Math.max(0, most[axis] - before[axis]));
  const sized = fromOrigin(
    resizeParts(parts, { columns: by('columns', (point.x - start.x) * dirX), rows: by('rows', (point.y - start.y) * dirY) }, partGrows)
  );
  const left = rect.left - (dirX < 0 ? (partsBounds(sized).columns - before.columns) * pitch : 0);
  const at = viewFraction({ x: left, y: rect.top }, view, entry.panel.at);
  const ids = new Set(stackOf(board, board.panels.find(({ id }) => id === entry.panel.id) ?? entry.panel).map(({ id }) => id));

  return {
    ...board,
    panels: board.panels.map((panel) =>
      ids.has(panel.id) ? { ...panel, at, ...(panel.id === entry.panel.id && { parts: sized }) } : panel
    )
  };
}

/** The scene's board with every part's placement kept, as an edit leaves it. */
function withPlacements(scene: Scene) {
  return without(scene, new Set());
}

function localLanding(scene: Scene, panel: Panel, ids: string[], extra: Panel[] = []) {
  const { frame } = container(panel, scene.pitch, scene.view, scene.editing, scene.entries);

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
    const next: Part = { ...part, placement };

    // A bottom-aligned strip still expands downward from its first visible row.
    if ('corner' in placement && placement.column === 0 && partStretch(part.kind)) {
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
    } else if (partStretch(part.kind) && parts.length === 1) {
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
  const slots = boxes.map((r, i) => (partStretch(placed[i]!.kind) ? fillRows(r, [...others, ...boxes], view) : r));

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
  const slot = partStretch(resized.kind) ? fillRows(box, others, view) : box;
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
