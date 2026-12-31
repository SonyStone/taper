import { expect, it } from 'vitest';
import { anchorOf } from '../../features/notifications';
import { overlap } from './boardView/boardGeometry';
import { boardTiles, noticeRoom } from './layout';
import { partStretch } from './parts';
import { workspaceList } from './workspaces';

const pitch = 36;
const tablet = { width: 1646, height: 1029 };
const phone = { width: 390, height: 800 };
const views = [
  tablet, { width: 1029, height: 1646 }, { width: 1280, height: 720 }, { width: 768, height: 1024 }, phone
];

it.each(workspaceList.flatMap(({ id }) => views.map((view) => ({ id, view }))))(
  'comes up on the screen and clear of the panels: $id at $view.width × $view.height',
  ({ id, view }) => {
    const card = cardAt(id, view);
    expect(card.left).toBeGreaterThanOrEqual(0);
    expect(card.left + card.width).toBeLessThanOrEqual(view.width);
    expect(card.top).toBeGreaterThanOrEqual(66);
    const covered = platesOf(id, view).filter((plate) => overlap(plate, card) > 0);
    expect(covered).toEqual([]);
  }
);

it('lies on the screen of a phone that the panels fill, over them', () => {
  for (const { id } of workspaceList) {
    const { left, width, top, height } = cardAt(id, { width: 360, height: 640 });
    expect(Math.min(left, top)).toBeGreaterThanOrEqual(0);
    expect(left + width).toBeLessThanOrEqual(360);
    expect(top + height).toBeLessThanOrEqual(640);
  }
});

it('lies in the corner of a tablet, and beside the sliders of a phone', () => {
  expect(cardAt('photoshop', tablet)).toMatchObject({ width: 400, top: 74 });
  expect(cardAt('procreate', phone).left).toBeGreaterThan(44);
});

type Id = (typeof workspaceList)[number]['id'];

function boardOf(id: Id) {
  return workspaceList.find((workspace) => workspace.id === id)!.board;
}

/** A card of a few lines in the place found for it. */
function cardAt(id: Id, view: { width: number; height: number }) {
  const { place, widest } = noticeRoom(pitch, boardOf(id), view, partStretch);
  const { left, width, edge, up } = anchorOf(place, { ...view, widest });
  return { left, width, top: up ? edge - 120 : edge, height: 120 };
}

function platesOf(id: Id, view: { width: number; height: number }) {
  return boardTiles(boardOf(id), pitch, view, partStretch).flatMap(({ frame }) => frame.regions);
}
