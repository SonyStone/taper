import type { Point } from '@taperpaint/core/camera';
import { expect, it } from 'vitest';
import { cursors, handleAngle, resizeCursor, rotateCursor } from './cursors';

it('names one of the system for each picture, which it takes its place from', () => {
  for (const [name, cursor] of Object.entries(cursors).filter(([, cursor]) => cursor.startsWith('url'))) {
    const [, svg, x, y] = /^url\("data:image\/svg\+xml,([^"]+)"\) (\d+) (\d+), [a-z]+$/.exec(cursor) ?? [];
    expect(decodeURIComponent(svg!), name).toMatch(/^<svg .*width="26" height="26".*<\/svg>$/);
    expect(Math.max(Number(x), Number(y)), name).toBeLessThan(26);
  }
});

/** A box twice as wide as high, turned by `angle` degrees clockwise on the screen and, if so, mirrored. */
const box = (angle: number, mirrored = false) => ({ x, y }: Point) => {
  const [across, down, turn] = [(mirrored ? -x : x) * 200, y * 100, (angle * Math.PI) / 180];
  return { x: 500 + across * Math.cos(turn) - down * Math.sin(turn), y: 300 + across * Math.sin(turn) + down * Math.cos(turn) };
};

it.each([
  ['the right side', { x: 1, y: 0 }, box(0), 0],
  ['the upper side', { x: 0, y: -1 }, box(0), -90],
  ['a corner, however long the sides are', { x: 1, y: 1 }, box(0), 45],
  ['a corner of a turned box', { x: 1, y: 1 }, box(30), 75],
  ['a corner in a mirrored view', { x: 1, y: 1 }, box(0, true), 135],
  ['a side of a box without height', { x: 1, y: 1 }, ({ x }: Point) => ({ x: x * 50, y: 0 }), 0]
])('points %s along its way on the screen', (_, handle, place, angle) => {
  expect(handleAngle(handle, place)).toBeCloseTo(angle);
});

it('turns the picture and its stand-in with the handle', () => {
  expect(resizeCursor(44)).toContain('nwse-resize');
  expect(resizeCursor(44)).toBe(resizeCursor(-135));
  expect(resizeCursor(-90)).toContain('ns-resize');
  expect(resizeCursor(-45)).toContain('nesw-resize');
  expect(resizeCursor(178)).toBe(resizeCursor(0));
  expect(rotateCursor(-90)).not.toBe(rotateCursor(90));
});
