import { cellGap, panelPadding, rim, type Point, type Rect, type View } from '../board';
import { plateRadius } from '../grid';
import { squircleCornerScale, squircleSteps } from './cutoutPath';

/**
 * Trace the union once. For a wall-mounted surface trace the exposed canvas instead, subtracting it from
 * the viewport. A wall junction is then an ordinary rounded corner of the canvas. Cutouts share this path.
 *
 * An outward corner of a plate goes round the tile in it, so it has the plate's radius. Where the canvas cuts into a
 * plate its corner lies beside a tile's, back to back, and has the same radius as that one.
 */
export function plateContour(regions: Rect[], pitch: number, squircle: boolean, holes: Rect[] = [], view?: View) {
  if (!regions.length) {
    return '';
  }

  const radius = plateRadius(pitch - cellGap);
  const scale = squircle ? squircleCornerScale : 1;
  const outward = radius * scale;
  const inward = Math.max(0, radius - panelPadding) * scale;
  const boxes = view ? [...regions, ...bridges(regions, pitch, view)] : regions;
  const path = view ? ['M0 0H' + view.width + 'V' + view.height + 'H0Z'] : [];

  for (const loop of outlines(boxes, view)) {
    path.push(rounded(loop, (turn) => (turn > 0 === !view ? outward : inward), squircle, view));
  }

  for (const { left, top, width, height } of holes) {
    const x = left + holeInset;
    const y = top + holeInset;
    const right = left + width - holeInset;
    const bottom = top + height - holeInset;
    path.push(
      rounded(
        [
          { x, y },
          { x: right, y },
          { x: right, y: bottom },
          { x, y: bottom }
        ],
        () => Math.max(0, radius - panelPadding - holeInset) * scale,
        squircle
      )
    );
  }

  return path.join(' ');
}

/**
 * How far a hole stays inside its frosted tile, in CSS pixels. Along a shared edge both are smoothed apart, and the bare
 * canvas shone through between them as a bright line; now the tile's edge lies on the plate, and its blur hides the step.
 */
const holeInset = 1;

/**
 * The gaps under a cell between plates that face each other along a wall. Parts anchored to opposite corners leave the
 * remainder of the view between them, in every column they form from the wall inward, so each plate joined to the wall
 * counts, not only those that touch it. Where two plates overlap by no more than their rims, their tiles do not face
 * each other and the gap stays open.
 */
function bridges(boxes: Rect[], pitch: number, view: View) {
  const result: Rect[] = [];

  for (const vertical of [true, false]) {
    const joined = joinedToWall(boxes, vertical, view);

    for (const a of joined) {
      for (const b of joined) {
        const left = vertical ? Math.max(a.left, b.left) : a.left + a.width;
        const top = vertical ? a.top + a.height : Math.max(a.top, b.top);
        const right = vertical ? Math.min(a.left + a.width, b.left + b.width) : b.left;
        const bottom = vertical ? b.top : Math.min(a.top + a.height, b.top + b.height);
        const gap = vertical ? bottom - top : right - left;
        const depth = vertical ? right - left : bottom - top;

        if (gap > 0.01 && gap < pitch && depth > rim + 0.01) {
          result.push({ left, top, width: right - left, height: bottom - top });
        }
      }
    }
  }

  return result;
}

/** The boxes at the left or right wall (`vertical`), or at the top or bottom one, and those joined to them by others. */
function joinedToWall(boxes: Rect[], vertical: boolean, view: View) {
  const joined = boxes.filter((b) =>
    vertical
      ? b.left < 0.01 || b.left + b.width > view.width - 0.01
      : b.top < 0.01 || b.top + b.height > view.height - 0.01
  );
  const apart = new Set(boxes.filter((b) => !joined.includes(b)));

  // The list grows while it is walked, until nothing more meets it.
  for (const a of joined) {
    for (const b of apart) {
      if (
        Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left) > -0.01 &&
        Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top) > -0.01
      ) {
        apart.delete(b);
        joined.push(b);
      }
    }
  }

  return joined;
}

