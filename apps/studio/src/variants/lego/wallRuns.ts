import {
  cellGap,
  cellsIn,
  maxSpan,
  movedRect,
  padded,
  panelPadding,
  type Board,
  type Part,
  type Rect,
  type Side,
  type Span,
  type StretchResolver,
  type TileSize,
  type View
} from './board';
import { placementAt } from './layout';
import { growing, resizeParts } from './panelSize';
import { corneredAt, docked, exactly, huggingRows, isSection, leastOf, resizedTiles, shownSpans, tileScreen, type Cornered } from './sectionFit';
import type { VisiblePanelEntry } from './windows';

/*
 * The tiles that stand along the walls of the screen, as columns and bars that are resized as one: by the edge towards the
 * drawing, and by the seams between the tiles of a column. A change is a list of tiles with what each of them moves and
 * grows; tiles it does not name stay as they are stored.
 */

/** A tile as seen from a wall: `near` and `far` are its distances from it, `from` and `to` its ends along it, in pixels. */
type Stand = { part: Part; rect: Rect; near: number; far: number; from: number; to: number };

/** Tiles on neighbouring rows of a wall that reach equally far from it, with those between them that reach less far. */
export type WallRun = {
  wall: Side;
  /** How far the tiles reach from the wall, in pixels, and where along it they begin and end. */
  depth: number;
  from: number;
  to: number;
  /** Tiles that share rows with one another, from one end of the run to the other. */
  bands: readonly (readonly Stand[])[];
};

/** By how many cells a tile grows and moves for it, away from the wall or, in a seam, down it. */
type Change = { stand: Stand; shift: number; growth: number };

/** What a run is resized by: its edge towards the drawing, or the seam under the band of that number. */
export type WallEdge = {
  id: string;
  run: WallRun;
  seam?: number;
  /** Where it takes a press. */
  rect: Rect;
  /** How far `rect` reaches over the line that is moved, in pixels: out of the plate, or for a seam above the middle of the gap. */
  out: number;
  /** How far it can be moved, in cells away from the wall or, a seam, down: both ways from where it is, at 0. */
  range: { from: number; to: number };
  /** The moves among these with which a section at a seam is just as high as what lies in it. */
  fits: readonly number[];
};

/** The tiles of `board` as they are shown, and what they are measured by. */
export type WallScene = { board: Board; entries: readonly VisiblePanelEntry[]; pitch: number; view: View; stretch: StretchResolver };

/** The runs of every wall. Tiles that reach from one wall to the opposite one are in none between those two. */
export function wallRuns(entries: readonly VisiblePanelEntry[], view: View): WallRun[] {
  const tiles = tilesOf(entries);
  return walls.flatMap((wall) => {
    const bands = bandsAt(tiles.map((tile) => standAt(wall, tile, view)), extentFrom(wall, view));
    const taken = new Set<(typeof bands)[number]>();

    return bands.flatMap((first, start): WallRun[] => {
      if (taken.has(first)) {
        return [];
      }

      const depth = reach(first);
      let last = start;

      for (let i = start + 1; i < bands.length && near(bands[i - 1]!.to + cellGap, bands[i]!.from); i++) {
        const other = reach(bands[i]!);

        if (near(other, depth)) {
          last = i;
          taken.add(bands[i]!);
        } else if (other > depth) {
          break;
        }
      }

      const run = bands.slice(start, last + 1);
      return [{ wall, depth, from: first.from, to: run.at(-1)!.to, bands: run.map(({ stands }) => stands) }];
    });
  });
}

/** The plate of `run`, with its rim. */
export function runRect({ wall, depth, from, to }: WallRun, view: View): Rect {
  const length = depth - panelPadding;
  const start = wall === 'left' || wall === 'top' ? panelPadding : extentFrom(wall, view) - depth;
  return padded(
    upright(wall)
      ? { left: start, top: from, width: length, height: to - from }
      : { left: from, top: start, width: to - from, height: length }
  );
}

