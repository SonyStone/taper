import { cardWidth, handleHeight, placeAt, type NoticePlace } from '../../features/notifications';
import {
  capacity,
  cellGap,
  clamp,
  cornerAt,
  freePlacement,
  padded,
  panelPadding,
  viewFraction,
  type Board,
  type Panel,
  type PanelFrame,
  type Part,
  type Placement,
  type Point,
  type Rect,
  type StretchResolver,
  type View
} from './board';
import { legacyTiles } from './legacyTiles';
import { shownSpans, tileScreen, withSpans } from './sectionFit';

type Corner = 'TL' | 'TR' | 'BL' | 'BR';

/** A neighbouring tile footprint with its optional stored placement for snapping into the same anchor grid. */
export type SnapTarget = Rect & { placement?: Placement };

/**
 * Each normal tile has one independent position. Panel IDs group storage and semantic nodes only. The sections among them
 * are as high as their column has room for, and a tile that was stretched has its size to the pixel (`shownSpans`), which
 * changes nothing that is stored.
 */
export function boardTiles(
  board: Board,
  pitch: number,
  view: View,
  stretch: StretchResolver,
  fixedPanelId?: string
) {
  const stored = legacyTiles(board, pitch, view, stretch);
  const { records, placements } = withShownSpans(stored, board, pitch, view, stretch);
  const allParts = records.flatMap((panel) => panel.parts);
  const bases = freeGroupBases(allParts, pitch, view, stretch);
  const desired = new Map<string, Rect>(allParts.map((part) => [part.id, tileBox(part, pitch, view, stretch, bases)]));
  const tiles = new Map<string, Rect>();
  const pending: { part: Part; rect: Rect }[] = [];
  const ordered =
    fixedPanelId === undefined
      ? allParts
      : [
          ...records.filter((panel) => panel.id === fixedPanelId).flatMap((panel) => panel.parts),
          ...records
            .filter((panel) => panel.id !== fixedPanelId)
            .flatMap((panel) => panel.parts)
            .sort((a, b) => compareCascadeOrder(a, b, desired.get(a.id)!, desired.get(b.id)!))
        ];

  for (const part of ordered) {
    const rect = desired.get(part.id)!;
    const corner = part.placement && 'corner' in part.placement ? part.placement.corner : undefined;
    const placed = vacancy(rect, [...tiles.values()], pitch, view, corner?.startsWith('B'), corner?.endsWith('R'));
    tiles.set(part.id, placed);

    if (stretch(part)?.fills && onSide(placed, view)) {
      pending.push({ part, rect: placed });
    }
  }

  // Expand only after all fixed obstacles are known. No positioning decision reads expanded height.
  for (const { rect, part } of pending) {
    const expanded = fillRows(rect, [...tiles.values()], view);
    tiles.set(part.id, expanded);
  }

  return records.map((panel) => {
    const boxes = new Map(panel.parts.map((part) => [part.id, tiles.get(part.id)!]));
    const regions = [...boxes.values()].map(padded);
    const rect = boundsOf(regions);
    const origin = { x: rect.left + panelPadding, y: rect.top + panelPadding };
    const parts = panel.parts.map((part) => {
      const box = boxes.get(part.id)!;
      const requested = desired.get(part.id)!;
      const cell = { column: Math.round((box.left - origin.x) / pitch), row: Math.round((box.top - origin.y) / pitch) };
      const span = {
        columns: Math.round((box.width + cellGap) / pitch),
        rows: Math.max(1, Math.floor((box.height + cellGap) / pitch))
      };
      const moved = Math.abs(requested.left - box.left) >= 0.01 || Math.abs(requested.top - box.top) >= 0.01;
      const placedRect = Math.abs(requested.height - box.height) < 0.01 ? box : { ...box, height: requested.height };
      const placement = !moved
        ? (placements.get(part.id) ?? part.placement)
        : displacedPlacement(part, requested, placedRect, pitch, view, stretch);

      return { ...part, cell, span, placement };
    });

    return { panel: { ...panel, parts }, frame: { tiles: boxes, rect, regions, origin } satisfies PanelFrame };
  });
}

