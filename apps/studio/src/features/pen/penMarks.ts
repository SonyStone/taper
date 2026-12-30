import type { Point } from '@taperpaint/core/camera';
import type { CanvasMark, PointShape } from '@taperpaint/core/canvasMarks';
import { lineCurves } from '@taperpaint/core/vectorCorners';
import { boxMarks, flat, markAccent, markEdge, markSnap } from '../canvas-marks';
import type { PenView } from './createPen';
import { combOf } from './curvature';
import { curveCount, curveOf, kindOf, type PathLine } from './pathEdit';
import { cornerGrips, fullnessGrips, ghostHandles, shownHandles, tailNode, type Hit, type Handhold } from './pathHit';

/**
 * What the pen shows over the drawing: the line, its points, round where the line goes through unbent, the handles of
 * the picked ones and between those of a curve the grip of how full it is, what a press would take hold of and where the next curve would go. While something is dragged only
 * that shows, so that the line can be seen. With `comb` it is how much a line bends, too. While points are cleaned the line as it was shows faintly. `scale` is the CSS pixels a document pixel takes.
 */
export function penMarks(view: PenView, scale: number): CanvasMark[] {
  const { lines, picks, tail, hover, next, note, box, busy, fills, before, brush, comb } = view;
  const held = new Set(picks.map(({ line, node, part }) => `${line} ${node} ${part}`));
  const isPicked = (line: number, node: number, part: Handhold['part']) => held.has(`${line} ${node} ${part}`);
  const points = lines.flatMap((own, line) => own.nodes.map((point, node) => ({
    point, round: kindOf(own, node) === 'smooth', picked: isPicked(line, node, 'point')
  })));
  const handles = shownHandles(view).map((handle) => ({ ...handle, node: lines[handle.line]!.nodes[handle.node]!, picked: isPicked(handle.line, handle.node, handle.side) }));
  const stems = handles.flatMap(({ node, point }) => flat([node, point]));
  const shown = busy && !box ? points.filter(({ picked }) => picked) : points;
  const grips = box ? [] : flat(cornerGrips(view, scale).map(({ point }) => point));
  const fullness = fullnessGrips(view, scale).filter(({ line, curve }) => (busy ? line === fills?.line && curve === fills.curve : true));
  const between = fullness.flatMap(({ line, curve }) => flat(curveOf(lines[line]!, curve).slice(1, 3)));
  const dots = (picked: boolean, round: boolean) =>
    flat(shown.filter((one) => one.picked === picked && one.round === round).map(({ point }) => point));

  return [
    ...(comb ? combMarks(lines.filter((_, line) => picks.some((pick) => pick.line === line)), scale) : []),
    ...lines.flatMap((line) => lineMarks(line)),
    ...(before ?? []).filter((line) => curveCount(line) && !lines.includes(line)).map((line) => {
      const { start, curves } = lineCurves(line);
      return { kind: 'curve', points: flat([start, ...curves.flat()]), closed: line.closed, color: `${markSnap}c0`, width: 1 } as const;
    }),
    ...(next && tail ? nextCurve(lines, tail, next) : []),
    ...(stems.length ? [
      { kind: 'segments', points: stems, color: markEdge, width: 3 },
      { kind: 'segments', points: stems, color: markAccent, width: 1 }
    ] satisfies CanvasMark[] : []),
    ...(between.length ? [{ kind: 'segments', points: between, dash: [3, 3], color: markAccent, width: 1 } satisfies CanvasMark] : []),
    dot(flat(fullness.map(({ point }) => point)), 'diamond', 12, '#ffffff', markAccent),
    dot(flat(handles.filter(({ picked }) => !picked).map(({ point }) => point)), 'circle', 8, markAccent, '#ffffff'),
    dot(flat(handles.filter(({ picked }) => picked).map(({ point }) => point)), 'circle', 13, '#ffffff', markAccent, 2.5),
    dot(busy ? [] : flat(ghostHandles(view, scale).map(({ point }) => point)), 'circle', 11, '#ffffffd9', `${markAccent}a6`, 2),
    dot(grips, 'circle', 15, '#ffffff', markAccent),
    dot(grips, 'circle', 5, markAccent, markAccent),
    dot(dots(false, false), 'square', 8, '#ffffff', markAccent),
    dot(dots(false, true), 'circle', 9, '#ffffff', markAccent),
    dot(dots(true, false), 'square', 11, markAccent, '#ffffff'),
    dot(dots(true, true), 'circle', 12, markAccent, '#ffffff'),
    ...(brush ? [
      dot(flat([brush.at]), 'circle', brush.reach * 2, `${markAccent}26`, markEdge, 3), dot(flat([brush.at]), 'circle', brush.reach * 2, undefined, markAccent, 1.25)
    ] : []),
    ...(box ? boxMarks(box) : []),
    ...(hover ? hoverMarks(view, hover, scale) : []),
    ...(note ? [label(note.at, note.text)] : [])
  ].filter((mark) => mark.kind !== 'points' || mark.points.length > 0);
}

