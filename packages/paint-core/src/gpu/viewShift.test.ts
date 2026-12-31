import { expect, it } from 'vitest';
import { panCamera, worldToScreen, type Camera } from '../camera';
import { holdsView, shiftedView, standsIn, uncovered } from './viewShift';

const size = { width: 900, height: 700 };
const pixels = { width: 1800, height: 1400 };

it('puts what was drawn in the same pixels at another place, however the view is turned', () => {
  for (const camera of [
    { x: 12.3, y: -40.7, zoom: 1, angle: 0, mirrored: false },
    { x: 5000.1, y: 731.9, zoom: 0.37, angle: 1.2, mirrored: true },
    { x: -3, y: 8, zoom: 7.5, angle: -2, mirrored: false }
  ] satisfies Camera[]) {
    const wanted = panCamera(camera, size, { x: 31.13, y: -7.41 });
    const { camera: next, x, y } = shiftedView({ camera, size, pixels }, wanted, { size, pixels })!;

    expect([x, y]).toEqual([62, -15]);
    for (const point of [{ x: 0, y: 0 }, { x: 640, y: -90 }]) {
      const before = worldToScreen(point, camera, size);
      const after = worldToScreen(point, next, size);
      expect((after.x - before.x) * 2).toBeCloseTo(x, 6);
      expect((after.y - before.y) * 2).toBeCloseTo(y, 6);
      const asked = worldToScreen(point, wanted, size);
      expect(Math.abs(after.x - asked.x) * 2).toBeLessThanOrEqual(0.5 + 1e-6);
      expect(Math.abs(after.y - asked.y) * 2).toBeLessThanOrEqual(0.5 + 1e-6);
    }
  }
});

it('is no shift when the view changes in another way or nothing stays', () => {
  const camera: Camera = { x: 0, y: 0, zoom: 1, angle: 0, mirrored: false };
  const from = { camera, size, pixels };
  expect(shiftedView(from, { ...camera, zoom: 1.01 }, from)).toBeUndefined();
  expect(shiftedView(from, { ...camera, angle: 0.01 }, from)).toBeUndefined();
  expect(shiftedView(from, { ...camera, mirrored: true }, from)).toBeUndefined();
  expect(shiftedView(from, camera, { size, pixels: { width: 900, height: 700 } })).toBeUndefined();
  expect(shiftedView(from, { ...camera, x: 900 }, from)).toBeUndefined();
  expect(shiftedView(from, { ...camera, x: 0.1 }, from)!.camera).toBe(camera);
});

it('leaves open what the moved picture does not cover, once', () => {
  const view = { width: 10, height: 8 };
  for (const [x, y] of [[3, 0], [-3, 0], [0, 2], [0, -2], [3, 2], [-3, -2], [3, -2], [0, 0]] as const) {
    const drawn = Array.from({ length: 80 }, (_, index) => {
      const [column, row] = [(index % 10) - x, Math.floor(index / 10) - y];
      return column >= 0 && column < 10 && row >= 0 && row < 8 ? 1 : 0;
    });
    for (const part of uncovered(x, y, view)) {
      for (let row = part.y; row < part.y + part.height; row++) {
        for (let column = part.x; column < part.x + part.width; column++) {
          drawn[row * 10 + column]! += 1;
        }
      }
    }

    expect(drawn).toEqual(Array(80).fill(1));
  }
});

it('tells whether a wider picture has all of a view', () => {
  const camera: Camera = { x: 40, y: -7, zoom: 0.8, angle: 0.3, mirrored: false };
  const wide = { width: 1800, height: 1400 };
  expect(holdsView(camera, size, camera, size)).toBe(true);
  expect(holdsView(camera, size, { ...camera, zoom: 0.79 }, size)).toBe(false);
  expect(holdsView(camera, wide, { ...camera, zoom: 0.41 }, size)).toBe(true);
  expect(holdsView(camera, wide, { ...camera, zoom: 0.39 }, size)).toBe(false);
  expect(holdsView(camera, wide, { ...camera, angle: 0.3 + Math.PI / 2 }, size)).toBe(true);
  expect(holdsView(camera, wide, { ...camera, x: 40 + 1000 }, size)).toBe(false);
  expect(holdsView(camera, wide, { ...camera, mirrored: true }, size)).toBe(false);
  expect(holdsView(camera, wide, { ...camera, zoom: 1.7 }, size)).toBe(false);
});

it('lets a picture stand in while it covers two thirds of the view and is magnified no more than twice', () => {
  const from: Camera = { x: 100, y: 50, zoom: 1, angle: 0, mirrored: false };
  const stands = (change: Partial<Camera>) => standsIn(from, { ...from, ...change }, size);
  expect([1, 1.5, 2, 0.85].map((zoom) => stands({ zoom }))).toEqual([true, true, true, true]);
  expect([2.1, 0.75, 0.3].map((zoom) => stands({ zoom }))).toEqual([false, false, false]);
  expect([0.1, 0.3].map((angle) => stands({ angle }))).toEqual([true, true]);
  expect([stands({ x: 100 + size.width / 4 }), stands({ x: 100 + size.width / 2 }), stands({ mirrored: true })]).toEqual([true, false, false]);
});
