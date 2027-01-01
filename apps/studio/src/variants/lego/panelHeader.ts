import { cellGap, panelPadding, type Panel } from './board';
import { textWidth, type TextStyle } from './textFit';
import type { VisiblePanelEntry } from './windows';

/** A panel as the header shows it, in CSS pixels from the left end of the header; partly or wholly past an end of a full one. */
export type Chip = {
  id: string;
  title: string;
  /** It has a Close: only the panel that shows does, which leaves more room for the names of the others. */
  closes: boolean;
  left: number;
  width: number;
};

/** The chips in the header of a panel: see `headerChips`. */
export type ChipsOf = (entry: VisiblePanelEntry) => Chip[];

/**
 * The panels in the header of `entry`, the tabs of a stack or the one that lies there, each as wide as its title and Close
 * need. Where there is no room for that the widest give way first, but not the one that shows, and none below `leastChip`.
 * A header too full for that has them in a row longer than itself, which lies so that the one that shows is as near the
 * middle as it can be, shortened only so that of each neighbor `peek` is there to press: so one comes to every tab. A header
 * hardly wider than that gives the one that shows half of it. The right end stays free for `handleWidth`, by which the whole stack is moved. While the layout is edited nothing closes.
 */
export function headerChips({ panel, tabs = [panel], frame, section }: VisiblePanelEntry, titleOf: (panel: Panel) => string, editing: boolean): Chip[] {
  const asked = tabs.map((tab) => {
    const closes = !editing && tab.id === panel.id && opensAgain(tab);
    const title = titleOf(tab);
    return { id: tab.id, title, closes, width: Math.ceil(textWidth(title, chipStyle)) + 1 + chipInset + (closes ? closeWidth : chipInset) };
  });
  // The header of a section begins where its parts do, and that of a plate at its edge.
  const start = section ? 0 : panelPadding;
  const room = Math.max(0, (frame.grip?.width ?? 0) - start - handleWidth);
  const gaps = (tabs.length - 1) * cellGap;
  const at = asked.findIndex(({ id }) => id === panel.id);
  const others = asked.flatMap(({ width }, index) => (index === at ? [] : [width]));
  const full = asked[at]!.width + gaps + sum(others.map((width) => Math.min(width, leastChip))) > room;
  const neighbors = Number(at > 0) + Number(at < asked.length - 1);
  const shown = full ? Math.min(asked[at]!.width, Math.max(room / 2, room - neighbors * (peek + cellGap))) : asked[at]!.width;
  const most = full ? leastChip : widthWithin(others, room - gaps - shown);
  const widths = asked.map(({ width }, index) => (index === at ? shown : Math.min(width, most)));
  const before = sum(widths.slice(0, at)) + at * cellGap;
  const hidden = Math.max(0, sum(widths) + gaps - room);
  let left = start - Math.min(hidden, Math.max(0, before + shown / 2 - room / 2));
  return asked.map((chip, index) => {
    const placed = { ...chip, left, width: widths[index]! };
    left += placed.width + cellGap;
    return placed;
  });
}

/** The chip that is pressed `x` pixels from the left end of a header `width` wide; nothing where the whole stack is taken. */
export function chipAt(chips: readonly Chip[], x: number, width: number) {
  return x < width - handleWidth ? chips.find((chip) => x >= chip.left && x < chip.left + chip.width) : undefined;
}

/** At which ends of a header `width` wide its chips go on past it. */
export function chipsPast(chips: readonly Chip[], width: number) {
  const last = chips.at(-1);
  return { start: !!chips[0] && chips[0].left < 0, end: !!last && last.left + last.width > width - handleWidth + 0.5 };
}

/** Before which of `chips` something dropped `x` pixels from the left end of the header comes; their number for after all. */
export function chipIndex(chips: readonly Chip[], x: number) {
  return chips.filter(({ left, width }) => left + width / 2 < x).length;
}

/** The most that one of `widths` may have for all of them to fit `room`. */
function widthWithin(widths: readonly number[], room: number) {
  let left = room;
  const rising = [...widths].sort((a, b) => a - b);

  for (const [index, width] of rising.entries()) {
    const share = left / (rising.length - index);

    if (width > share) {
      return share;
    }

    left -= width;
  }

  return Infinity;
}

/**
 * Whether a closed panel can be opened again, by the button it was taken out of. Another one, such as a tile of a column
 * that has become a tab, would be lost, so it has no Close: it is dragged elsewhere, or put away in the layout editor.
 */
function opensAgain({ owner, opener }: Panel) {
  return owner !== undefined || opener !== undefined;
}

function sum(values: readonly number[]) {
  return values.reduce((total, value) => total + value, 0);
}

/** How a chip sets its title. */
export const chipStyle = { size: 13, weight: 500 } as const satisfies TextStyle;

/** The room beside a title, in CSS pixels. */
export const chipInset = 10;

/** The least a title is shortened to, in CSS pixels: some five letters that still tell it from others. */
const leastChip = 64;

/** What is left to press of the neighbors of the chip that shows in a full header, in CSS pixels: the least a target may have by WCAG 2.2. */
const peek = 24;

/** The room of Close in a chip, in CSS pixels. */
export const closeWidth = 26;

/** The room of the dots at the right end of a header, by which everything in it is moved, in CSS pixels. */
export const handleWidth = 28;