/** The edges that can be dragged now, at least one way. Only columns have seams. */
export function wallEdges(scene: WallScene): WallEdge[] {
  const runs = wallRuns(scene.entries, scene.view);

  return runs.flatMap((run): WallEdge[] => {
    const plate = runRect(run, scene.view);
    const edges = [undefined, ...(upright(run.wall) ? run.bands.slice(0, -1).map((_, index) => index) : [])];

    return edges.flatMap((seam) => {
      const range = seam === undefined ? edgeRange(scene, run, runs) : seamRange(scene, run, seam);

      if ((range.to - range.from) * scene.pitch < slack) {
        return [];
      }

      const first = seam === undefined ? run.bands.flat().find(({ far }) => near(far, run.depth))! : run.bands[seam]![0]!;
      const id = `${run.wall}:${seam === undefined ? 'edge' : 'seam'}:${first.part.id}`;
      const fits = seam === undefined ? [] : fitsAt(scene, run, seam).filter((by) => by >= range.from && by <= range.to);
      const handled = seam !== undefined && [run.bands[seam]!, run.bands[seam + 1]!].some(([stand]) => stand && isSection(stand.part));
      return [{ id, run, seam, ...(handled ? groupSeam(scene, plate, run, seam) : edgeRect(plate, run, seam)), range, fits }];
    });
  });
}

/** Where the edge of `run`, whose plate is `plate`, or its seam under band `seam` takes a press. */
function edgeRect(plate: Rect, run: WallRun, seam?: number): Pick<WallEdge, 'rect' | 'out'> {
  return seam === undefined
    ? { rect: innerEdge(plate, run.wall), out: thickness - panelPadding }
    : { rect: { ...plate, top: end(run.bands[seam]!) + cellGap / 2 - thickness / 2, height: thickness }, out: thickness / 2 };
}

/** Where the seam under band `seam`, beside a section, takes a press: with the strip that the section under it is moved by, if that has one. */
function groupSeam({ entries }: WallScene, plate: Rect, run: WallRun, seam: number): Pick<WallEdge, 'rect' | 'out'> {
  const middle = end(run.bands[seam]!) + cellGap / 2;
  const [below] = run.bands[seam + 1]!;
  const frame = entries.find(({ section }) => section?.id === below!.part.id)?.frame;
  const strip = frame?.grip && !frame.header ? frame.grip : undefined;
  const top = middle - seamReach;
  const height = (strip ? strip.top + strip.height : middle + seamReach) - top;
  return { rect: { ...plate, top, height }, out: seamReach };
}

/** `edge` after it was moved `by` cells: where it is then, to show it while it is dragged. */
export function edgeMovedBy(edge: WallEdge, by: number, pitch: number): WallEdge {
  const move = within(by, edge.range) * pitch;
  const { rect, run: { wall }, seam } = edge;
  const [x, y] = seam !== undefined ? [0, move] : { left: [move, 0], right: [-move, 0], top: [0, move], bottom: [0, -move] }[wall];
  return { ...edge, rect: movedRect(rect, { x: x!, y: y! }) };
}

/**
 * `board` with `edge` moved `by` cells, which need not be whole, away from the wall or, a seam, down; as near to it as the
 * tiles allow. The parts that can stretch do, as in `resizeParts`. Buttons keep their size, so a run gets no narrower than its
 * widest row of them, and no tile outside the run moves. A section as high as its contents goes on being so. `board` must
 * have every placement stored. A seam moved where the screen has no room for the sections as they are stored keeps the whole
 * run as it shows.
 */
export function movedEdge(board: Board, scene: WallScene, edge: WallEdge, by: number): Board {
  const { run, seam } = edge;
  const { pitch, view, stretch } = scene;
  const move = within(by, edge.range);

  if (move === 0) {
    return board;
  }

  const axis = seam !== undefined || !upright(run.wall) ? 'rows' : 'columns';
  const changes = seam === undefined ? edgeMoved(scene, run, move) : seamMoved(scene, run, seam, move);
  const asShown = seam !== undefined && isSqueezed(board, scene, run);
  const all = [...(asShown ? run.bands.flat().map(still) : []), ...changes.filter(({ shift, growth }) => shift !== 0 || growth !== 0)];
  const changed = new Map(all.map((change) => [change.stand.part.id, change]));
  const hasSections = run.bands.flat().some(({ part }) => isSection(part));
  const tiles = board.panels.flatMap(({ parts }) => parts);
  const sizes = new Map(
    tiles.flatMap((part) => {
      const change = changed.get(part.id);
      return change ? [[part.id, sizeAfter(part, change)] as const] : [];
    })
  );
  const counted = tiles
    .map((part) => (changed.has(part.id) ? { ...part, placement: placementIn(run, changed.get(part.id)!.stand, seam === undefined, scene) } : part))
    .filter((part) => corneredAt(part));
  const moved = new Map(resizedTiles(counted, sizes, board, stretch, tileScreen(pitch, view, stretch)).map((part) => [part.id, part]));
  return {
    ...board,
    panels: board.panels.map((panel) =>
      panel.parts.some(({ id }) => moved.has(id)) ? { ...panel, parts: panel.parts.map((part) => moved.get(part.id) ?? part) } : panel
    )
  };

  function sizeAfter(part: Part, { stand, growth }: Change): TileSize {
    const length = standLength(stand, axis, pitch) + growth;

    if (axis === 'columns') {
      return growth === 0 ? {} : { columns: length };
    }

    // A strip that fills the rows left at its wall keeps the height it has elsewhere, which sections leave it too. Made
    // lower than that beside them, it asks for no more.
    if (corneredAt(stand.part)?.column === 0 && stretch(part)?.fills) {
      return hasSections && length < exactly(part, 'rows') ? { rows: length } : {};
    }

    return growth === 0 && !asShown ? {} : { rows: isSection(part) && near(length * pitch, fitting(scene, stand) * pitch) ? 'contents' : length };
  }
}

