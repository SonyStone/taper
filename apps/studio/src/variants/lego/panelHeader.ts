import { cellGap, panelPadding, type Panel } from './board';
import { textWidth, type TextStyle } from './textFit';
import type { VisiblePanelEntry } from './windows';

/** A panel as the header shows it, in CSS pixels from the left end of the header. */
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
 * need. Where there is no room for that the widest give way first, but the one that shows only to a header of its own. The right end stays free for `handleWidth`, by which the
 * whole stack is moved. While the layout is edited nothing closes.
 */
export function headerChips({ panel, tabs = [panel], frame, section }: VisiblePanelEntry, titleOf: (panel: Panel) => string, editing: boolean): Chip[] {
  const asked = tabs.map((tab) => {
    const closes = !editing && tab.id === panel.id && opensAgain(tab);
    const title = titleOf(tab);
    return { id: tab.id, title, closes, width: Math.ceil(textWidth(title, chipStyle)) + 1 + chipInset + (closes ? closeWidth : chipInset) };
  });
  // The header of a section begins where its parts do, and that of a plate at its edge.
  const start = section ? 0 : panelPadding;
  const room = Math.max(0, (frame.grip?.width ?? 0) - start - handleWidth - (tabs.length - 1) * cellGap);
  const shown = Math.min(room, asked.find(({ id }) => id === panel.id)!.width);
  const most = widthWithin(asked.flatMap(({ id, width }) => (id === panel.id ? [] : [width])), room - shown);
  let left = start;
  return asked.map((chip) => {
    const placed = { ...chip, left, width: chip.id === panel.id ? shown : Math.min(chip.width, most) };
    left += placed.width + cellGap;
    return placed;
  });
}

/** The chip that is pressed `x` pixels from the left end of the header; nothing where the whole stack is taken. */
export function chipAt(chips: readonly Chip[], x: number) {
  return chips.find(({ left, width }) => x >= left && x < left + width);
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

/** How a chip sets its title. */
export const chipStyle = { size: 13, weight: 500 } as const satisfies TextStyle;

/** The room beside a title, in CSS pixels. */
export const chipInset = 10;

/** The room of Close in a chip, in CSS pixels. */
export const closeWidth = 26;

/** The room of the dots at the right end of a header, by which everything in it is moved, in CSS pixels. */
export const handleWidth = 28;
