import { cellGap, cornerAt, maxSpan, padded, panelPadding, type Board, type Panel, type Part, type Rect, type Side, type Span, type StretchResolver, type View } from './board';
import { placementAt } from './layout';
import { growing, resizeParts } from './panelSize';
import { isSection, leastOf } from './sectionFit';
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

/** What a tile changes by, in cells: `shift` away from the wall or, in a seam, down it, and `growth` along the same axis. */
type Change = { stand: Stand; axis: keyof Span; shift: number; growth: number };

/** What a run is resized by: its edge towards the drawing, or the seam under the band of that number. */
export type WallEdge = {
  id: string;
  run: WallRun;
  seam?: number;
  /** Where it takes a press. */
  rect: Rect;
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
  const moves = (edge: Omit<WallEdge, 'rect' | 'id'>) => [1, -1].some((by) => edgeChanges(scene, edge, by, runs).length > 0);

  return runs.flatMap((run): WallEdge[] => {
    const plate = runRect(run, scene.view);
    const edges = [undefined, ...(upright(run.wall) ? run.bands.slice(0, -1).map((_, index) => index) : [])];

    return edges
      .filter((seam) => moves({ run, seam }))
      .map((seam) => {
        const first = seam === undefined ? run.bands.flat().find(({ far }) => near(far, run.depth))! : run.bands[seam]![0]!;
        const rect =
          seam === undefined ? innerEdge(plate, run.wall) : { ...plate, top: end(run.bands[seam]!) + cellGap / 2 - thickness / 2, height: thickness };
        return { id: `${run.wall}:${seam === undefined ? 'edge' : 'seam'}:${first.part.id}`, run, seam, rect };
      });
  });
}

/**
 * `board` with `edge` moved `by` cells, away from the wall or, a seam, down; as near to it as the tiles allow. The parts
 * that can stretch do, as in `resizeParts`. Buttons keep their size, so a run gets no narrower than its widest row of
 * them, and no tile outside the run moves. `board` must have every placement stored. A seam moved where the screen has no
 * room for the sections as they are stored keeps the whole run as it shows.
 */
export function movedEdge(board: Board, scene: WallScene, edge: WallEdge, by: number): Board {
  for (let step = by; step !== 0; step -= Math.sign(by)) {
    const changes = edgeChanges(scene, edge, step);

    if (changes.length > 0) {
      const asShown = edge.seam !== undefined && isSqueezed(board, edge.run);
      const all = asShown ? edge.run.bands.flat().map((stand) => still(stand, 'rows')) : [];
      const changed = new Map([...all, ...changes].map((change) => [change.stand.part.id, change]));
      return { ...board, panels: board.panels.map((panel) => changedPanel(panel, changed, edge.run, scene, asShown)) };
    }
  }

  return board;
}

/** Moves `edge` by exactly `by` cells; nothing where that does not work out. */
function edgeChanges(scene: WallScene, { run, seam }: Omit<WallEdge, 'rect' | 'id'>, by: number, runs?: readonly WallRun[]): Change[] {
  const changes = seam === undefined ? edgeMoved(scene, run, by, runs ?? wallRuns(scene.entries, scene.view)) : seamMoved(scene, run, seam, by);
  const sound = changes.every(
    ({ stand, axis, growth }) => stand.part.span[axis] + growth <= maxSpan && cornerOf(stand, scene) !== undefined
  );
  return sound ? changes.filter(({ shift, growth }) => shift !== 0 || growth !== 0) : [];
}

function edgeMoved(scene: WallScene, run: WallRun, by: number, runs: readonly WallRun[]): Change[] {
  const { pitch, view, entries } = scene;
  const axis = upright(run.wall) ? 'columns' : 'rows';
  const inRun = new Set(run.bands.flat().map(({ part }) => part.id));
  const changes = run.bands.flatMap((band) =>
    near(Math.max(...band.map(({ far }) => far)), run.depth) ? stretched(scene, band, axis, run, by) : band.map((stand) => still(stand, axis))
  );
  const after = changes.map(({ stand, shift, growth }) => ({
    ...stand,
    near: stand.near + shift * pitch,
    far: stand.far + (shift + growth) * pitch
  }));
  const depth = Math.max(...after.map(({ far }) => far));

  if (!near(depth, run.depth + by * pitch) || (by > 0 && depth > most(run, runs, view))) {
    return [];
  }

  const others = tilesOf(entries).filter(({ part }) => !inRun.has(part.id)).map((tile) => standAt(run.wall, tile, view));
  const free = (stand: Stand) =>
    !others.some((other) => meet(other.near, other.far, stand.near, stand.far) && meet(other.from, other.to, stand.from, stand.to));
  return by < 0 || after.every(free) ? changes : [];
}