/** How far the edge of `run` can be moved: until its widest band gets no smaller, and until something is in its way. */
function edgeRange(scene: WallScene, run: WallRun, runs: readonly WallRun[]) {
  if (!canCount(scene, run.bands)) {
    return { from: 0, to: 0 };
  }

  const { pitch, view, entries } = scene;
  const reached = (by: number) => Math.max(...edgeMoved(scene, run, by).map(({ stand, shift, growth }) => stand.far + (shift + growth) * pitch)) - run.depth;
  const inRun = new Set(run.bands.flat().map(({ part }) => part.id));
  const others = tilesOf(entries).filter(({ part }) => !inRun.has(part.id)).map((tile) => standAt(run.wall, tile, view));
  const inWay = (stand: Stand) => others.filter((other) => other.near > stand.near && meet(other.from, other.to, stand.from, stand.to));
  const free = run.bands
    .filter((band) => near(reach({ stands: band }), run.depth))
    .flatMap((band) => band.flatMap((stand) => inWay(stand).map((other) => other.near - cellGap - stand.far)));
  return {
    from: reached(-unlimited) / pitch,
    to: Math.max(0, Math.min(reached(unlimited), most(run, runs, view) - run.depth, ...free)) / pitch
  };
}

/** How far the seam under band `seam` of `run` can be moved: as far as one side can take what the other gives. */
function seamRange(scene: WallScene, run: WallRun, seam: number) {
  if (!canCount(scene, run.bands.slice(seam))) {
    return { from: 0, to: 0 };
  }

  const gains = (stands: readonly Stand[], by: number) => {
    const ends = (changes: readonly Change[]) => Math.max(...changes.map(({ stand, shift, growth }) => stand.to + (shift + growth) * scene.pitch));
    return (ends(stretched(scene, stands, 'rows', run, by)) - end(stands)) / scene.pitch;
  };
  const [above, below] = [run.bands[seam]!, run.bands.slice(seam + 1).flat()];
  return {
    from: Math.max(gains(above, -unlimited), -gains(below, unlimited)),
    to: Math.min(gains(above, unlimited), -gains(below, -unlimited))
  };
}

/** The moves of a seam with which the section over it or the one under it is as high as what lies in it. */
function fitsAt(scene: WallScene, run: WallRun, seam: number): number[] {
  const alone = (band: readonly Stand[] | undefined) => (band?.length === 1 && isSection(band[0]!.part) ? band[0]! : undefined);
  const missing = (stand: Stand) => fitting(scene, stand) - standLength(stand, 'rows', scene.pitch);
  const [above, below] = [alone(run.bands[seam]), alone(run.bands[seam + 1])];
  return [...(above ? [missing(above)] : []), ...(below && seam + 2 === run.bands.length ? [-missing(below)] : [])];
}

/** The rows with which the section at `stand` is as high as what lies in it. */
function fitting({ board, pitch, stretch }: WallScene, { part, rect }: Stand) {
  return huggingRows(docked(board, part.id), cellsIn(rect.width, pitch), pitch, stretch);
}

/** Whether every tile of `bands` counts from a corner of the screen; one at a free place of its own has no grid to grow on. */
const canCount = (scene: WallScene, bands: WallRun['bands']) => bands.flat().every((stand) => cornerOf(stand, scene) !== undefined);

