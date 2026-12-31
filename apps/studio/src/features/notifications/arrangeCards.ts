/**
 * Where each card lies. All cards share one system of coordinates, so that one that changes from a state to its end, or
 * to a question in the middle of the screen, moves there by a transform and is not laid out anew.
 *
 * From top to bottom come the states, the errors and what passes by itself, whichever edge `place` has them grow from.
 * The last two are a stack each, so that a passing word hides no error and an error no word: it shows its latest card,
 * with the edges of the ones before behind it; `expanded`, both show all that fit. Whatever the place, the states and the
 * first of the stacks are on the screen.
 */
export function arrangeCards({ cards, size, place, expanded, reserved = 0 }: {
  /** Oldest first. */
  cards: readonly PlacedCard[];
  size: LayerSize;
  place: NoticePlace;
  expanded: boolean;
  /** Height kept free at the edge, for the handle that moves the place. */
  reserved?: number;
}): ReadonlyMap<number, Pose> {
  const poses = new Map<number, Pose>();
  const { align, x, edge, up } = anchorOf(place, size);
  const pinned = cards.filter(({ group }) => group === 'pinned');
  const pinnedHeight = pinned.reduce((sum, { height }) => sum + height + gap, 0);
  const stacks = (['errors', 'passing'] as const)
    .map((name) => cards.filter(({ group }) => group === name).reverse()).filter((stack) => stack.length > 0);
  const least = reserved + pinnedHeight + stacks.reduce((sum, stack) => sum + closedHeight(stack) + gap, -gap);
  const start = up
    ? Math.min(size.height - margin, Math.max(edge, margin + least)) - reserved
    : Math.max(margin, Math.min(edge, size.height - margin - least)) + reserved;
  let room = (up ? start - margin : size.height - margin - start) - pinnedHeight;
  const laid = stacks.map((stack, index) => {
    const lying = layStack(stack, { expanded, room, needed: index === 0, layer: topOfStack - index * topOfStack / 2 });
    room -= lying.height;
    return lying;
  });

  /** Lays `group` at `offset` from the start of the cards, away from the edge, and gives the offset after it. */
  const put = (offset: number, { height, cards: lying }: Lying) => {
    for (const [key, { depth, ...pose }] of lying) {
      poses.set(key, { x, y: up ? start - offset - depth : start + offset + depth, align, lift: up ? 1 : 0, scale: 1, ...pose });
    }

    return offset + height;
  };
  const states = pinned.map(({ key, height }): Lying => ({ height: height + gap, cards: new Map([[key, { depth: 0, layer: topOfStack + 1 }]]) }));
  const groups = [...states, ...laid];
  (up ? groups.reverse() : groups).reduce(put, 0);

  const questions = cards.filter(({ group }) => group === 'decision');
  questions.forEach((card, index) => {
    poses.set(card.key, {
      x: size.width / 2, y: size.height / 2, align: 0.5, lift: 0.5, scale: 1, layer: topOfStack + 3,
      ...(index < questions.length - 1 && { hidden: true })
    });
  });
  return poses;
}

/** Lays the cards of one stack, the latest first, by their distance from where it starts. */
function layStack(stack: readonly PlacedCard[], { expanded, room, needed, layer }: {
  expanded: boolean;
  room: number;
  /** Its latest card shows also where there is no room. */
  needed: boolean;
  layer: number;
}): Lying {
  const front = stack[0]!;
  const cards: Lying['cards'] = new Map();
  if (!expanded) {
    const hidden = !needed && closedHeight(stack) > room;
    stack.forEach(({ key }, index) => cards.set(key, index === 0
      ? { depth: 0, layer, front: true, ...(hidden && { hidden }) }
      : {
          depth: index * peek, layer: layer - index, behind: true, scale: 1 - index * 0.05,
          ...(front.height && { height: front.height }), ...((hidden || index > peeking) && { hidden: true })
        }));
    return { height: hidden ? 0 : closedHeight(stack) + gap, cards };
  }

  let depth = 0;
  stack.forEach(({ key, height }, index) => {
    const hidden = !(needed && index === 0) && depth + height > room;
    cards.set(key, { depth, layer: layer - index, ...(index === 0 && { front: true }), ...(hidden && { hidden }) });
    depth += hidden ? 0 : height + gap;
  });
  return { height: depth, cards };
}

/** What a closed stack takes: its latest card and the edges behind it. */
function closedHeight(stack: readonly PlacedCard[]) {
  return stack[0]!.height + Math.min(stack.length - 1, peeking) * peek;
}

type Lying = {
  /** With the gap after it. */
  height: number;
  cards: Map<number, Omit<Pose, 'x' | 'y' | 'align' | 'lift' | 'scale'> & { depth: number; scale?: number }>;
};

/** Where a card of the whole width goes at `place`, and the line it starts from: its top, or its bottom if `up`. */
export function anchorOf(place: NoticePlace, size: LayerSize) {
  const width = cardWidth(size);
  const align = place.x < 1 / 3 ? 0 : place.x > 2 / 3 ? 1 : 0.5;
  const left = margin + place.x * Math.max(0, size.width - 2 * margin - width);
  const top = margin + place.y * Math.max(0, size.height - 2 * margin - handleHeight);
  const up = place.y > 0.5;
  return { align, x: left + align * width, edge: up ? top + handleHeight : top, up, left, top, width };
}

/** The place of a card with its left top corner there, as near as it can be. */
export function placeAt({ left, top }: { left: number; top: number }, size: LayerSize): NoticePlace {
  const beside = size.width - 2 * margin - cardWidth(size);
  return {
    // Where a card takes the whole width, a narrower one lies in the middle.
    x: beside > 0 ? share(left - margin, beside) : 0.5,
    y: share(top - margin, size.height - 2 * margin - handleHeight)
  };
}

export function cardWidth({ width, widest = widestCard }: Pick<LayerSize, 'width' | 'widest'>) {
  return Math.min(widest, Math.max(0, width - 2 * margin));
}

/**
 * The place of the notifications as shares of the room there is: 0 lies at the left or top edge, 1 at the right or
 * bottom one. So it is on the screen whatever that measures. In the lower half cards grow upwards.
 */
export type NoticePlace = { x: number; y: number };

export type PlacedCard = { key: number; group: 'pinned' | 'errors' | 'passing' | 'decision'; height: number };

export type Pose = {
  x: number;
  y: number;
  /** The share of the card's own width that lies left of `x`, and of its height above `y`. */
  align: number;
  lift: number;
  scale: number;
  /** Which lies over which. */
  layer: number;
  /** The latest of its stack. */
  front?: boolean;
  /** Only its edge shows, behind the latest one, whose height it takes once that is known. */
  behind?: boolean;
  height?: number;
  hidden?: boolean;
};

export type LayerSize = {
  width: number;
  height: number;
  /** How wide a card may be, less than usual where panels leave no room beside them. */
  widest?: number;
};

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