/** The records of `stored` with each tile in the size it shows at, and the stored places of the tiles that moved for it. */
function withShownSpans(stored: Panel[], board: Board, pitch: number, view: View, stretch: StretchResolver) {
  const before = stored.flatMap(({ parts }) => parts);
  const placements = new Map<string, Placement>();
  const spans = shownSpans(before, board, pitch, view, stretch);

  if (spans.size === 0) {
    return { records: stored, placements };
  }

  const shown = new Map(withSpans(before, spans, tileScreen(pitch, view, stretch)).map((part) => [part.id, part]));
  before.forEach(({ id, placement }) => placement && placements.set(id, placement));
  return {
    records: stored.flatMap((panel) => {
      const parts = panel.parts.flatMap(({ id }) => shown.get(id) ?? []);
      return parts.length > 0 ? [{ ...panel, parts }] : [];
    }),
    placements
  };
}

/** Snap a block by its nearest wall or by a nearby tile's local grid. */
export function snap(rect: Rect, others: readonly SnapTarget[], pitch: number, view: View): Placement {
  const limit = pitch * 0.47;
  const dx = view.width - rect.width - panelPadding;
  const dy = view.height - rect.height - panelPadding;
  const right = rect.left - panelPadding > dx - rect.left;
  const bottom = rect.top - panelPadding > dy - rect.top;

  if (Math.min(rect.left - panelPadding, dx - rect.left, rect.top - panelPadding, dy - rect.top) <= limit) {
    return cornerAt(rect, pitch, view, right, bottom);
  }

  let best = Infinity;
  let result = rect;
  let matched: { target: SnapTarget; dCol: number; dRow: number } | undefined;

  for (const other of others) {
    const dCol = Math.round((rect.left - other.left) / pitch);
    const dRow = Math.round((rect.top - other.top) / pitch);
    const x = other.left + dCol * pitch;
    const y = other.top + dRow * pitch;
    const candidate = { ...rect, left: x, top: y };
    const gapX = Math.max(x - other.left - other.width, other.left - x - rect.width);
    const gapY = Math.max(y - other.top - other.height, other.top - y - rect.height);
    const distance = Math.hypot(x - rect.left, y - rect.top);

    if (distance < best && Math.abs(Math.max(gapX, gapY) - cellGap) < 0.01) {
      best = distance;
      result = candidate;
      matched = { target: other, dCol, dRow };
    }
  }

  if (best === Infinity || !matched) {
    return { at: viewFraction({ x: rect.left, y: rect.top }, view, { x: 0, y: 0 }) };
  }

  const targetPlacement = matched.target.placement;

  if (targetPlacement && 'at' in targetPlacement) {
    return freePlacement(
      targetPlacement.at,
      (targetPlacement.column ?? 0) + matched.dCol,
      (targetPlacement.row ?? 0) + matched.dRow
    );
  }

  return placementAt(
    result,
    pitch,
    view,
    targetPlacement && 'corner' in targetPlacement ? targetPlacement.corner : undefined
  );
}

/** Preserve exact free origins, including when editing another part in a legacy grid. */
export function placementAt(rect: Rect, pitch: number, view: View, preferred?: Corner): Placement {
  const right = rect.left + rect.width / 2 > view.width / 2;
  const bottom = rect.top + rect.height / 2 > view.height / 2;
  const nearest: Corner = bottom ? (right ? 'BR' : 'BL') : right ? 'TR' : 'TL';
  const candidates: Corner[] = [
    ...(preferred ? [preferred] : []),
    nearest,
    ...(['TL', 'TR', 'BL', 'BR'] as const)
  ];
  const tried = new Set<Corner>();

  for (const corner of candidates) {
    if (tried.has(corner)) {
      continue;
    }

    tried.add(corner);
    const anchor = cornerAt(rect, pitch, view, corner.endsWith('R'), corner.startsWith('B'));
    const point = resolve(anchor, rect, pitch, view);

    if (Math.abs(point.left - rect.left) < 0.01 && Math.abs(point.top - rect.top) < 0.01) {
      return anchor;
    }
  }

  return { at: viewFraction({ x: rect.left, y: rect.top }, view, { x: 0, y: 0 }) };
}

/**
 * Compute one clamped origin per shared free anchor (`at`), so multi-tile free groups shift together inside the
 * viewport on resize or rotation instead of clamping individual tiles onto each other.
 */
