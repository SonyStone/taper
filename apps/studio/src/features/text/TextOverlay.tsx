import type { Point } from '@taperpaint/core/camera';
import { applyMatrix } from '@taperpaint/core/vectorShapes';
import { createEventListener } from '@solid-primitives/event-listener';
import { createMemo, flush, For, Show } from 'solid-js';
import type { Text, TextView } from './createText';
import { caretPlace, selectionBoxes } from './textCursor';
import styles from './Text.module.css';

/**
 * The caret and the selection of the text being written, over the canvas that shows its letters, the box a drag spans
 * for new text, and the unseen textarea that takes the keys. Must be there while text can be written.
 */
export function TextOverlay(props: {
  /** The text being written; see `view` of `createText`. */
  view: TextView | undefined;
  frame: { start: Point; end: Point } | undefined;
  editor: Text['editor'];
  /** Document point to CSS pixels of the canvas. */
  toScreen: (point: Point) => Point;
  /** What nothing covers of the canvas, in CSS pixels. */
  area: { left: number; width: number; height: number };
  /** Moves the drawing by CSS pixels, so that the caret shows in `area` as keys move it or a keyboard opens. */
  onReveal: (delta: Point) => void;
}) {
  /** The ends of the caret on the drawing. */
  const caret = createMemo((): [Point, Point] | undefined => {
    if (!props.view) {
      return undefined;
    }

    const { shape, layout, selection } = props.view;
    const { x, y, height } = caretPlace(layout, selection);
    return [applyMatrix(shape.matrix, { x, y }), applyMatrix(shape.matrix, { x, y: y + height })];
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

  const boxes = () => {
    const { shape, layout, selection } = props.view!;
    const { anchor, focus, composing } = selection;
    const place = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }) =>
      [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }]
        .map((corner) => props.toScreen(applyMatrix(shape.matrix, corner)));
    return {
      selected: selectionBoxes(layout, anchor, focus).map(place),
      composing: composing ? selectionBoxes(layout, composing.start, composing.end).map(place) : []
    };
  };
  const at = () => {
    const ends = caret();
    return ends && { top: props.toScreen(ends[0]), bottom: props.toScreen(ends[1]) };
  };

  return (
    <>
      <svg class={styles.overlay} aria-hidden="true">
        <Show when={props.frame}>
          {(frame) => (
            <polygon
              class={styles.frame}
              points={points([
                frame().start, { x: frame().end.x, y: frame().start.y }, frame().end, { x: frame().start.x, y: frame().end.y }
              ].map(props.toScreen))}
            />
          )}
        </Show>
        <Show when={props.view}>
          <For each={boxes().selected}>{(box) => <polygon class={styles.selected} points={points(box)} />}</For>
          <For each={boxes().composing}>
            {(box) => <path class={styles.composing} d={`M${box[3]!.x} ${box[3]!.y}L${box[2]!.x} ${box[2]!.y}`} />}
          </For>
        </Show>
        {/* A caret that was just moved shows at once, whatever its blinking had come to. */}
        <Show when={caret()} keyed>
          {(_ends) => <path data-caret class={styles.caret} d={`M${at()!.top.x} ${at()!.top.y}L${at()!.bottom.x} ${at()!.bottom.y}`} />}
        </Show>
      </svg>
      <textarea
        ref={props.editor.bind}
        class={styles.sink}
        // The candidates of an input method open beside it.
        style={{ left: `${at()?.top.x ?? 0}px`, top: `${at()?.top.y ?? 0}px` }}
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
    </>
  );
}

/** How far the `ends` of the caret lie beyond the sides of `area`, the lower end first where it does not fit. */
function beyond(ends: Point[], { left, width, height }: { left: number; width: number; height: number }): Point {
  const past = (values: number[], from: number, to: number) => {
    const [least, most] = [Math.min(...values), Math.max(...values)];
    return most > to - margin ? most - to + margin : least < from + margin ? least - from - margin : 0;
  };
  return { x: past(ends.map(({ x }) => x), left, left + width), y: past(ends.map(({ y }) => y), 0, height) };
}

function points(corners: Point[]): string {
  return corners.map(({ x, y }) => `${x},${y}`).join(' ');
}

/** CSS pixels the caret keeps from the sides. */
const margin = 8;
