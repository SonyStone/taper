import type { Point } from '@taperpaint/core/camera';
import { applyMatrix, artAreas, filledParts, placedOutline, strokeBand, textLine, type Curves, type VectorShape } from '@taperpaint/core/vectorShapes';
import { isGradient, type Paint } from '@taperpaint/core/vectorPaint';
import { bandData } from '@taperpaint/core/vectorTiles';
import type { CanvasMark } from '@taperpaint/core/canvasMarks';
import { createMemo, createSignal, createUniqueId, For, onCleanup, Show } from 'solid-js';
import { boxPoint, isLine, lineEnds, textHold, type ShapeHandle } from './shapeDrag';
import { boxMarks, flat, handles as handleMarks, heldOutline, markAccent, markEdge, markSnap, outward, type DrawMarks } from '../canvas-marks';
import { capturePointer } from '../../shared/ui/capturePointer';
import { cursors, handleAngle, pointed, resizeCursor, rotateCursor } from '../pointers';
import type { Shapes } from './createShapes';
import { PaintDefinition, paintName } from './PaintDefinition';
import type { SnapGuide } from './snapShapes';
import styles from './Shapes.module.css';

/**
 * The selected shape's handles over the canvas, and the shape being drawn. A box is dragged by its corners and sides,
 * from what is opposite of them, and turned by the round handle above it; Shift keeps its proportions and turns by steps.
 * A line is dragged by its ends, and text along the line it stands on by the round handle there. Pen, mouse and touch all drag, over the whole window until they are released. The
 * canvas shows the handles; what is here can be pressed.
 */
