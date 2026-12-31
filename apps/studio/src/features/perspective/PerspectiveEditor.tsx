import type { Point, ViewSize } from '@taperpaint/core/camera';
import type { CanvasMark } from '@taperpaint/core/canvasMarks';
import { createMemo, For } from 'solid-js';
import { FloatingBar, floatingBarPrimary, FloatingBarSeparator } from '../../shared/ui/FloatingBar';
import { followPointer } from '../../shared/ui/followPointer';
import { placeAtBottom } from '../../shared/ui/placeBeside';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import type { DrawMarks } from '../canvas-marks';
import { cursors } from '../pointers';
import type { Perspective } from './perspective';
import { pointColors } from './PerspectiveGuide';
import styles from './Perspective.module.css';

/**
 * Sets up the perspective guide over the canvas: a handle on each of its points, and a bar with their number, whether
 * lines keep to the guide, and a way to put it away. A point outside the view has its handle at the edge nearest to it,
 * from where it is dragged all the same. The canvas shows the handles and between them goes on drawing, to try the guide.
 */
export function PerspectiveEditor(props: {
  perspective: Perspective;
  /** Document point to CSS pixels of the canvas, and back. */
  toScreen: (point: Point) => Point;
  toDocument: (point: Point) => Point;
  /** The part of the canvas free of the board, in CSS pixels, for the handles and the bar. */
  area: ViewSize & { left: number };
  onChange: (perspective: Perspective) => void;
  onCount: (count: number) => void;
  onOff: () => void;
  onDone: () => void;
  draw: DrawMarks;
}) {
  /** Where the handle of a point lies: on it, or at the edge of the area. */
  const handle = (point: Point) => {
    const { x, y } = props.toScreen(point);
    const { left, width, height } = props.area;
    return {
      x: Math.max(left + margin, Math.min(left + width - margin, x)),
      y: Math.max(margin, Math.min(height - margin, y))
    };
  };
  /** The points whose handles are at the edge, one bit each, so that marks change only as one leaves the view or enters. */
  const away = createMemo(() =>
    props.perspective.points.reduce((bits, point, index) => bits | (isAway(props.toScreen(point), handle(point)) ? 1 << index : 0), 0));
  props.draw('perspective-points', () => {
    const { left, width, height } = props.area;
    const within = { left: left + margin, top: margin, width: Math.max(0, width - 2 * margin), height: Math.max(0, height - 2 * margin) };
    return props.perspective.points.flatMap(({ x, y }, index): CanvasMark[] => {
      const point = { kind: 'points', points: [x, y], shape: 'circle', within } as const;
      // At the edge, for a point beyond it, the colors change places.
      const [fill, color] = away() & (1 << index) ? [pointColors[index]!, '#ffffff' as const] : ['#ffffff' as const, pointColors[index]!];
      return [{ ...point, size: 22, fill: '#0000002e' }, { ...point, size: 18, fill, color, width: 3 }];
    });
  });
  const place = (index: number, point: Point) => props.onChange({
    ...props.perspective, points: props.perspective.points.map((other, at) => (at === index ? point : other))
  });

  return (
    <>
      <For each={props.perspective.points} keyed={false}>
        {(point, index) => {
          const at = () => handle(point());
          return (
            <button
              type="button"
              class={styles.handle}
              data-pen-buttons
              data-point={index}
              aria-label={`Vanishing point ${index + 1}`}
              style={{ left: `${at().x}px`, top: `${at().y}px`, '--point': pointColors[index]!, cursor: cursors.grab }}
              onPointerDown={(event) => {
                event.stopPropagation();
                const from = props.toScreen(point());
                const { currentTarget: held } = event;
                if (event.button === 0) {
                  held.style.cursor = cursors.grabbing;
                }

                followPointer(event, (dx, dy) => place(index, props.toDocument({ x: from.x + dx, y: from.y + dy })), () => {
                  held.style.cursor = cursors.grab;
                });
              }}
              onKeyDown={(event) => {
                const step = steps[event.key];
                if (step) {
                  event.preventDefault();
                  event.stopPropagation();
                  const from = props.toScreen(point());
                  place(index, props.toDocument({ x: from.x + step.x, y: from.y + step.y }));
                }
              }}
            />
          );
        }}
      </For>
      <FloatingBar
        label="Perspective guide"
        placement={placeAtBottom(props.area)}
      >
        <For each={[1, 2, 3]}>
          {(count) => (
            <button
              type="button"
              aria-label={count === 1 ? 'One vanishing point' : `${count === 2 ? 'Two' : 'Three'} vanishing points`}
              title={count === 1 ? 'One point' : `${count === 2 ? 'Two' : 'Three'} points`}
              aria-pressed={props.perspective.points.length === count ? 'true' : 'false'}
              onClick={() => props.onCount(count)}
            >
              {count}
            </button>
          )}
        </For>
        <FloatingBarSeparator />
        <button
          type="button"
          aria-label="Lines follow the guide"
          title="Lines follow the guide"
          aria-pressed={props.perspective.snap ? 'true' : 'false'}
          onClick={() => props.onChange({ ...props.perspective, snap: !props.perspective.snap })}
        >
          <SketchIcon name="magnet" size={20} />
        </button>
        <button type="button" aria-label="Turn off the guide" title="Turn off the guide" onClick={() => props.onOff()}>
          <SketchIcon name="hidden" size={20} />
        </button>
        <button
          type="button"
          class={floatingBarPrimary}
          aria-label="Done setting up the guide"
          title="Done"
          onClick={() => props.onDone()}
        >
          <SketchIcon name="check" size={20} />
        </button>
      </FloatingBar>
    </>
  );
}

/** Whether a handle is not where its point is. */
function isAway(point: Point, at: Point) {
  return point.x !== at.x || point.y !== at.y;
}

/** How far a handle stays from the edges of the area, in CSS pixels. */
const margin = 24;
/** What a press of an arrow key moves a point by, in CSS pixels. */
const steps: Readonly<Record<string, Point>> = {
  ArrowLeft: { x: -4, y: 0 }, ArrowRight: { x: 4, y: 0 }, ArrowUp: { x: 0, y: -4 }, ArrowDown: { x: 0, y: 4 }
};
