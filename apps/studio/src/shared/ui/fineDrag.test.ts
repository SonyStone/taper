// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { createFineDrag } from './fineDrag';

/** A drag over a control 200 px long and 40 px thick, along x or, if `vertical`, along y. */
function drag(vertical = false) {
  const target = document.createElement('div');
  target.getBoundingClientRect = () => (vertical ? new DOMRect(0, 0, 40, 200) : new DOMRect(0, 0, 200, 40));
  const fine = createFineDrag();
  fine.start();
  let last = { along: 50, across: 20 };
  const at = ({ along, across }: typeof last) => (vertical ? { x: across, y: along } : { x: along, y: across });
  return (along: number, across: number) => {
    const [from, point] = [at(last), at({ along, across })];
    last = { along, across };
    const counted = fine.follow({ point, delta: { x: point.x - from.x, y: point.y - from.y }, target }, vertical);
    return vertical ? counted.y : counted.x;
  };
}

it.each([false, true])('follows the pointer near the control and in finer steps away from it, vertical: %s', (vertical) => {
  const to = drag(vertical);
  expect(to(80, 20)).toBe(80);
  // As far beside it as it is thick is still near, and past an end and back changes nothing.
  expect(to(300, 60)).toBe(300);
  expect(to(80, 60)).toBe(80);
  // 60 px farther a movement counts for a half, 120 px for a third.
  expect(to(80, 120)).toBe(80);
  expect(to(120, 120)).toBe(100);
  expect(to(150, 180)).toBeCloseTo(110);
  // Coming back does not jump, and steps are whole again.
  expect(to(150, 20)).toBeCloseTo(110);
  expect(to(160, 20)).toBeCloseTo(120);
});
