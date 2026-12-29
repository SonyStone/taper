import type { Point } from '@taperpaint/core/camera';
import type { CanvasMark, PointShape } from '@taperpaint/core/canvasMarks';
import { flat, markAccent, markEdge } from '../canvas-marks';
import type { PenView } from './createPen';
import { curveCount, curveOf, kindOf, type PathLine } from './pathEdit';
import { ghostHandles, shownHandles, tailNode, type Hit, type Handhold } from './pathHit';

/**
 * What the pen shows over the drawing: the line, its points, round where the line goes through unbent, the handles of
 * the picked ones, what a press would take hold of and where the next curve would go. While something is dragged only
 * that shows, so that the line can be seen. `scale` is the CSS pixels a document pixel takes.
 */
export function penMarks(view: PenView, scale: number): CanvasMark[] {
  const { lines, picks, tail, hover, next, note, box, busy } = view;
  const isPicked = (line: number, node: number, part: Handhold['part']) =>
    picks.some((pick) => pick.line === line && pick.node === node && pick.part === part);
  const points = lines.flatMap((own, line) => own.nodes.map((point, node) => ({
    point, round: kindOf(own, node) === 'smooth', picked: isPicked(line, node, 'point')
  })));
  const handles = shownHandles(view).map((handle) => ({ ...handle, node: lines[handle.line]!.nodes[handle.node]!, picked: isPicked(handle.line, handle.node, handle.side) }));
  const stems = handles.flatMap(({ node, point }) => flat([node, point]));
  const shown = busy && !box ? points.filter(({ picked }) => picked) : points;
  const dots = (picked: boolean, round: boolean) =>
    flat(shown.filter((one) => one.picked === picked && one.round === round).map(({ point }) => point));

  return [
    ...lines.flatMap((line) => lineMarks(line)),
    ...(next && tail ? nextCurve(lines, tail, next) : []),
    ...(stems.length ? [
      { kind: 'segments', points: stems, color: markEdge, width: 3 },
      { kind: 'segments', points: stems, color: markAccent, width: 1 }
    ] satisfies CanvasMark[] : []),
    dot(flat(handles.filter(({ picked }) => !picked).map(({ point }) => point)), 'circle', 8, markAccent, '#ffffff'),
    dot(flat(handles.filter(({ picked }) => picked).map(({ point }) => point)), 'circle', 13, '#ffffff', markAccent, 2.5),
    dot(busy ? [] : flat(ghostHandles(view, scale).map(({ point }) => point)), 'circle', 11, '#ffffffd9', `${markAccent}a6`, 2),
    dot(dots(false, false), 'square', 8, '#ffffff', markAccent),
    dot(dots(false, true), 'circle', 9, '#ffffff', markAccent),
    dot(dots(true, false), 'square', 11, markAccent, '#ffffff'),
    dot(dots(true, true), 'circle', 12, markAccent, '#ffffff'),
    ...(box ? [
      { kind: 'line', points: flat(box), closed: true, color: markEdge, width: 3 },
      { kind: 'line', points: flat(box), closed: true, dash: [5, 4], color: markAccent, width: 1.25 }
    ] satisfies CanvasMark[] : []),
    ...(hover ? hoverMarks(view, hover, scale) : []),
    ...(note ? [label(note.at, note.text)] : [])
  ].filter((mark) => mark.kind !== 'points' || mark.points.length > 0);
}

function lineMarks(line: PathLine): CanvasMark[] {
  const curves = curveCount(line);
  if (!curves) {
    return [];
  }

  const points = [
    ...flat([line.nodes[0]!]),
    ...Array.from({ length: curves }, (_, index) => flat(curveOf(line, index).slice(1))).flat()
  ];
  const mark = { kind: 'curve', points, closed: line.closed } as const;
  return [{ ...mark, color: markEdge, width: 3 }, { ...mark, color: markAccent, width: 1.25 }];
}

/** The curve that a press at `next` would add. */
function nextCurve(lines: readonly PathLine[], tail: NonNullable<PenView['tail']>, next: Point): CanvasMark[] {
  const at = lines[tail.line]!.nodes[tailNode(lines, tail).node]!;
  const out = (tail.end === 'first' ? at.in : at.out) ?? at;
  return [{ kind: 'curve', points: flat([at, out, next, next]), color: `${markAccent}99`, width: 1.25 }];
}

/** A ring around what a press would take hold of, and its name. */
function hoverMarks({ lines, tail, picks }: PenView, hover: Hit, scale: number): CanvasMark[] {
  const at = hover.kind === 'curve'
    ? hover.point
    : hover.kind === 'handle'
      ? lines[hover.line]!.nodes[hover.node]![hover.side]!
      : hover.kind === 'ghost'
        ? ghostHandles({ lines, picks }, scale).find(({ line, node, side }) => line === hover.line && node === hover.node && side === hover.side)!.point
        : lines[hover.line]!.nodes[hover.node]!;
  return [
    dot(flat([at]), 'circle', hover.kind === 'curve' ? 12 : 24, undefined, markSnap, 2),
    label(at, nameOf())
  ];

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

const kinds = { sharp: 'Corner', corner: 'Corner with handles', smooth: 'Smooth point' };

/** What a press or a drag snaps to, unlike anything that is there. */
const markSnap = '#d6344a';