export function ShapeOverlay(props: {
  /** The selected shape, if any, or a box around several. */
  shape: VectorShape | undefined;
  /** The selected shapes, whose outlines show in a box around several. */
  members: readonly VectorShape[];
  /** The corners of the box that picks shapes. */
  box: readonly Point[] | undefined;
  /** Where what is dragged is lined up with others. */
  guides: readonly SnapGuide[];
  /** The shape being drawn. */
  drawing: VectorShape | undefined;
  /** Document point to CSS pixels of the canvas, and back. */
  toScreen: (point: Point) => Point;
  toDocument: (point: Point) => Point;
  /** CSS pixels a document pixel takes. */
  scale: number;
  /** Takes hold of a handle; see `dragHandle` of `createShapes`. */
  onDrag: Shapes['dragHandle'];
  draw: DrawMarks;
}) {
  let svg!: SVGSVGElement;
  /** Removes the window listeners of the drag in progress. */
  let release: (() => void) | undefined;
  const [dragging, setDragging] = createSignal(false);
  const [fillId, lineId] = [createUniqueId(), createUniqueId()];
  onCleanup(() => release?.());

  props.draw('shape', () => [
    ...(!props.drawing && props.shape ? shapeMarks(props.shape, props.scale) : []),
    ...(!props.drawing && props.shape && props.members.length > 1 ? props.members.flatMap(memberMarks) : []),
    ...(props.box ? boxMarks(props.box) : []),
    ...props.guides.map(({ from, to }): CanvasMark => ({ kind: 'line', points: flat([from, to]), closed: false, color: markSnap, width: 1.25 }))
  ]);

  const local = (event: PointerEvent) => {
    const box = svg.getBoundingClientRect();
    return props.toDocument({ x: event.clientX - box.left, y: event.clientY - box.top });
  };
  const begin = (handle: ShapeHandle) => (event: PointerEvent & { currentTarget: SVGElement }) => {
    if (event.button !== 0 || release) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    const drag = props.onDrag(handle, local(event));
    if (!drag) {
      return;
    }

    // The pointer stays that of the handle wherever the drag goes.
    capturePointer(event);
    const { pointerId: id, currentTarget: held } = event;
    const move = (moved: PointerEvent) => {
      if (moved.pointerId === id) {
        drag.move(local(moved), moved.shiftKey);
        if (handle === 'turn' && props.shape) {
          held.style.cursor = turnCursor(props.shape, props.toScreen);
        }
      }
    };
    const end = (ended: PointerEvent) => {
      if (ended.pointerId === id) {
        release?.();
        drag.done(ended.type !== 'pointerup');
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    setDragging(true);
    release = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      setDragging(false);
      release = undefined;
    };
  };

  return (
    <svg ref={svg} class={styles.overlay} aria-label="Shape handles" data-dragging={dragging() ? '' : undefined}>
      <Show when={props.drawing}>
        {(shape) => (
          <g opacity={shape().opacity} style={{ filter: shape().soft ? `blur(${shape().soft! * props.scale}px)` : undefined }}>
            <PaintDefinition id={fillId} paint={shape().fill} toScreen={props.toScreen} />
            <PaintDefinition id={lineId} paint={shape().stroke?.color} toScreen={props.toScreen} />
            <For each={filledParts(shape())}>{({ fill, part }) => <path d={screenPath(part, props.toScreen)} fill={paintName(fill, fillId)} />}</For>
            <For each={artAreas(shape())}>{({ fill, curves }) => <path data-art d={screenCurves(curves, props.toScreen)} fill={paintName(fill, lineId)} />}</For>
            <Show when={!shape().stroke?.art && strokeBand(shape())}>
              {(line) => <path d={bandPath(line().band, props.toScreen)} fill={paintName(shape().stroke?.color, lineId)} />}
            </Show>
            <path
              data-drawing
              d={linePath(shape(), props.toScreen)}
              fill="none"
              stroke={shape().stroke?.art ? 'none' : paintName(shape().stroke?.color, lineId)}
              stroke-width={(shape().stroke?.width ?? 0) * props.scale}
              stroke-linecap={shape().stroke?.cap ?? 'round'}
              stroke-linejoin={shape().stroke?.join ?? 'round'}
            />
          </g>
        )}
      </Show>
      <Show when={!props.drawing && props.shape}>
        {(shape) => (
          <Show when={!isLine(shape())} fallback={<LineHandles shape={shape()} scale={props.scale} toScreen={props.toScreen} begin={begin} />}>
            <BoxHandles shape={shape()} scale={props.scale} toScreen={props.toScreen} begin={begin} />
          </Show>
        )}
      </Show>
    </svg>
  );
}

/** The outline and handles of `shape`, at `scale` CSS pixels per document pixel. */
function shapeMarks(shape: VectorShape, scale: number): CanvasMark[] {
  if (isLine(shape)) {
    return [...heldOutline(lineEnds(shape), false), handleMarks(lineEnds(shape), { shape: 'circle', size: 17 })];
  }

  const at = (point: Point) => boxPoint(shape, point);
  const hold = textHold(shape);
  const top = at({ x: 0, y: -1 });
  const turn = outward(at({ x: 0, y: 0 }), top, turnDistance);
  return [
    ...heldOutline(corners.map(at)),
    { kind: 'stem', at: [top.x, top.y], offset: turn, color: markEdge, width: 3.5 },
    { kind: 'stem', at: [top.x, top.y], offset: turn, color: markAccent, width: 1.5 },
    handleMarks([top], { shape: 'circle', size: 17, offset: turn }),
    handleMarks(boxHandles(shape, scale).map(at), { size: 15 }),
    ...textLineMarks(shape),
    ...(hold ? [handleMarks([hold.point], { shape: 'diamond', size: 17, offset: [hold.away.x * holdDistance, hold.away.y * holdDistance] })] : [])
  ];
}

/** The line that `shape`, a text, stands on, which paints nothing by itself. */
export function textLineMarks({ geometry, matrix }: VectorShape): CanvasMark[] {
  const line = geometry.kind === 'text' ? textLine(geometry) : undefined;
  return line?.curves.length
    ? [{ kind: 'curve', points: flat([line.start, ...line.curves.flat()].map((point) => applyMatrix(matrix, point))), color: markAccent, width: 1.25 }]
    : [];
}

/** The outline of one of several selected shapes. */
function memberMarks(shape: VectorShape): CanvasMark[] {
  return placedOutline(shape).filter(({ curves }) => curves.length).map(({ start, curves }) => ({
    kind: 'curve', points: flat([start, ...curves.flat()]), color: markAccent, width: 1.25
  }));
}

/**
 * The handles of a box. Sides too short for one between those of the corners have none, nor do the upper and lower one
 * of text: it is as high as its lines.
 */
function boxHandles(shape: VectorShape, scale: number) {
  const side = (a: Point, b: Point) => {
    const [from, to] = [boxPoint(shape, a), boxPoint(shape, b)];
    return Math.hypot(to.x - from.x, to.y - from.y) * scale;
  };
  return handles.filter(({ x, y }) =>
    (x !== 0 && y !== 0) ||
    (!(y && shape.geometry.kind === 'text') &&
      (x === 0 ? side({ x: -1, y: -1 }, { x: 1, y: -1 }) : side({ x: -1, y: -1 }, { x: -1, y: 1 })) >= roomySide));
}

type HandleProps = {
  shape: VectorShape;
  /** CSS pixels a document pixel takes. */
  scale: number;
  toScreen: (point: Point) => Point;
  begin: (handle: ShapeHandle) => (event: PointerEvent & { currentTarget: SVGElement }) => void;
};

function LineHandles(props: HandleProps) {
  const ends = () => lineEnds(props.shape).map(props.toScreen);
  return (
    <>
      <For each={[0, 1] as const}>
        {(end) => (
          <circle
            class={styles.handle}
            cx={ends()[end]!.x}
            cy={ends()[end]!.y}
            r={12}
            style={{ cursor: cursors.move }}
            aria-label={end ? 'End of the line' : 'Start of the line'}
            onPointerDown={props.begin({ end })}
          />
        )}
      </For>
    </>
  );
}

function BoxHandles(props: HandleProps) {
  const at = (point: Point) => props.toScreen(boxPoint(props.shape, point));
  const shown = createMemo(() => boxHandles(props.shape, props.scale));
  /** The handle that turns the box, away from its middle over its top side. */
  const turn = () => {
    const [center, top] = [at({ x: 0, y: 0 }), at({ x: 0, y: -1 })];
    const length = Math.hypot(top.x - center.x, top.y - center.y);
    return {
      x: top.x + ((top.x - center.x) / length) * turnDistance,
      y: top.y + ((top.y - center.y) / length) * turnDistance
    };
  };

  const hold = () => {
    const held = textHold(props.shape);
    const [from, to] = held ? [held.point, { x: held.point.x + held.away.x, y: held.point.y + held.away.y }].map(props.toScreen) : [];
    const length = from && to ? Math.hypot(to.x - from.x, to.y - from.y) || 1 : 1;
    return from && to && { x: from.x + ((to.x - from.x) / length) * holdDistance, y: from.y + ((to.y - from.y) / length) * holdDistance };
  };

  return (
    <>
      <Show when={hold()}>
        {(place) => (
          <circle
            class={styles.handle}
            style={{ cursor: cursors.grab }}
            cx={place().x}
            cy={place().y}
            r={12}
            aria-label="Move the text along its line"
            onPointerDown={props.begin('slide')}
          />
        )}
      </Show>
      <circle
        class={styles.handle}
        cx={turn().x}
        cy={turn().y}
        r={12}
        aria-label="Turn the shape"
        onPointerEnter={pointed(() => turnCursor(props.shape, props.toScreen))}
        onPointerDown={props.begin('turn')}
      />
      <For each={handles}>
        {(handle) => (
          <Show when={shown().includes(handle)}>
            <rect
              class={styles.handle}
              x={at(handle).x - 10}
              y={at(handle).y - 10}
              width={20}
              height={20}
              data-handle={`${handle.x},${handle.y}`}
              aria-label="Resize the shape"
              onPointerEnter={pointed(() => resizeCursor(handleAngle(handle, at)))}
              onPointerDown={props.begin(handle)}
            />
          </Show>
        )}
      </For>
    </>
  );
}

/** The pointer over the handle that turns `shape`, as far as that is turned now. */
function turnCursor(shape: VectorShape, toScreen: (point: Point) => Point) {
  return rotateCursor(handleAngle({ x: 0, y: -1 }, (at) => toScreen(boxPoint(shape, at))));
}

/** The contours of a line of varying width as an SVG path in CSS pixels of the canvas. */
function bandPath(band: readonly (readonly Point[])[], toScreen: (point: Point) => Point): string {
  return bandData(band.map((points) => points.map(toScreen)));
}

/** The outline of `shape` as an SVG path in CSS pixels of the canvas. */
function screenPath(shape: Pick<VectorShape, 'geometry' | 'matrix'>, toScreen: (point: Point) => Point): string {
  return screenCurves(placedOutline(shape), toScreen);
}

/** What is stroked of `shape`, as {@link screenPath} has its outline. */
function linePath(shape: VectorShape, toScreen: (point: Point) => Point): string {
  return screenCurves(strokeBand(shape)?.stroked ?? placedOutline(shape), toScreen);
}

function screenCurves(outlines: readonly Curves[], toScreen: (point: Point) => Point): string {
  const pair = (point: Point) => {
    const { x, y } = toScreen(point);
    return `${x} ${y}`;
  };
  return outlines
    .map(({ start, curves, closed }) =>
      `M${pair(start)}${curves.map((points) => `C${points.map(pair).join(' ')}`).join('')}${closed ? 'Z' : ''}`)
    .join('');
}

const corners = [{ x: -1, y: -1 }, { x: 1, y: -1 }, { x: 1, y: 1 }, { x: -1, y: 1 }];

/** Side handles under the corner ones, clockwise from the top. */
const handles = [
  { x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 },
  { x: -1, y: -1 }, { x: 1, y: -1 }, { x: 1, y: 1 }, { x: -1, y: 1 }
] as const;

/** CSS pixels a side needs for a handle in its middle. */
const roomySide = 36;
/** How far over the box the handle that turns it is, in CSS pixels. */
const turnDistance = 32;
/** How far from the line, away from the letters, the handle is that moves text along it. */
const holdDistance = 16;
