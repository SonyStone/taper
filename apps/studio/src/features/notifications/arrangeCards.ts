/**
 * Where each card lies. All cards share one system of coordinates, so that one that changes from a state to its end, or
 * to a question in the middle of the screen, moves there by a transform and is not laid out anew.
 *
 * From the edge that `place` gives, states come first and the stack of the others after them, or below them where the
 * cards grow upwards: the states are always on top. The stack shows its latest card, with the edges of the ones before
 * behind it; `expanded`, it shows all that fit. Whatever the place, the states and the latest card are on the screen.
 */
export function arrangeCards({ cards, size, place, expanded, reserved = 0 }: {
  /** Oldest first. */
  cards: readonly PlacedCard[];
  size: Size;
  place: NoticePlace;
  expanded: boolean;
  /** Height kept free at the edge, for the handle that moves the place. */
  reserved?: number;
}): ReadonlyMap<number, Pose> {
  const poses = new Map<number, Pose>();
  const { align, x, edge, up } = anchorOf(place, size);
  const pinned = cards.filter(({ group }) => group === 'pinned');
  const stack = cards.filter(({ group }) => group === 'stack').reverse();
  const front = stack[0];
  const pinnedHeight = pinned.reduce((sum, { height }) => sum + height + gap, 0);
  const peeks = Math.min(Math.max(0, stack.length - 1), peeking) * peek;
  const least = reserved + pinnedHeight + (front ? front.height + peeks : 0);
  const start = up
    ? Math.min(size.height - margin, Math.max(edge, margin + least)) - reserved
    : Math.max(margin, Math.min(edge, size.height - margin - least)) + reserved;
  const room = (up ? start - margin : size.height - margin - start) - pinnedHeight;
  /** `offset` from the start of the cards, away from the edge. */
  const at = (offset: number, layer: number, more?: Partial<Pose>): Pose => ({
    x, y: up ? start - offset : start + offset, align, lift: up ? 1 : 0, scale: 1, layer, ...more
  });

  let depth = 0;
  const base = up ? 0 : pinnedHeight;
  stack.forEach((card, index) => {
    if (expanded) {
      const fits = index === 0 || depth + card.height <= room;
      poses.set(card.key, at(base + depth, topOfStack - index, { ...(fits ? {} : { hidden: true }), ...(index === 0 && { front: true }) }));
      depth += fits ? card.height + gap : 0;
      return;
    }

    poses.set(card.key, index === 0
      ? at(base, topOfStack, { front: true })
      : at(base + index * peek, topOfStack - index, {
          behind: true, scale: 1 - index * 0.05, ...(front!.height && { height: front!.height }), ...(index > peeking && { hidden: true })
        }));
  });
  const stackHeight = expanded ? depth : front ? front.height + peeks + gap : 0;

  let offset = up ? stackHeight : 0;
  for (const card of up ? pinned.toReversed() : pinned) {
    poses.set(card.key, at(offset, topOfStack + 1));
    offset += card.height + gap;
  }

  const questions = cards.filter(({ group }) => group === 'decision');
  questions.forEach((card, index) => {
    poses.set(card.key, {
      x: size.width / 2, y: size.height / 2, align: 0.5, lift: 0.5, scale: 1, layer: topOfStack + 3,
      ...(index < questions.length - 1 && { hidden: true })
    });
  });
  return poses;
}

/** Where a card of the whole width goes at `place`, and the line it starts from: its top, or its bottom if `up`. */
export function anchorOf(place: NoticePlace, size: Size) {
  const width = cardWidth(size);
  const align = place.x < 1 / 3 ? 0 : place.x > 2 / 3 ? 1 : 0.5;
  const left = margin + place.x * Math.max(0, size.width - 2 * margin - width);
  const top = margin + place.y * Math.max(0, size.height - 2 * margin - handleHeight);
  const up = place.y > 0.5;
  return { align, x: left + align * width, edge: up ? top + handleHeight : top, up, left, top, width };
}

/** The place of a card with its left top corner there, as near as it can be. */
export function placeAt({ left, top }: { left: number; top: number }, size: Size): NoticePlace {
  const beside = size.width - 2 * margin - cardWidth(size);
  return {
    // Where a card takes the whole width, a narrower one lies in the middle.
    x: beside > 0 ? share(left - margin, beside) : 0.5,
    y: share(top - margin, size.height - 2 * margin - handleHeight)
  };
}

export function cardWidth({ width }: Pick<Size, 'width'>) {
  return Math.min(widestCard, Math.max(0, width - 2 * margin));
}

/**
 * The place of the notifications as shares of the room there is: 0 lies at the left or top edge, 1 at the right or
 * bottom one. So it is on the screen whatever that measures. In the lower half cards grow upwards.
 */
export type NoticePlace = { x: number; y: number };

export type PlacedCard = { key: number; group: 'pinned' | 'stack' | 'decision'; height: number };

export type Pose = {
  x: number;
  y: number;
  /** The share of the card's own width that lies left of `x`, and of its height above `y`. */
  align: number;
  lift: number;
  scale: number;
  /** Which lies over which. */
  layer: number;
  /** The latest of the stack. */
  front?: boolean;
  /** Only its edge shows, behind the latest one, whose height it takes once that is known. */
  behind?: boolean;
  height?: number;
  hidden?: boolean;
};

type Size = { width: number; height: number };

function share(length: number, room: number) {
  return room <= 0 ? 0 : Math.max(0, Math.min(1, length / room));
}

const margin = 12;
const gap = 8;
/** How much of a card behind the latest one shows, and of how many. */
const peek = 9;
const peeking = 2;
const topOfStack = 100;
export const widestCard = 400;
/** The handle that moves the place is as high as a card of one line. */
export const handleHeight = 52;