export function freeGroupBases(parts: readonly Part[], pitch: number, view: View, stretch: StretchResolver) {
  const groups = new Map<
    string,
    { at: Point; minLeft: number; maxRight: number; minTop: number; maxBottom: number }
  >();

  for (const part of parts) {
    const placement = part.placement;

    if (!placement || !('at' in placement)) {
      continue;
    }

    const { width, height } = tileSize(part, pitch, view, stretch);
    const relLeft = (placement.column ?? 0) * pitch;
    const relTop = (placement.row ?? 0) * pitch;
    const key = freeGroupKey(placement.at);
    const existing = groups.get(key);

    if (existing) {
      existing.minLeft = Math.min(existing.minLeft, relLeft);
      existing.maxRight = Math.max(existing.maxRight, relLeft + width);
      existing.minTop = Math.min(existing.minTop, relTop);
      existing.maxBottom = Math.max(existing.maxBottom, relTop + height);
    } else {
      groups.set(key, {
        at: placement.at,
        minLeft: relLeft,
        maxRight: relLeft + width,
        minTop: relTop,
        maxBottom: relTop + height
      });
    }
  }

  const bases = new Map<string, Point>();

  for (const [key, group] of groups) {
    const groupWidth = group.maxRight - group.minLeft;
    const groupHeight = group.maxBottom - group.minTop;
    const left =
      panelPadding +
      clamp(group.at.x * view.width + group.minLeft - panelPadding, view.width - groupWidth - 2 * panelPadding);
    const top =
      panelPadding +
      clamp(group.at.y * view.height + group.minTop - panelPadding, view.height - groupHeight - 2 * panelPadding);
    bases.set(key, { x: left - group.minLeft, y: top - group.minTop });
  }

  return bases;
}

/** Project one requested cell footprint. Edge strips initially claim one row. */
export function tileBox(
  part: Part,
  pitch: number,
  view: View,
  stretch: StretchResolver,
  bases?: ReadonlyMap<string, Point>
): Rect {
  const placement = part.placement!;
  const size = tileSize(part, pitch, view, stretch);

  return { ...resolve(placement, size, pitch, view, bases), ...size };
}

function tileSize(part: Part, pitch: number, view: View, stretch: StretchResolver) {
  const placement = part.placement!;
  const width = Math.min(part.span.columns, capacity(view.width, pitch)) * pitch - cellGap;
  let height = Math.min(part.span.rows, capacity(view.height, pitch)) * pitch - cellGap;

  if ('corner' in placement && placement.column === 0 && stretch(part)?.fills) {
    height = pitch - cellGap;
  }

  return { width, height };
}

function resolve(placement: Placement, size: View, pitch: number, view: View, bases?: ReadonlyMap<string, Point>) {
  const axis = (distance: number, length: number, extent: number) =>
    panelPadding + clamp(distance, extent - length - 2 * panelPadding);

  if ('at' in placement) {
    const base = bases?.get(freeGroupKey(placement.at));
    const x = (base ? base.x : placement.at.x * view.width) + (placement.column ?? 0) * pitch;
    const y = (base ? base.y : placement.at.y * view.height) + (placement.row ?? 0) * pitch;

    return {
      left: axis(x - panelPadding, size.width, view.width),
      top: axis(y - panelPadding, size.height, view.height)
    };
  }

  const { corner, column, row } = placement;

  return {
    left: axis(
      corner.endsWith('R') ? view.width - size.width - 2 * panelPadding - column * pitch : column * pitch,
      size.width,
      view.width
    ),
    top: axis(
      corner.startsWith('B') ? view.height - size.height - 2 * panelPadding - row * pitch : row * pitch,
      size.height,
      view.height
    )
  };
}

function displacedPlacement(
  part: Part,
  requested: Rect,
  placed: Rect,
  pitch: number,
  view: View,
  stretch: StretchResolver
): Placement {
  if (stretch(part)?.fills && onSide(placed, view)) {
    const right = Math.abs(placed.left + placed.width - (view.width - panelPadding)) < 0.01;
    return cornerAt(placed, pitch, view, right, false);
  }

  const current = part.placement;

  if (current && 'at' in current) {
    const dCol = Math.round((placed.left - requested.left) / pitch);
    const dRow = Math.round((placed.top - requested.top) / pitch);
    const unclampedX = current.at.x * view.width + (current.column ?? 0) * pitch;
    const unclampedY = current.at.y * view.height + (current.row ?? 0) * pitch;

    if (
      Math.abs(requested.left - unclampedX) < 0.01 &&
      Math.abs(requested.top - unclampedY) < 0.01 &&
      Math.abs(placed.left - (requested.left + dCol * pitch)) < 0.01 &&
      Math.abs(placed.top - (requested.top + dRow * pitch)) < 0.01
    ) {
      return freePlacement(current.at, (current.column ?? 0) + dCol, (current.row ?? 0) + dRow);
    }
  }

  return placementAt(placed, pitch, view, current && 'corner' in current ? current.corner : undefined);
}