function edgeMoved(scene: WallScene, run: WallRun, by: number): Change[] {
  const axis = upright(run.wall) ? 'columns' : 'rows';
  return run.bands.flatMap((band) => (near(reach({ stands: band }), run.depth) ? stretched(scene, band, axis, run, by) : band.map(still)));
}

/** The band over the seam takes from those under it, or gives to them, so that the run keeps its length. */
function seamMoved(scene: WallScene, run: WallRun, seam: number, by: number): Change[] {
  const below = stretched(scene, run.bands.slice(seam + 1).flat(), 'rows', run, -by);
  return [...stretched(scene, run.bands[seam]!, 'rows', run, by), ...below.map((change) => ({ ...change, shift: change.shift + by }))];
}

/** `stands` made `by` cells longer along `axis`, counted from the wall and from the start of `run`. */
function stretched({ board, pitch, stretch }: WallScene, stands: readonly Stand[], axis: keyof Span, run: WallRun, by: number): Change[] {
  const [away, along] = upright(run.wall) ? (['column', 'row'] as const) : (['row', 'column'] as const);
  const line = axis === 'columns' ? 'column' : 'row';
  // On a high screen these have more rows than a part has by itself: the run ends where the screen does.
  const most = (part: Part) => (axis === 'rows' && (isSection(part) || stretch(part)?.fills) ? Infinity : maxSpan);
  const parts = stands.map((stand) => ({
    ...stand.part,
    cell: { [away]: cellsIn(stand.near - panelPadding - cellGap, pitch), [along]: cellsIn(stand.from - run.from - cellGap, pitch) } as Part['cell'],
    span: { columns: standLength(stand, 'columns', pitch), rows: standLength(stand, 'rows', pitch) }
  }));
  const after = resizeParts(parts, { columns: 0, rows: 0, [axis]: by }, growing(stretch), leastOf(board, pitch, stretch), most);
  return stands.map((stand, i) => ({
    stand,
    shift: after[i]!.cell[line] - parts[i]!.cell[line],
    growth: after[i]!.span[axis] - parts[i]!.span[axis]
  }));
}

/** The cells the tile at a `stand` really has along `axis`, which the span it shows with rounds. */
const standLength = ({ rect }: Stand, axis: keyof Span, pitch: number) => cellsIn(axis === 'columns' ? rect.width : rect.height, pitch);

/** The place of the tile at `stand` as it is stored, counted `away` from the wall of `run` if it is to grow from there. */
function placementIn({ wall }: WallRun, stand: Stand, away: boolean, scene: WallScene): Cornered {
  const placement = cornerOf(stand, scene)!;
  const corner = away ? cornerWith(placement.corner, wall) : placement.corner;
  return corner === placement.corner ? placement : { ...placement, corner, [upright(wall) ? 'column' : 'row']: cells(stand.near - panelPadding, scene.pitch) };
}

/** Whether the sections of `run` show at another height than `board` has them. */
function isSqueezed(board: Board, { pitch, view, stretch }: WallScene, run: WallRun) {
  const stands = run.bands.flat().filter(({ part }) => isSection(part) && !part.fills);
  const stored = board.panels.flatMap(({ parts }) => parts.filter(isSection));
  const asked = shownSpans(stored, board, pitch, { ...view, height: Infinity }, stretch);
  return stands.some((stand) => {
    const own = stored.find(({ id }) => id === stand.part.id);
    return own && !near(standLength(stand, 'rows', pitch) * pitch, (asked.get(own.id) ?? own.span).rows * pitch);
  });
}

/**
 * The place of a tile from the corner it counts from, as it is stored; nothing for one at a free place of its own that no
 * corner's grid has.
 */
export function cornerOf({ part, rect }: Pick<Stand, 'part' | 'rect'>, { pitch, view }: Pick<WallScene, 'pitch' | 'view'>) {
  const { placement } = part;
  const shown = placement && 'corner' in placement ? placement : placementAt(rect, pitch, view);
  return 'corner' in shown ? shown : undefined;
}

function cornerWith(corner: 'TL' | 'TR' | 'BL' | 'BR', wall: Side) {
  const [vertical, horizontal] = corner as unknown as ['T' | 'B', 'L' | 'R'];
  switch (wall) {
    case 'left':
      return `${vertical}L` as const;
    case 'right':
      return `${vertical}R` as const;
    case 'top':
      return `T${horizontal}` as const;
    case 'bottom':
      return `B${horizontal}` as const;
  }
}