/** How much `lines` bend, a jump of that in another color. */
function combMarks(lines: readonly PathLine[], scale: number): CanvasMark[] {
  const combs = lines.map((line) => combOf(line, scale));
  const marks = [
    { kind: 'segments', points: flat(combs.flatMap(({ teeth }) => teeth)), color: `${combColor}80`, width: 1 },
    { kind: 'segments', points: flat(combs.flatMap(({ crest }) => crest)), color: combColor, width: 1.5 },
    { kind: 'segments', points: flat(combs.flatMap(({ jumps }) => jumps)), color: markSnap, width: 3 }
  ] as const satisfies readonly CanvasMark[];
  return marks.filter(({ points }) => points.length);
}

function lineMarks(line: PathLine): CanvasMark[] {
  const count = curveCount(line);
  if (!count) {
    return [];
  }

  const { start, curves } = lineCurves(line);
  const mark = { kind: 'curve', points: flat([start, ...curves.flat()]), closed: line.closed } as const;
  // Where a corner is rounded, the line to its point shows faintly.
  const bare = line.nodes.some(({ corner }) => corner) && [
    ...flat([line.nodes[0]!]), ...Array.from({ length: count }, (_, index) => flat(curveOf(line, index).slice(1))).flat()
  ];
  return [
    ...(bare ? [{ ...mark, points: bare, color: `${markAccent}70`, width: 1 } as const] : []),
    { ...mark, color: markEdge, width: 3 }, { ...mark, color: markAccent, width: 1.25 }
  ];
}

/** The curve that a press at `next` would add. */
function nextCurve(lines: readonly PathLine[], tail: NonNullable<PenView['tail']>, next: Point): CanvasMark[] {
  const at = lines[tail.line]!.nodes[tailNode(lines, tail).node]!;
  const out = (tail.end === 'first' ? at.in : at.out) ?? at;
  return [{ kind: 'curve', points: flat([at, out, next, next]), color: `${markAccent}99`, width: 1.25 }];
}

/** A ring around what a press would take hold of, and its name. */
function hoverMarks({ lines, tail, picks }: PenView, hover: Hit, scale: number): CanvasMark[] {
  const full = hover.kind === 'fullness' ? fullnessGrips({ lines, picks }, scale).find(({ line, curve }) => line === hover.line && curve === hover.curve)! : undefined;
  const at = placeOf();
  return [
    dot(flat([at]), 'circle', hover.kind === 'curve' ? 12 : 24, undefined, markSnap, 2),
    label(at, nameOf())
  ];

  function placeOf(): Point {
    switch (hover.kind) {
      case 'curve':
        return hover.point;
      case 'fullness':
        return full!.point;
      case 'handle':
        return lines[hover.line]!.nodes[hover.node]![hover.side]!;
      case 'ghost':
        return ghostHandles({ lines, picks }, scale).find(({ line, node, side }) => line === hover.line && node === hover.node && side === hover.side)!.point;
      case 'corner':
        return cornerGrips({ lines, picks }, scale).find(({ line, node }) => line === hover.line && node === hover.node)!.point;
      case 'node':
      case 'close':
        return lines[hover.line]!.nodes[hover.node]!;
    }
  }

  function nameOf(): string {
    switch (hover.kind) {
      case 'close':
        return 'Close the line';
      case 'node': {
        const own = tail && tailNode(lines, tail);
        return own?.line === hover.line && own.node === hover.node ? 'End the line' : kinds[kindOf(lines[hover.line]!, hover.node)];
      }
      case 'handle':
        return 'Handle';
      case 'ghost':
        return 'Pull a handle out';
      case 'corner':
        return 'Round the corner';
      case 'fullness':
        return full!.even ? 'Fullness' : 'Fullness, or tap to even it out';
      case 'curve':
        return 'Bend, or tap for a point';
    }
  }
}

function dot(points: number[], shape: PointShape, size: number, fill: `#${string}` | undefined, color: `#${string}`, width = 1.5) {
  return { kind: 'points', points, shape, size, ...(fill && { fill }), color, width } as const;
}

function label({ x, y }: Point, text: string): CanvasMark {
  return { kind: 'label', at: [x, y], text, offset: [18, -18], color: '#ffffff', box: markSnap, bold: true };
}

const combColor = '#17a673';

const kinds = { sharp: 'Corner', corner: 'Corner with handles', smooth: 'Smooth point' };
