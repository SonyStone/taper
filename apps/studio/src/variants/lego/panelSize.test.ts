import { expect, it } from 'vitest';
import { overlaps, partsBounds, type Part } from './board';
import { layersPanelParts } from './layersPanelParts';
import { resizeParts } from './panelSize';
import { partGrows } from './parts';
import { swatchPanelParts } from './swatchPanelParts';

const spans = (parts: readonly Part[]) =>
  Object.fromEntries(parts.map(({ id, cell, span }) => [id, [cell.column, cell.row, span.columns, span.rows]]));
const resize = (parts: readonly Part[], columns: number, rows: number) =>
  resizeParts(parts, { columns, rows }, partGrows);

it('gives the room to the layers and the longest control of the row, and keeps the button its size', () => {
  expect(spans(resize(layersPanelParts, 2, 3))).toEqual({
    blend: [0, 0, 5, 1],
    opacity: [5, 0, 2, 1],
    adjust: [7, 0, 1, 1],
    strip: [0, 1, 8, 13]
  });
});

it('stretches the disc down and lets what lies under it move along', () => {
  expect(spans(resize(swatchPanelParts, 1, 2))).toEqual({
    disc: [0, 0, 7, 8],
    hue: [0, 8, 7, 1],
    saturation: [0, 9, 7, 1],
    brightness: [0, 10, 7, 1],
    clear: [0, 11, 1, 2],
    history: [1, 11, 6, 2]
  });
});

it('comes back to the size it had', () => {
  expect(spans(resize(resize(swatchPanelParts, 3, 4), -3, -4))).toEqual(spans(swatchPanelParts));
});

it('stops where its parts get no smaller, without laying one over another', () => {
  for (const parts of [layersPanelParts, swatchPanelParts]) {
    const small = resize(parts, -20, -20);
    expect(small.flatMap((a, i) => small.slice(i + 1).filter((b) => overlaps(a, b)))).toEqual([]);
    expect(Math.min(...small.map(({ cell }) => Math.min(cell.column, cell.row)))).toBe(0);
    expect(partsBounds(small).columns).toBeLessThan(partsBounds(parts).columns);
  }
});

it('leaves a panel of buttons as it is', () => {
  const buttons: Part[] = [0, 1].map((column) => ({
    id: `undo-${column}`,
    kind: 'action:undo',
    cell: { column, row: 0 },
    span: { columns: 1, rows: 1 }
  }));
  expect(resize(buttons, 3, 3)).toEqual(buttons);
});
