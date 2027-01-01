import { expect, it } from 'vitest';
import { cellGap, sectionKind, type Panel, type Part } from './board';
import { chipAt, chipIndex, handleWidth, headerChips } from './panelHeader';
import type { VisiblePanelEntry } from './windows';

const panel = (id: string, more: Partial<Panel> = {}): Panel => ({ id, at: { x: 0, y: 0 }, parts: [], ...more });
const section: Part = { id: 'section', kind: sectionKind, cell: { column: 0, row: 0 }, span: { columns: 6, rows: 6 } };
/** The header of a section `width` wide with `tabs`, of which the first shows. */
const chips = (width: number, tabs: Panel[], editing = false) => {
  const rect = { left: 0, top: 0, width, height: 32 };
  const entry: VisiblePanelEntry = { panel: tabs[0]!, tabs, section, frame: { origin: { x: 0, y: 32 }, rect, regions: [rect], tiles: new Map(), grip: rect } };
  return headerChips(entry, ({ id }) => id, editing);
};
const end = ({ left, width }: { left: number; width: number }) => left + width;

it('makes a tab as wide as its title, with room for Close only where it has one', () => {
  const [short, long] = chips(600, [panel('Color'), panel('Adjustments')]);
  expect(short!.left).toBe(0);
  expect(long!.left).toBe(end(short!) + cellGap);
  expect(long!.width).toBeGreaterThan(short!.width + 20);
  const [closes] = chips(600, [panel('Color', { opener: 'button' })]);
  expect([closes!.closes, closes!.width > short!.width]).toEqual([true, true]);
  expect(chips(600, [panel('Color', { opener: 'button' })], true)).toEqual([{ ...short!, closes: false }]);
});

it('keeps the room of the handle free, and takes what is missing from the widest that does not show', () => {
  const tabs = [panel('Color'), panel('Layers and their adjustments'), panel('A long history of colors')];
  const free = chips(1000, tabs);
  const tight = chips(260, tabs);
  expect(end(tight.at(-1)!)).toBeCloseTo(260 - handleWidth);
  expect(tight[0]!.width).toBe(free[0]!.width);
  expect(tight[1]!.width).toBeCloseTo(tight[2]!.width);
  const [shown, other] = chips(260, [tabs[1]!, tabs[0]!]);
  expect([shown!.width, end(other!)]).toEqual([free[1]!.width, expect.closeTo(260 - handleWidth)]);
});

it('tells which tab is pressed, and between which something is dropped', () => {
  const all = chips(600, [panel('Color'), panel('Layers')]);
  const [color, layers] = all;
  expect([2, color!.width + 1, layers!.left + 1, end(layers!) + 1].map((x) => chipAt(all, x)?.id)).toEqual(['Color', undefined, 'Layers', undefined]);
  expect([-5, color!.width / 2 + 1, layers!.left + 1, end(layers!), 590].map((x) => chipIndex(all, x))).toEqual([0, 1, 1, 2, 2]);
});
