import { expect, it } from 'vitest';
import type { Board, Panel } from './board';
import { closePanel, keepFolder, keptPanel, movePanels, showTab, stackOf, stackPanels, tabShown, takeOut } from './panelStacks';

const panel = (id: string, more: Partial<Panel> = {}): Panel => ({
  id,
  at: { x: 0.1, y: 0.1 },
  floating: true,
  title: id,
  parts: [{ id: `${id}-part`, kind: 'layers:strip', cell: { column: 0, row: 0 }, span: { columns: 3, rows: 5 } }],
  ...more
});
const find = (board: Board, id: string) => board.panels.find((candidate) => candidate.id === id)!;
const tabs = (board: Board, id: string) => stackOf(board, find(board, id)).map((member) => member.id);
const front = (board: Board, id: string) => stackOf(board, find(board, id)).find((member) => tabShown(board, member))!.id;

const apart: Board = { panels: [panel('a'), panel('b', { at: { x: 0.5, y: 0.5 } }), panel('c')] };
const stacked = stackPanels(stackPanels(apart, ['a'], 'b', 1), ['c'], 'b', 0);

it('puts panels together as tabs in the place of the one below, with the one that came in front', () => {
  expect(tabs(stacked, 'b')).toEqual(['c', 'b', 'a']);
  expect(front(stacked, 'b')).toBe('c');
  expect(stacked.panels.map(({ at }) => at)).toEqual(Array(3).fill({ x: 0.5, y: 0.5 }));
  expect(stacked.panels.filter((member) => tabShown(stacked, member))).toHaveLength(1);
});

it('shows another tab, changes their order and moves them together', () => {
  expect(front(showTab(stacked, 'a'), 'a')).toBe('a');
  expect(tabs(stackPanels(stacked, ['c'], 'c', 2), 'c')).toEqual(['b', 'a', 'c']);
  const moved = movePanels(stacked, tabs(stacked, 'b'), { x: 0, y: 0 });
  expect(tabs(moved, 'b')).toEqual(['c', 'b', 'a']);
  expect(moved.panels.every(({ at }) => at.x === 0)).toBe(true);
});

it('takes a tab out, and leaves no stack of one', () => {
  const out = takeOut(stacked, 'c', { x: 0.2, y: 0.3 });
  expect(find(out, 'c')).toEqual(panel('c', { at: { x: 0.2, y: 0.3 } }));
  expect(tabs(out, 'b')).toEqual(['b', 'a']);
  const single = takeOut(out, 'a', { x: 0, y: 0 });
  expect(find(single, 'b')).toEqual(panel('b', { at: { x: 0.5, y: 0.5 } }));
});

it('shows a neighbour when the tab in front closes', () => {
  const closed = closePanel(stacked, 'c');
  expect(tabs(closed, 'b')).toEqual(['b', 'a']);
  expect(front(closed, 'a')).toBe('b');
});

const opener: Panel = {
  id: 'bar',
  at: { x: 0, y: 0 },
  parts: [{ id: 'layers', kind: 'layers:opener', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } }]
};
const folder = panel('folder', { floating: undefined, title: undefined, owner: 'layers' });

it('keeps a folder over the drawing as a copy of its own, and gives its size back as it closes', () => {
  const board: Board = { panels: [opener, folder] };
  const { board: kept, panel: out } = keepFolder(board, 'layers', 'Layers', { x: 0.4, y: 0.2 })!;
  expect(keptPanel(kept, 'layers')).toBe(out);
  expect(kept.panels.slice(0, 2)).toEqual(board.panels);
  expect(out).toMatchObject({ floating: true, title: 'Layers', at: { x: 0.4, y: 0.2 } });
  expect(out.parts[0]!.id).not.toBe('folder-part');

  // Closed as it was, it leaves no trace; stretched, the folder opens with that size.
  expect(closePanel(kept, out.id)).toEqual(board);
  const parts = [{ ...out.parts[0]!, span: { columns: 6, rows: 9 } }];
  const stretched = { ...kept, panels: kept.panels.map((member) => (member === out ? { ...out, parts } : member)) };
  expect(find(closePanel(stretched, out.id), 'folder')).toEqual({ ...folder, parts });
});

it('closes a panel whose button is gone', () => {
  expect(closePanel({ panels: [panel('a', { opener: 'gone' })] }, 'a').panels).toEqual([]);
});