/** Groups the tiles that stand on the wall, one behind another, by the rows they share. */
function bandsAt(stands: readonly Stand[], extent: number) {
  const bands: Stand[][] = [];

  for (const first of stands.filter((stand) => near(stand.near, panelPadding))) {
    const band = [first];

    for (const stand of band) {
      band.push(
        ...stands.filter(
          (other) =>
            near(other.near, stand.far + cellGap) && other.from < stand.to - slack && stand.from < other.to - slack && !band.includes(other)
        )
      );
    }

    const joined = bands.filter((other) => other.some((stand) => band.includes(stand)));
    joined.forEach((other) => bands.splice(bands.indexOf(other), 1));
    bands.push([...new Set([...joined.flat(), ...band])]);
  }

  return bands
    .filter((band) => band.every(({ far }) => far < extent - panelPadding - slack))
    .map((band) => ({ stands: band, from: Math.min(...band.map(({ from }) => from)), to: Math.max(...band.map(({ to }) => to)) }))
    .sort((a, b) => a.from - b.from);
}

/** How far `run` may reach, so that some of the drawing stays in sight between it and the opposite wall. */
function most(run: WallRun, runs: readonly WallRun[], view: View) {
  const extent = extentFrom(run.wall, view);
  const facing = runs.filter(({ wall, from, to }) => wall === opposite[run.wall] && meet(from, to, run.from, run.to));
  return extent * (1 - leastDrawing) - Math.max(0, ...facing.map(({ depth }) => depth));
}

function innerEdge(plate: Rect, wall: Side): Rect {
  switch (wall) {
    case 'left':
      return { ...plate, left: plate.left + plate.width - panelPadding, width: thickness };
    case 'right':
      return { ...plate, left: plate.left + panelPadding - thickness, width: thickness };
    case 'top':
      return { ...plate, top: plate.top + plate.height - panelPadding, height: thickness };
    case 'bottom':
      return { ...plate, top: plate.top + panelPadding - thickness, height: thickness };
  }
}

function standAt(wall: Side, { part, rect }: { part: Part; rect: Rect }, view: View): Stand {
  const [start, size, from, length] = upright(wall)
    ? [rect.left, rect.width, rect.top, rect.height]
    : [rect.top, rect.height, rect.left, rect.width];
  const distance = wall === 'left' || wall === 'top' ? start : extentFrom(wall, view) - start - size;
  return { part, rect, near: distance, far: distance + size, from, to: from + length };
}

function tilesOf(entries: readonly VisiblePanelEntry[]) {
  return entries.flatMap(({ panel, frame }) =>
    panel.owner || panel.floating ? [] : panel.parts.map((part) => ({ part, rect: frame.tiles.get(part.id)! }))
  );
}

/** Whether `wall` is a side wall, along which tiles stand in a column. */
export function upright(wall: Side) {
  return wall === 'left' || wall === 'right';
}

export const opposite = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' } as const satisfies Record<Side, Side>;

const still = (stand: Stand): Change => ({ stand, shift: 0, growth: 0 });
const within = (by: number, { from, to }: WallEdge['range']) => Math.max(from, Math.min(by, to));
const reach = ({ stands }: { stands: readonly Stand[] }) => Math.max(...stands.map(({ far }) => far));
const end = (stands: readonly Stand[]) => Math.max(...stands.map(({ to }) => to));
const extentFrom = (wall: Side, view: View) => (upright(wall) ? view.width : view.height);
const cells = (length: number, pitch: number) => Math.round(length / pitch);
const near = (a: number, b: number) => Math.abs(a - b) < slack;
/** Whether two stretches of tiles leave less than a gap between them. */
const meet = (from: number, to: number, otherFrom: number, otherTo: number) =>
  from < otherTo + cellGap - slack && otherFrom < to + cellGap - slack;

const walls = ['left', 'right', 'top', 'bottom'] as const;
/** Pixels by which places that are the same may differ. */
const slack = 0.5;
/** Pixels that take a press: the rim of the plate, which holds nothing, and a little of the drawing beside it. */
const thickness = 10;
/** How far from its middle, in CSS pixels, a seam between groups takes a press: over the rim of what lies beside it, for a finger. */
const seamReach = 8;
/** More cells than any edge is moved by. */
const unlimited = 1000;
/** The share of the screen's width or height that stays free between two walls. */
const leastDrawing = 0.4;
