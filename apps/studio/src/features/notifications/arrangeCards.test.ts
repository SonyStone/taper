import { expect, it } from 'vitest';
import { anchorOf, arrangeCards, placeAt, type NoticePlace, type PlacedCard, type Pose } from './arrangeCards';

const tablet = { width: 1646, height: 1029 };
const phone = { width: 360, height: 640 };
const cards: PlacedCard[] = [
  { key: 1, group: 'pinned', height: 52 },
  { key: 2, group: 'passing', height: 60 },
  { key: 3, group: 'passing', height: 120 },
  { key: 4, group: 'passing', height: 52 }
];
const top: NoticePlace = { x: 0.5, y: 0 };
const bottom: NoticePlace = { x: 0.5, y: 1 };
const spanOf = (pose: Pose, height: number) => ({ top: pose.y - pose.lift * height, bottom: pose.y + (1 - pose.lift) * height });

it('shows the latest card in front, the ones before by their edges, and the states over them', () => {
  for (const place of [top, bottom]) {
    const poses = arrangeCards({ cards, size: tablet, place, expanded: false });
    expect(poses.get(4)).toMatchObject({ front: true, scale: 1 });
    expect(poses.get(3)).toMatchObject({ behind: true, height: 52 });
    expect(poses.get(4)!.layer).toBeGreaterThan(poses.get(3)!.layer);
    expect(spanOf(poses.get(1)!, 52).bottom).toBeLessThan(spanOf(poses.get(4)!, 52).top);
  }
});

it('shows the latest error over the latest passing word, whichever came last, each before those of its kind', () => {
  const mixed: PlacedCard[] = [
    { key: 1, group: 'errors', height: 72 }, { key: 2, group: 'errors', height: 72 },
    { key: 3, group: 'passing', height: 52 }, { key: 4, group: 'passing', height: 52 }, { key: 5, group: 'pinned', height: 52 }
  ];
  for (const place of [top, bottom]) {
    for (const expanded of [false, true]) {
      const poses = arrangeCards({ cards: mixed, size: tablet, place, expanded });
      expect([2, 4].map((key) => poses.get(key)!.front)).toEqual([true, true]);
      expect([1, 3].map((key) => !!poses.get(key)!.behind)).toEqual([!expanded, !expanded]);
      const [state, error, word] = [spanOf(poses.get(5)!, 52), spanOf(poses.get(2)!, 72), spanOf(poses.get(4)!, 52)];
      expect(state.bottom).toBeLessThan(error.top);
      expect(error.bottom).toBeLessThan(word.top);
    }
  }
});

it('leaves a passing word out before an error where the screen has no room for both', () => {
  const cards: PlacedCard[] = [{ key: 1, group: 'errors', height: 100 }, { key: 2, group: 'passing', height: 60 }];
  const poses = arrangeCards({ cards, size: { width: 320, height: 150 }, place: top, expanded: false });
  expect(poses.get(1)!.hidden).toBeUndefined();
  expect(poses.get(2)!.hidden).toBe(true);
});

it('makes the cards as narrow as the panels ask', () => {
  const size = { ...phone, widest: 280 };
  expect(anchorOf({ x: 1, y: 0 }, size)).toMatchObject({ left: 68, width: 280 });
  expect(anchorOf(placeAt({ left: 68, top: 200 }, size), size).left).toBe(68);
});

it('lays all out without overlaps once expanded', () => {
  for (const place of [top, bottom]) {
    const poses = arrangeCards({ cards, size: tablet, place, expanded: true });
    const spans = cards.map(({ key, height }) => spanOf(poses.get(key)!, height)).sort((a, b) => a.top - b.top);
    spans.slice(1).forEach((span, index) => expect(span.top).toBeGreaterThanOrEqual(spans[index]!.bottom + 8));
  }
});

it('keeps the states, the latest card and the handle on the screen at any place and size', () => {
  for (const size of [tablet, phone, { width: 1029, height: 1646 }, { width: 320, height: 300 }]) {
    for (const x of [0, 0.2, 0.5, 0.9, 1]) {
      for (const y of [0, 0.3, 0.5, 0.51, 0.8, 1]) {
        const poses = arrangeCards({ cards, size, place: { x, y }, expanded: false, reserved: 60 });
        const { left, width } = anchorOf({ x, y }, size);
        expect(left).toBeGreaterThanOrEqual(12);
        expect(left + width).toBeLessThanOrEqual(size.width - 12);
        for (const key of [1, 4]) {
          const span = spanOf(poses.get(key)!, 52);
          expect(span.top).toBeGreaterThanOrEqual(12);
          expect(span.bottom).toBeLessThanOrEqual(size.height - 12);
        }
      }
    }
  }
});

it('leaves out what does not fit, but never the latest', () => {
  const many = Array.from({ length: 12 }, (_, key): PlacedCard => ({ key, group: 'errors', height: 100 }));
  const poses = arrangeCards({ cards: many, size: phone, place: top, expanded: true });
  const shown = many.filter(({ key }) => !poses.get(key)!.hidden).map(({ key }) => key);
  expect(shown).toEqual([7, 8, 9, 10, 11]);
});

it('puts the latest question in the middle and lets the others wait', () => {
  const poses = arrangeCards({
    cards: [{ key: 1, group: 'decision', height: 200 }, { key: 2, group: 'decision', height: 200 }], size: tablet, place: top, expanded: false
  });
  expect(poses.get(2)).toMatchObject({ x: 823, y: 514.5, align: 0.5, lift: 0.5 });
  expect(poses.get(1)!.hidden).toBe(true);
  expect(poses.get(2)!.hidden).toBeUndefined();
});

it('finds the place that a card was moved to', () => {
  for (const place of [top, bottom, { x: 0.25, y: 0.4 }, { x: 1, y: 0.6 }]) {
    const { left, top: y } = anchorOf(place, tablet);
    const found = placeAt({ left, top: y }, tablet);
    expect(found.x).toBeCloseTo(place.x);
    expect(found.y).toBeCloseTo(place.y);
  }

  expect(placeAt({ left: -500, top: 5000 }, tablet)).toEqual({ x: 0, y: 1 });
  // A phone has no room beside a card.
  expect(placeAt({ left: -500, top: 0 }, phone).x).toBe(0.5);
});
