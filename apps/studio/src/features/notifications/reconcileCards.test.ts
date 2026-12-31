import { expect, it } from 'vitest';
import type { NoticeEntry } from './createNotifications';
import type { Notice } from './notice';
import { reconcileCards } from './reconcileCards';

const entry = (key: number, notice: Partial<Notice>): NoticeEntry => ({ key, notice: { id: `${key}`, kind: 'brief', text: '', ...notice } });
const loading = entry(1, { id: 'opening', kind: 'state', about: 'file.import' });

it('keeps the card as its notice changes, and lets it leave once the notice is gone', () => {
  const [card] = reconcileCards([], [loading]);
  const done = entry(2, { id: 'opened', concludes: 'opening' });
  const next = reconcileCards([card!], [done]);
  expect(next).toEqual([{ key: 1, entry: done }]);
  const left = reconcileCards(next, []);
  expect(left).toEqual([{ key: 1, entry: done, leaving: true }]);
  // The same thing again, before it was gone, brings it back.
  expect(reconcileCards(left, [entry(3, { id: 'opened' })])).toMatchObject([{ key: 1, entry: { key: 3 } }]);
});

it('tells the failure of a command on the card that showed it at work', () => {
  const failed = entry(2, { id: 'error 1', kind: 'error', about: 'file.import' });
  const cards = reconcileCards(reconcileCards([], [loading]), []);
  expect(reconcileCards(cards, [failed])).toEqual([{ key: 1, entry: failed }]);
  // A second failure has a card of its own.
  const both = reconcileCards([{ key: 1, entry: failed }], [failed, entry(3, { id: 'error 2', kind: 'error', about: 'file.import' })]);
  expect(both.map(({ key, leaving }) => [key, leaving])).toEqual([[1, undefined], [3, undefined]]);
});

it('never reorders cards, so that no element moves in the document', () => {
  const [a, b, c] = [entry(1, {}), entry(2, {}), entry(3, {})];
  const cards = reconcileCards([], [a, b, c]);
  expect(reconcileCards(cards, [c, a]).map(({ key }) => key)).toEqual([1, 2, 3]);
});
