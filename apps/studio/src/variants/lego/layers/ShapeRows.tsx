import { createEventListener } from '@solid-primitives/event-listener';
import { createResizeObserver } from '@solid-primitives/resize-observer';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js';
import { shapeName, ShapeSwatch } from '../../../features/shapes';
import { createPressFollower } from './createPressFollower';
import type { LayerShapes } from './layersModel';
import { revealIn } from './revealIn';
import styles from './ShapeRows.module.css';

/**
 * The shapes of a layer as low rows, topmost first, each with a small picture. A tap selects a shape on the canvas, with
 * Shift, Ctrl or Cmd besides the others. A drag moves it over or under others of the layer, along with the rest of the
 * selected ones if it is one of them; touch holds it for a moment first, since a swipe scrolls.
 *
 * A drawing may have thousands of shapes, so only the rows in view exist. They lie in `scroller`, among other things.
 */
export function ShapeRows(props: {
  layer: { id: string; name: string };
  shapes: LayerShapes;
  scroller: HTMLElement | undefined;
  /** What else lies in the scroller: a new value says that it may have moved these rows. */
  around: unknown;
  indent: number;
  /** Rows can be pressed. */
  interactive: boolean;
  /** The order can be changed now. */
  ready: boolean;
}) {
  const [block, setBlock] = createSignal<HTMLElement>();
  const [inView, setInView] = createSignal({ from: 0, to: 0 });
  /** The shapes a drag moves, and beside which row it would put them. */
  const [drag, setDrag] = createSignal<{ ids: ReadonlySet<string>; drop?: { index: number; side: 'above' | 'below' } }>();
  /** The row a finger holds, which now drags instead of scrolling. */
  const [armed, setArmed] = createSignal<string>();
  const followPress = createPressFollower();
  let hold: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;
  /** The click that ends a drag selects nothing. */
  let dragged = false;

  const all = () => props.shapes.of(props.layer.id) ?? [];
  const rows = createMemo(() => {
    const { from, to } = inView();
    return all().slice(from, to).map((shape, index) => ({ shape, index: from + index }));
  });
  const chosen = () => props.shapes.selected();
  const firstChosen = createMemo(() => all().findIndex(({ id }) => chosen().has(id)));

  const measure = () => {
    const [list, element] = [props.scroller, block()];
    if (list && element) {
      const above = list.getBoundingClientRect().top - element.getBoundingClientRect().top;
      const next = {
        from: Math.max(0, Math.floor(above / rowHeight) - spareRows),
        to: Math.max(0, Math.ceil((above + list.clientHeight) / rowHeight) + spareRows)
      };
      setInView((now) => (now.from === next.from && now.to === next.to ? now : next));
    }
  };
  createEffect(() => [block(), props.around, all().length], () => untrack(measure));
  createEventListener(() => props.scroller, 'scroll', measure, { passive: true });
  createResizeObserver(() => props.scroller, measure);
  // A held finger drags: the list must not start to scroll under it.
  createEventListener(block, 'touchmove', (event) => {
    if (armed() !== undefined && event.cancelable) {
      event.preventDefault();
    }
  }, { passive: false });

  // What is chosen on the canvas, or moves over others, comes into view.
  createEffect(() => [firstChosen(), block(), props.scroller] as const, ([index, element, list]) => {
    if (index >= 0 && element && list) {
      const top = element.getBoundingClientRect().top + index * rowHeight;
      revealIn(list, { top, bottom: top + rowHeight });
    }
  });

  const release = () => {
    clearTimeout(hold);
    cancelAnimationFrame(frame);
    setArmed(undefined);
    setDrag(undefined);
  };
  onCleanup(() => {
    clearTimeout(hold);
    cancelAnimationFrame(frame);
  });

  const onPress = (event: PointerEvent, { id }: VectorShape) => {
    dragged = false;
    if (!props.interactive || event.button !== 0) {
      return;
    }

    const { pointerId, clientX, clientY } = event;
    const touch = event.pointerType === 'touch';
    let y = clientY;
    if (touch) {
      hold = setTimeout(() => setArmed(id), touchHold);
    }

    const stop = followPress({
      move(event) {
        if (event.pointerId !== pointerId) {
          return;
        }

        y = event.clientY;
        if (dragged) {
          aim(y);
        } else if (Math.hypot(event.clientX - clientX, y - clientY) >= dragDistance) {
          if ((touch && armed() !== id) || !props.ready) {
            stop();
            release();
            return;
          }

          dragged = true;
          setDrag({ ids: chosen().has(id) ? chosen() : new Set([id]) });
          aim(y);
          frame = requestAnimationFrame(scrollAlong);
        }
      },
      end(event) {
        if (event.pointerId !== pointerId) {
          return;
        }

        stop();
        const { ids, drop } = drag() ?? {};
        const target = drop && all()[drop.index];
        release();
        if (target && event.type !== 'pointercancel') {
          props.shapes.move(props.layer.id, ids!, target.id, drop.side);
        }
      }
    });

    /** Near the upper or lower end of the list it scrolls on, so that a shape can go anywhere. */
    function scrollAlong() {
      const list = props.scroller!;
      const { top, bottom } = list.getBoundingClientRect();
      const beyond = y < top + scrollEdge ? y - top - scrollEdge : y > bottom - scrollEdge ? y - bottom + scrollEdge : 0;
      if (beyond) {
        list.scrollTop += Math.max(-scrollEdge, Math.min(scrollEdge, beyond)) / 2;
        aim(y);
      }

      frame = requestAnimationFrame(scrollAlong);
    }
  };

  /** Finds the row at `y` of the page, and which side of it the drag is on. */
  function aim(y: number) {
    const at = (y - block()!.getBoundingClientRect().top) / rowHeight;
    const index = Math.max(0, Math.min(all().length - 1, Math.floor(at)));
    const drop = { index, side: at - index < 0.5 ? 'above' as const : 'below' as const };
    setDrag((held) => held && (held.drop?.index === index && held.drop.side === drop.side ? held : { ids: held.ids, drop }));
  }

  return (
    <div
      ref={setBlock}
      class={styles.block}
      role="group"
      aria-label={`Shapes of ${props.layer.name}`}
      style={{ height: `${all().length * rowHeight}px` }}
    >
      <For each={rows()} keyed={({ shape }) => shape.id}>
        {(row) => (
          <button
            type="button"
            class={styles.row}
            data-shape-row={row().shape.id}
            data-dragging={drag()?.ids.has(row().shape.id) ? '' : undefined}
            data-armed={armed() === row().shape.id ? '' : undefined}
            aria-pressed={chosen().has(row().shape.id) ? 'true' : 'false'}
            style={{ top: `${row().index * rowHeight}px`, height: `${rowHeight}px`, 'padding-left': `${props.indent}px` }}
            onPointerDown={(event) => onPress(event, row().shape)}
            onContextMenu={(event) => event.preventDefault()}
            onClick={(event) => {
              if (props.interactive && !dragged) {
                props.shapes.select(props.layer.id, row().shape.id, event.shiftKey || event.ctrlKey || event.metaKey);
              }

              dragged = false;
            }}
          >
            <span class={styles.picture}><ShapeSwatch shape={row().shape} size={18} /></span>
            <span class={styles.name}>{shapeName(row().shape)}</span>
          </button>
        )}
      </For>
      <Show when={drag()?.drop}>
        {(drop) => <div class={styles.drop} style={{ top: `${(drop().index + (drop().side === 'below' ? 1 : 0)) * rowHeight}px` }} />}
      </Show>
    </div>
  );
}

/** The height of a row, in CSS pixels. */
const rowHeight = 28;
/** Rows made beyond each end of the view, which a quick scroll shows before the next are there. */
const spareRows = 8;
/** How long a finger holds a row before it drags, in milliseconds, and how far a press goes before it is a drag, in CSS pixels; as for layers. */
const touchHold = 220;
const dragDistance = 10;
/** How near the end of the list a drag scrolls it, in CSS pixels, which is also twice the most it scrolls in a frame. */
const scrollEdge = 24;
