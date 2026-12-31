import { anchorOf, handleHeight } from '../../features/notifications';
import { expect, it } from 'vitest';
import { overlap } from './boardView/boardGeometry';
import { boardTiles, defaultNoticePlace } from './layout';
import { partStretch } from './parts';
import { workspaceList } from './workspaces';

const pitch = 36;
const views = [
  { width: 1646, height: 1029 }, { width: 1029, height: 1646 }, { width: 1280, height: 720 }, { width: 768, height: 1024 }
];

it.each(workspaceList.flatMap(({ id, board }) => views.map((view) => ({ id, board, view }))))(
  'comes up clear of the panels and of the bar of selections: $id at $view.width × $view.height',
  ({ board, view }) => {
    const { left, top, width } = anchorOf(defaultNoticePlace(pitch, board, view, partStretch), view);
    const card = { left, top, width, height: handleHeight };
    const plates = boardTiles(board, pitch, view, partStretch).flatMap(({ frame }) => frame.regions);
    expect(plates.filter((plate) => overlap(plate, card) > 0)).toEqual([]);
    expect(top).toBeGreaterThanOrEqual(66);
  }
);

it('stays on the screen of a phone, where no place is clear of the panels', () => {
  const view = { width: 360, height: 640 };
  for (const { board } of workspaceList) {
    const { left, top, width } = anchorOf(defaultNoticePlace(pitch, board, view, partStretch), view);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + width).toBeLessThanOrEqual(view.width);
    expect(top + handleHeight).toBeLessThan(view.height / 2);
  }
});