function freeGroupKey(at: Point) {
  return `${at.x},${at.y}`;
}

function compareCascadeOrder(a: Part, b: Part, ra: Rect, rb: Rect) {
  const aBottom = a.placement && 'corner' in a.placement && a.placement.corner.startsWith('B') ? 1 : 0;
  const bBottom = b.placement && 'corner' in b.placement && b.placement.corner.startsWith('B') ? 1 : 0;

  if (aBottom !== bBottom) {
    return aBottom - bBottom;
  }

  const dy = aBottom ? rb.top - ra.top : ra.top - rb.top;

  if (Math.abs(dy) >= 0.01) {
    return dy;
  }

  const aRight = a.placement && 'corner' in a.placement && a.placement.corner.endsWith('R');

  return aRight ? rb.left - ra.left : ra.left - rb.left;
}

/**
 * Resolve a collision once. Wall-mounted tiles search all open slots along their own wall first (downward/rightward
 * by default, or upward/leftward when `preferUp`/`preferLeft` is set) before ever stepping inward into open canvas.
 */
export function vacancy(
  rect: Rect,
  others: Rect[],
  pitch: number,
  view: View,
  preferUp = false,
  preferLeft = false
): Rect {
  const fits = (r: Rect) => !others.some((o) => conflict(r, o));

  if (fits(rect)) {
    return rect;
  }

  const inBounds = (left: number, top: number) =>
    left >= panelPadding - 0.01 &&
    top >= panelPadding - 0.01 &&
    left + rect.width + panelPadding <= view.width + 0.01 &&
    top + rect.height + panelPadding <= view.height + 0.01;
  const columns = capacity(view.width, pitch);
  const rows = capacity(view.height, pitch);
  const syOrder = preferUp ? [-1, 1] : [1, -1];
  const sxOrder = preferLeft ? [-1, 1] : [1, -1];

  const verticalWall = onSide(rect, view);
  const horizontalWall = onHorizontalWall(rect, view);

  if (verticalWall || horizontalWall) {
    const limit = Math.max(rows, columns);

    for (let d = 1; d <= limit; d++) {
      if (verticalWall && d <= rows) {
        for (const sy of syOrder) {
          const top = rect.top + sy * d * pitch;

          if (!inBounds(rect.left, top)) {
            continue;
          }

          const box = { ...rect, top };

          if (fits(box)) {
            return box;
          }
        }
      }

      if (horizontalWall && d <= columns) {
        for (const sx of sxOrder) {
          const left = rect.left + sx * d * pitch;

          if (!inBounds(left, rect.top)) {
            continue;
          }

          const box = { ...rect, left };

          if (fits(box)) {
            return box;
          }
        }
      }
    }
  }

  for (let d = 1; d <= rows + columns; d++) {
    for (let i = 0; i <= d; i++) {
      const x = onSide(rect, view) ? i : d - i;
      const y = d - x;

      for (const sx of sxOrder) {
        for (const sy of syOrder) {
          const left = rect.left + sx * x * pitch;
          const top = rect.top + sy * y * pitch;

          if (!inBounds(left, top)) {
            continue;
          }

          const box = { ...rect, left, top };

          if (fits(box)) {
            return box;
          }
        }
      }
    }
  }

  return rect;
}

function conflict(a: Rect, b: Rect) {
  return (
    a.left < b.left + b.width + cellGap - 0.01 &&
    b.left < a.left + a.width + cellGap - 0.01 &&
    a.top < b.top + b.height + cellGap - 0.01 &&
    b.top < a.top + a.height + cellGap - 0.01
  );
}

/** Expand a side-wall strip downward until it meets an obstacle below it or the viewport bottom rim. */
export function fillRows(rect: Rect, others: Rect[], view: View) {
  if (!onSide(rect, view)) {
    return rect;
  }

  let bottom = view.height - panelPadding;

  for (const b of others) {
    if (b.top > rect.top + 0.01 && b.left < rect.left + rect.width - 0.01 && b.left + b.width > rect.left + 0.01) {
      bottom = Math.min(bottom, b.top - cellGap);
    }
  }

  return { ...rect, height: Math.max(rect.height, bottom - rect.top) };
}

