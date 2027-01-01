/**
 * The fine steps of a drag along a slider or a number field: moving the pointer away from it, to the side of the drag,
 * makes each movement along it count for less, as in Procreate. The control's own thickness around it is free, so that a
 * hand that strays a little is not slowed down.
 */

/** What a movement along a control counts for with the pointer at `point`: 1 near it, a half `fineningSpan` farther, then a third. */
export function dragShare(point: Point, control: DOMRectReadOnly, vertical: boolean) {
  const [across, middle, thickness] = vertical
    ? [point.x, control.left + control.width / 2, control.width]
    : [point.y, control.top + control.height / 2, control.height];
  return 1 / (1 + Math.max(0, Math.abs(across - middle) - thickness) / fineningSpan);
}

/**
 * Follows one drag at a time along a control that goes by where the pointer is. `start` begins a drag, and `follow` takes
 * each of its movements, `delta`, which ended at `point`, and returns the point the value is to be read at. That is the
 * pointer's own until it goes away from the control; what fine steps held back stays held back, so that the value never
 * jumps on the way back.
 */
export function createFineDrag() {
  let held: Point = { x: 0, y: 0 };

  return {
    start() {
      held = { x: 0, y: 0 };
    },
    follow({ point, delta, target }: { point: Point; delta: Point; target: Element }, vertical: boolean): Point {
      const left = 1 - dragShare(point, target.getBoundingClientRect(), vertical);
      held = { x: held.x + delta.x * left, y: held.y + delta.y * left };
      return { x: point.x - held.x, y: point.y - held.y };
    }
  };
}

type Point = { x: number; y: number };

/** Every this many CSS pixels away from the control halve, then third, … what a movement counts for. */
const fineningSpan = 60;
