import type { NoticeEntry } from './createNotifications';

/**
 * The cards on the screen for `entries`, given those `before`. A notice keeps the card of the one it takes the place of,
 * as the end of a state or the failure of the command that showed it, also while that card is on its way out. A card whose notice
 * is gone leaves; it stays in the list until it has. The order never changes, as moving an element would cut its
 * animation short.
 */
export function reconcileCards(before: readonly Card[], entries: readonly NoticeEntry[]): readonly Card[] {
  const taken = new Map<number, NoticeEntry>();
  const free = (card: Card) => !taken.has(card.key);
  const rest = entries.filter((entry) => {
    const card = before.find((other) => free(other) && isSame(other.entry, entry));
    return !(card && taken.set(card.key, entry));
  });
  const added = rest.flatMap((entry): Card[] => {
    const { about } = entry.notice;
    const card = about && before.find((other) => free(other) && other.entry.notice.about === about);
    if (card) {
      taken.set(card.key, entry);
      return [];
    }

    return [{ key: entry.key, entry }];
  });
  const kept = before.map((card): Card => {
    const entry = taken.get(card.key);
    return entry ? (entry === card.entry && !card.leaving ? card : { key: card.key, entry }) : card.leaving ? card : { ...card, leaving: true };
  });
  return [...kept, ...added];
}

/** One card, for as long as it is on the screen. */
export type Card = {
  readonly key: number;
  readonly entry: NoticeEntry;
  /** Its notice is gone, and the card is on its way out. */
  readonly leaving?: true;
};

function isSame(a: NoticeEntry, b: NoticeEntry) {
  return a.key === b.key || a.notice.id === b.notice.id || a.notice.id === b.notice.concludes || (a.notice.kind === 'hint' && b.notice.kind === 'hint');
}