function onSide(r: Rect, view: View) {
  return Math.abs(r.left - panelPadding) < 0.01 || Math.abs(r.left + r.width - (view.width - panelPadding)) < 0.01;
}

function onHorizontalWall(r: Rect, view: View) {
  return Math.abs(r.top - panelPadding) < 0.01 || Math.abs(r.top + r.height - (view.height - panelPadding)) < 0.01;
}

/** Tight axis-aligned bounding rectangle enclosing a non-empty list of rectangles. */
export function boundsOf(rects: readonly Rect[]): Rect {
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));

  return {
    left,
    top,
    width: Math.max(...rects.map((r) => r.left + r.width)) - left,
    height: Math.max(...rects.map((r) => r.top + r.height)) - top
  };
}

/**
 * Where notifications come up while the user has not chosen a place, and how wide they may be there: as far up and as
 * far right over the drawing as there is room between the panels for a card of a few lines. The bars of the tools lie in
 * the middle at the bottom and, for selections, at the top; a card that does not pass beside that one goes under it. On
 * a small screen a card is made narrower to lie beside the panels, and where even that fits nowhere, it lies over them.
 */
export function noticeRoom(pitch: number, board: Board, view: View, stretch: StretchResolver): { place: NoticePlace; widest: number } {
  const plates = boardTiles(board, pitch, view, stretch).flatMap(({ frame }) => frame.regions);
  const area = safeArea(pitch, board, view, stretch);
  const usual = cardWidth(view);
  const barRight = area.left + area.width / 2 + selectionBar.width / 2;
  const tops = [topRow, selectionBar.bottom, ...plates.map(({ top, height }) => top + height + cornerGap)]
    .filter((top) => top >= topRow && top + noticeHeight <= view.height - toolBars).sort((a, b) => a - b);

  for (const width of [usual, Math.min(usual, leastNotice)]) {
    for (const top of tops) {
      const free = freeSpans({ top, height: noticeHeight }, plates, view.width).filter((span) => span.right - span.left >= width).at(-1);
      const widest = free && Math.min(usual, free.right - free.left);
      if (widest && (top >= selectionBar.bottom || free.right - widest >= barRight)) {
        // In the lower half the cards grow upwards, from the line that the last of them stands on.
        const edge = top + noticeHeight / 2 > view.height / 2 ? top + noticeHeight - handleHeight : top;
        return { place: placeAt({ left: free.right - widest, top: edge }, { ...view, widest }), widest };
      }
    }
  }

  return { place: placeAt({ left: view.width, top: selectionBar.bottom }, view), widest: usual };
}

/** What `plates` leave free of the rows of `band`, from left to right, less a gap to each. */
function freeSpans(band: { top: number; height: number }, plates: readonly Rect[], width: number) {
  const spans: { left: number; right: number }[] = [];
  let left = 0;
  const taken = plates.filter(({ top, height }) => top < band.top + band.height && band.top < top + height).sort((a, b) => a.left - b.left);
  for (const plate of [...taken, { left: width, width: 0 }]) {
    spans.push({ left: left + cornerGap, right: plate.left - cornerGap });
    left = Math.max(left, plate.left + plate.width);
  }

  return spans;
}

/** Height at the top edge for the bar of the layout editor and the row of panels. */
const topRow = 74;
const cornerGap = 12;
/** The room in the middle for the bar of selections with its row of settings, or the layout editor's on a phone. */
const selectionBar = { width: 520, bottom: 194 };
/** Height at the bottom edge for the bars of the other tools, over the row of panels there. */
const toolBars = 132;
/** A card with a title, two lines and a row of buttons; and the narrowest one worth reading. */
const noticeHeight = 120;
const leastNotice = 260;

/** Remaining continuous space for host popups and notices. Never feeds back into board placement. */
export function safeArea(pitch: number, board: Board, view: View, stretch: StretchResolver) {
  let left = 0;
  let right = view.width;

  for (const { frame } of boardTiles(board, pitch, view, stretch)) {
    for (const r of frame.regions) {
      if (r.height < r.width || r.width > view.width / 2) {
        continue;
      }

      if (Math.abs(r.left) < 0.01) {
        left = Math.max(left, r.width);
      }

      if (Math.abs(r.left + r.width - view.width) < 0.01) {
        right = Math.min(right, r.left);
      }
    }
  }

  return { left, top: 0, width: Math.max(0, right - left), height: view.height };
}