/** The band over the seam takes from those under it, or gives to them, so that the run keeps its length. */
function seamMoved(scene: WallScene, run: WallRun, seam: number, by: number): Change[] {
  const axis = 'rows';
  const above = stretched(scene, run.bands[seam]!, axis, run, by);
  const below = stretched(scene, run.bands.slice(seam + 1).flat(), axis, run, -by);
  const gained = (changes: Change[]) => {
    const ends = (change: (one: Change) => number) =>
      Math.max(...changes.map((one) => cells(one.stand.from - run.from, scene.pitch) + one.stand.part.span[axis] + change(one)));
    return ends(({ shift, growth }) => shift + growth) - ends(() => 0);
  };

  return gained(above) === by && gained(below) === -by
    ? [...above, ...below.map((change) => ({ ...change, shift: change.shift + by }))]
    : [];
}

/** `stands` made `by` cells longer along `axis`, counted from the wall and from the start of `run`. */
function stretched({ board, pitch, stretch }: WallScene, stands: readonly Stand[], axis: keyof Span, run: WallRun, by: number): Change[] {
  const [away, along] = upright(run.wall) ? (['column', 'row'] as const) : (['row', 'column'] as const);
  const line = axis === 'columns' ? 'column' : 'row';
  const parts = stands.map(({ part, near, from }) => ({
    ...part,
    cell: { [away]: cells(near - panelPadding, pitch), [along]: cells(from - run.from, pitch) } as Part['cell']
  }));
  const after = resizeParts(parts, { columns: 0, rows: 0, [axis]: by }, growing(stretch), leastOf(board, stretch));
  return stands.map((stand, i) => ({
    stand,
    axis,
    shift: after[i]!.cell[line] - parts[i]!.cell[line],
    growth: after[i]!.span[axis] - parts[i]!.span[axis]
  }));
}

function changedPanel(panel: Panel, changed: ReadonlyMap<string, Change>, { wall, bands }: WallRun, scene: WallScene, asShown: boolean): Panel {
  if (!panel.parts.some(({ id }) => changed.has(id))) {
    return panel;
  }

  const hasSections = bands.flat().some(({ part }) => isSection(part));
  return {
    ...panel,
    parts: panel.parts.map((part) => {
      const change = changed.get(part.id);

      if (!change) {
        return part;
      }

      const { stand, axis, shift, growth } = change;
      const placement = cornerOf(stand, scene, asShown)!;
      const away = upright(wall) === (axis === 'columns');
      const line = axis === 'columns' ? 'column' : 'row';
      // Away from the wall the tile counts from it; along it, from the end it already does.
      const corner = away ? cornerWith(placement.corner, wall) : placement.corner;
      const cell = away
        ? cells(stand.near - panelPadding, scene.pitch) + shift
        : placement.corner.startsWith('B')
          ? placement.row - shift - growth
          : placement.row + shift;
      const fills = axis === 'rows' && placement.column === 0 && scene.stretch(part)?.fills;
      const length = stand.part.span[axis] + growth;
      // A strip that fills the rows left at its wall keeps the height it has elsewhere, which sections leave it too. Made
      // lower than that beside them, it asks for no more.
      const span = !fills ? length : hasSections ? Math.min(part.span.rows, length) : part.span.rows;
      return {
        ...part,
        placement: { ...placement, corner, [line]: cell },
        span: { ...part.span, [axis]: span }
      };
    })
  };
}

/** Whether the sections of `run` show at another height than `board` has them. */
function isSqueezed(board: Board, run: WallRun) {
  const stored = new Map(board.panels.flatMap(({ parts }) => parts.map((part) => [part.id, part])));
  return run.bands.flat().some(({ part }) => isSection(part) && !part.fills && part.span.rows !== stored.get(part.id)?.span.rows);
}

/**
 * The place of a tile from the corner it counts from, as it is stored or, `asShown`, where it is now; nothing for one at a
 * free place of its own that no corner's grid has.
 */
export function cornerOf({ part, rect }: Pick<Stand, 'part' | 'rect'>, { pitch, view }: Pick<WallScene, 'pitch' | 'view'>, asShown = false) {
  const { placement } = part;
  const stored = placement && 'corner' in placement ? placement : undefined;

  if (stored && !asShown) {
    return stored;
  }

  const shown = stored
    ? cornerAt(rect, pitch, view, stored.corner.endsWith('R'), stored.corner.startsWith('B'))
    : placementAt(rect, pitch, view);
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

const still = (stand: Stand, axis: keyof Span): Change => ({ stand, axis, shift: 0, growth: 0 });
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
/** The share of the screen's width or height that stays free between two walls. */
const leastDrawing = 0.4;
