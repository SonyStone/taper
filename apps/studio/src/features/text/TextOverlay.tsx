import type { Point } from '@taperpaint/core/camera';
import type { CanvasMark } from '@taperpaint/core/canvasMarks';
import { applyMatrix, placedOutline, type VectorShape } from '@taperpaint/core/vectorShapes';
import { textCourse } from '@taperpaint/core/vectorTextLine';
import { createEventListener } from '@solid-primitives/event-listener';
import { makeTimer } from '@solid-primitives/timer';
import { createEffect, createMemo, createSignal, flush } from 'solid-js';
import { flat, markAccent, type DrawMarks } from '../canvas-marks';
import { textLineMarks } from '../shapes';
import type { Text, TextView } from './createText';
import { caretPlace, selectionBoxes } from './textCursor';
import styles from './Text.module.css';

/**
 * Draws the caret and the selection of the text being written over the canvas that shows its letters, the line it stands
 * on or would be put on, and the box a drag spans for new text, and holds the unseen textarea that takes the keys. Must be there while text can be written.
 */
export function TextOverlay(props: {
  /** The text being written; see `view` of `createText`. */
  view: TextView | undefined;
  /** The shape whose line a tap writes on, which shows. */
  target: VectorShape | undefined;
  frame: { start: Point; end: Point } | undefined;
  editor: Text['editor'];
  /** Document point to CSS pixels of the canvas. */
  toScreen: (point: Point) => Point;
  /** What nothing covers of the canvas, in CSS pixels. */
  area: { left: number; width: number; height: number };
  /** Moves the drawing by CSS pixels, so that the caret shows in `area` as keys move it or a keyboard opens. */
  onReveal: (delta: Point) => void;
  draw: DrawMarks;
}) {
  /** The ends of the caret on the drawing. */
  const caret = createMemo((): [Point, Point] | undefined => {
    if (!props.view) {
      return undefined;
    }

    const { shape, layout, selection } = props.view;
    const { x, y, height } = caretPlace(layout, selection);
    const { place } = textCourse(shape.geometry);
    return [applyMatrix(shape.matrix, place({ x, y })), applyMatrix(shape.matrix, place({ x, y: y + height }))];
  });
  const [lit, setLit] = createSignal(true);
  // A caret that was just moved shows at once, whatever its blinking had come to.
  createEffect(caret, (ends) => {
    setLit(true);
    return ends && makeTimer(() => setLit((shown) => !shown), blinkMs, setInterval);
  });
  const reveal = () => {
    flush();
    const ends = caret();
    if (ends) {
      const { x, y } = beyond(ends.map(props.toScreen), props.area);
      if (x || y) {
        props.onReveal({ x: -x, y: -y });
      }
    }
  };
  /** Runs a handler of the textarea and follows the caret if that moved it. */
  const typed = <Input extends Event>(handle: (event: Input) => void) => (event: Input) => {
    const before = props.view;
    handle(event);
    flush();
    if (props.view !== before) {
      reveal();
    }
  };
  if (window.visualViewport) {
    createEventListener(window.visualViewport, 'resize', reveal);
  }

  const selected = createMemo((): CanvasMark[] => {
    if (!props.view) {
      return [];
    }

    const { shape, layout, selection: { anchor, focus, composing } } = props.view;
    const { sides } = textCourse(shape.geometry);
    const placed = (points: readonly Point[]) => flat(points.map((point) => applyMatrix(shape.matrix, point)));
    return [
      ...selectionBoxes(layout, anchor, focus).flatMap((box) => {
        const { top, bottom } = sides(box);
        // Along a line the box bends, and only its pieces are convex.
        return top.slice(1).map((corner, index): CanvasMark =>
          ({ kind: 'area', points: placed([top[index]!, corner, bottom[index + 1]!, bottom[index]!]), color: '#3b82f647' }));
      }),
      ...(composing ? selectionBoxes(layout, composing.start, composing.end) : []).map((box): CanvasMark =>
        ({ kind: 'line', points: placed(sides(box).bottom), color: '#2563eb', width: 1.5 }))
    ];
  });
  props.draw('text', () => {
    const ends = lit() && caret();
    return [
      ...(props.frame ? [spanned(props.frame)] : []),
      ...(props.target ? placedOutline(props.target).filter(({ curves }) => curves.length).map(({ start, curves }): CanvasMark =>
        ({ kind: 'curve', points: flat([start, ...curves.flat()]), color: markAccent, width: 2 })) : []),
      ...(props.view ? textLineMarks(props.view.shape) : []),
      ...selected(),
      ...(ends ? [{ kind: 'line', points: flat(ends), color: '#1d6fa5', width: 1.5 } as const] : [])
    ];
  });
  /** Where the caret is on the screen. */
  const at = () => {
    const ends = caret();
    return ends && props.toScreen(ends[0]);
  };

  return (
    <textarea
      ref={props.editor.bind}
      class={styles.sink}
      // The candidates of an input method open beside it.
      style={{ left: `${at()?.x ?? 0}px`, top: `${at()?.y ?? 0}px` }}
      data-caret={caret() ? '' : undefined}
      aria-label="Text"
      tabindex={-1}
      maxlength={20_000}
      autocomplete="off"
      autocapitalize="sentences"
      spellcheck={false}
      onKeyDown={typed(props.editor.sink.onKeyDown)}
      onInput={typed((event: InputEvent) => props.editor.sink.onInput(event))}
      onBeforeInput={props.editor.sink.onBeforeInput}
      onCompositionStart={props.editor.sink.onCompositionStart}
      onCompositionEnd={props.editor.sink.onCompositionEnd}
      onBlur={props.editor.sink.onBlur}
    />
  );
}

/** The box of a drag that new text is to keep within. */
function spanned({ start, end }: { start: Point; end: Point }): CanvasMark {
  const corners = [start, { x: end.x, y: start.y }, end, { x: start.x, y: end.y }];
  return { kind: 'line', points: flat(corners), closed: true, color: markAccent, width: 1.5, dash: [5, 4] };
}

/** How far the `ends` of the caret lie beyond the sides of `area`, the lower end first where it does not fit. */
function beyond(ends: Point[], { left, width, height }: { left: number; width: number; height: number }): Point {
  const past = (values: number[], from: number, to: number) => {
    const [least, most] = [Math.min(...values), Math.max(...values)];
    return most > to - margin ? most - to + margin : least < from + margin ? least - from - margin : 0;
  };
  return { x: past(ends.map(({ x }) => x), left, left + width), y: past(ends.map(({ y }) => y), 0, height) };
}

/** CSS pixels the caret keeps from the sides. */
const margin = 8;
/** How long the caret shows, and does not, as it blinks. */
const blinkMs = 530;
