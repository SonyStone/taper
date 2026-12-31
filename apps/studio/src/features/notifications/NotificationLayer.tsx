import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createMemo, createSignal, For, Show, untrack } from 'solid-js';
import { arrangeCards, cardWidth, type NoticePlace, type PlacedCard } from './arrangeCards';
import type { Notifications } from './createNotifications';
import type { NoticeKind } from './notice';
import { NoticeCard } from './NoticeCard';
import { NoticePlaceHandle } from './NoticePlaceHandle';
import styles from './Notifications.module.css';
import { reconcileCards, type Card } from './reconcileCards';

/**
 * Shows the notifications over everything in its container, which it fills without taking its presses: the cards lie at
 * `place`, states over the errors, and these over what passes by itself, a stack each. The stacks open by their count, and for a mouse by pointing at them,
 * as a pen passes over them by chance; a press elsewhere closes them. A decision covers the rest until it is made.
 *
 * Cards move by `transform` and `opacity` alone, and not at all while the pen draws.
 */
export function NotificationLayer(props: {
  notifications: Notifications;
  /** Where the cards lie; in the middle of the top edge by default. */
  place?: NoticePlace;
  /** Shows a handle that moves the place, and receives where it was left. */
  onPlace?: (place: NoticePlace) => void;
  /** Height at the bottom that something covers, such as the keyboard of the screen. */
  covered?: number;
  /** How wide a card may be in CSS pixels, to lie beside the panels. */
  widest?: number;
}) {
  const { notifications } = untrack(() => props);
  const [layer, setLayer] = createSignal<HTMLElement>();
  const measured = createElementSize(layer);
  const size = () => ({ width: measured.width ?? 0, height: Math.max(0, (measured.height ?? 0) - (props.covered ?? 0)), widest: props.widest });
  const [cards, setCards] = createSignal<readonly Card[]>((before) => reconcileCards(before ?? [], notifications.entries()));
  const [heights, setHeights] = createSignal<ReadonlyMap<number, number>>(new Map());
  const [opened, setOpened] = createSignal(false);
  const [pointed, setPointed] = createSignal(false);
  /** The place while the handle moves it. */
  const [carried, setCarried] = createSignal<NoticePlace>();
  const place = () => carried() ?? props.place ?? topMiddle;

  const staying = createMemo(() => cards().filter((card) => !card.leaving).sort((a, b) => a.entry.key - b.entry.key));
  /** How many cards lie in each group. */
  const counts = createMemo(() => {
    const counts = { pinned: 0, errors: 0, passing: 0, decision: 0 };
    staying().forEach(({ entry }) => counts[groups[entry.notice.kind]]++);
    return counts;
  });
  const stacked = createMemo(() => counts().errors + counts().passing);
  const expanded = () => Math.max(counts().errors, counts().passing) > 1 && (opened() || pointed());
  const poses = createMemo(() => arrangeCards({
    cards: staying().map(({ key, entry }): PlacedCard => ({ key, group: groups[entry.notice.kind], height: heights().get(key) ?? 0 })),
    size: size(), place: place(), expanded: expanded(), reserved: props.onPlace ? handleRoom : 0
  }));
  const deciding = () => staying().some(({ entry }) => entry.notice.kind === 'decision');

  const cardAt = (target: EventTarget | null) => target instanceof Element && !!layer()?.contains(target.closest('[data-notice]'));
  /** Whether a pointer is on the cards, which stops their time. */
  const attend = (on: boolean) => {
    if (!on) {
      setPointed(false);
    }

    notifications.setAttended(on || untrack(opened));
  };
  /** A mouse that moves over the stack opens it; a resting one under which a card came up does not, nor does a pen. */
  const point = ({ pointerType, movementX, movementY }: PointerEvent) => {
    if (pointerType === 'mouse' && (movementX || movementY)) {
      setPointed(true);
    }
  };
  const open = (on: boolean) => {
    setOpened(on);
    if (!on) {
      setPointed(false);
    }

    notifications.setAttended(on);
  };
  createEventListener(() => (stacked() > 0 ? window : undefined), ['pointerover', 'pointerup', 'pointercancel'], (event) => {
    // A card may go from under a pointer without word of it. A finger points only while it presses.
    if (!cardAt(event.target) || (event.type !== 'pointerover' && event.pointerType === 'touch')) {
      attend(false);
    }
  }, { capture: true, passive: true });
  createEventListener(() => (opened() ? window : undefined), 'pointerdown', (event) => {
    if (!cardAt(event.target)) {
      open(false);
    }
  }, { capture: true, passive: true });

  return (
    <div
      ref={setLayer}
      class={styles.layer}
      style={{ '--widest': `${cardWidth(size())}px` }}
      data-still={cards().length > 0 && notifications.drawing() ? '' : undefined}
      onPointerOver={(event) => cardAt(event.target) && attend(true)}
      onPointerMove={(event) => cardAt(event.target) && point(event)}
      onPointerOut={(event) => cardAt(event.relatedTarget) || attend(false)}
    >
      <Show when={props.onPlace}>
        {(onPlace) => (
          <NoticePlaceHandle
            place={place()}
            size={size()}
            onMove={setCarried}
            onDone={(next) => {
              setCarried(undefined);
              onPlace()(next);
            }}
          />
        )}
      </Show>
      <Show when={deciding()}>
        <div class={styles.ground} />
      </Show>
      {/* Before the layer is measured the cards would come from its corner. */}
      <Show when={measured.width !== null}>
        <For each={cards()} keyed={(card) => card.key}>
          {(card) => (
            <NoticeCard
              entry={card().entry}
              leaving={!!card().leaving}
              pose={poses().get(card().key)}
              flowing={notifications.flowing()}
              others={counts()[groups[card().entry.notice.kind]] - 1}
              expanded={expanded()}
              onExpand={() => open(!opened())}
              onHeight={(height) => setHeights((before) => new Map(before).set(card().key, height))}
              onAct={(action) => notifications.act(card().entry.key, action)}
              onDismiss={() => notifications.dismiss(card().entry.key)}
              onGone={() => {
                const { key } = card();
                setCards((before) => before.filter((other) => other.key !== key || !other.leaving));
                setHeights((before) => new Map([...before].filter(([other]) => other !== key)));
              }}
            />
          )}
        </For>
      </Show>
    </div>
  );
}

const groups = {
  brief: 'passing', hint: 'passing', error: 'errors', state: 'pinned', decision: 'decision'
} as const satisfies Record<NoticeKind, PlacedCard['group']>;

const topMiddle: NoticePlace = { x: 0.5, y: 0 };

/** The handle and the gap under it. */
const handleRoom = 60;