/** Coordinate compression gives a shared vertex at every crossing, including fractional pixel edges. */
function outlines(boxes: Rect[], view?: View) {
  const axis = (values: number[], extent?: number) => {
    const raw =
      extent === undefined
        ? values
        : [0, extent, ...values.filter((v) => v > 1e-4 && v < extent - 1e-4)];
    const sorted = [...raw].sort((a, b) => a - b);
    const merged: number[] = [];

    for (const v of sorted) {
      if (!merged.length || v - merged.at(-1)! > 1e-4) {
        merged.push(v);
      }
    }

    return merged;
  };
  const xs = axis(
    boxes.flatMap((b) => [b.left, b.left + b.width]),
    view?.width
  );
  const ys = axis(
    boxes.flatMap((b) => [b.top, b.top + b.height]),
    view?.height
  );
  const cols = xs.length;
  const rows = ys.length;
  const cells = new Uint8Array(cols * rows);

  for (let y = 0; y < rows - 1; y++) {
    for (let x = 0; x < cols - 1; x++) {
      const px = (xs[x]! + xs[x + 1]!) / 2;
      const py = (ys[y]! + ys[y + 1]!) / 2;
      const solid = boxes.some((b) => b.left < px && px < b.left + b.width && b.top < py && py < b.top + b.height);
      cells[y * cols + x] = Number(view ? !solid : solid);
    }
  }

  const edges = new Map<number, number[]>();

  function add(a: number, b: number) {
    const next = edges.get(a) ?? [];
    next.push(b);
    edges.set(a, next);
  }
  cells.forEach((cell, i) => {
    if (!cell) {
      return;
    }

    if (!cells[i - cols]) {
      add(i, i + 1);
    }

    if (!cells[i + 1]) {
      add(i + 1, i + 1 + cols);
    }

    if (!cells[i + cols]) {
      add(i + 1 + cols, i + cols);
    }

    if (!cells[i - 1]) {
      add(i + cols, i);
    }
  });
  const loops: Point[][] = [];
  while (edges.size) {
    const start = edges.keys().next().value!;
    let at = start;
    let direction = 0;
    const loop: number[] = [];
    do {
      const next = edges.get(at)!;
      // At diagonal contacts turn right, keeping the occupied cell on the same side.
      const right = direction === 1 ? cols : direction === cols ? -1 : direction === -1 ? -cols : 1;
      const index = next.indexOf(at + right);
      const to = next.splice(Math.max(0, index), 1)[0]!;

      if (!next.length) {
        edges.delete(at);
      }

      if (direction !== to - at) {
        loop.push(at);
      }
      direction = to - at;
      at = to;
    } while (at !== start);

    const raw = loop.map((i) => ({ x: xs[i % cols]!, y: ys[Math.floor(i / cols)]! }));
    const points = raw.filter((p, i) => {
      const a = raw.at(i - 1)!;
      const b = raw[(i + 1) % raw.length]!;

      return Math.sign(p.x - a.x) !== Math.sign(b.x - p.x) || Math.sign(p.y - a.y) !== Math.sign(b.y - p.y);
    });

    if (points.length >= 3) {
      loops.push(points);
    }
  }

  return loops;
}

/**
 * The closed path of `loop` with its corners rounded by `radiusOf` their turn: above zero is clockwise. Two corners
 * whose radii do not fit the edge between them split it, and the smaller one keeps its radius if it is under half.
 */
function rounded(loop: Point[], radiusOf: (turn: number) => number, squircle: boolean, view?: View) {
  const commands: string[] = [];
  const corners = loop.map((p, i) => {
    const a = loop.at(i - 1)!;
    const b = loop[(i + 1) % loop.length]!;
    const dx = Math.sign(p.x - a.x);
    const dy = Math.sign(p.y - a.y);
    const ex = Math.sign(b.x - p.x);
    const ey = Math.sign(b.y - p.y);
    const turn = dx * ey - dy * ex;
    const onViewCorner =
      view &&
      (Math.abs(p.x) < 0.01 || Math.abs(p.x - view.width) < 0.01) &&
      (Math.abs(p.y) < 0.01 || Math.abs(p.y - view.height) < 0.01);
    return { p, dx, dy, ex, ey, turn, radius: onViewCorner || turn === 0 ? 0 : radiusOf(turn) };
  });

  for (const [i, { p, dx, dy, ex, ey, turn, radius }] of corners.entries()) {
    const before = corners.at(i - 1)!;
    const after = corners[(i + 1) % corners.length]!;
    const r = Math.min(radius, share(p, before), share(p, after));
    const start = { x: p.x - dx * r, y: p.y - dy * r };
    commands.push(i ? 'L' : 'M', pair(start.x, start.y));

    if (!r) {
      continue;
    }

    if (squircle) {
      for (const [u, v] of squircleSteps) {
        commands.push('L', pair(start.x + r * (dx * u + ex * (1 - v)), start.y + r * (dy * u + ey * (1 - v))));
      }
    } else {
      commands.push('A', pair(r, r), '0 0', turn > 0 ? '1' : '0', pair(p.x + ex * r, p.y + ey * r));
    }
  }

  return commands.join(' ') + 'Z';
}

/** What the edge from `p` to the neighbouring corner leaves to the corner at `p`: at least half of it. */
function share(p: Point, other: { p: Point; radius: number }) {
  const length = Math.hypot(p.x - other.p.x, p.y - other.p.y);
  return Math.max(length / 2, length - other.radius);
}

function pair(x: number, y: number) {
  return Math.round(x * 1000) / 1000 + ' ' + Math.round(y * 1000) / 1000;
}
