import { capturePointer } from './capturePointer';

/** Reports how far, in CSS pixels, a press went from where it began until it ends; presses of other buttons are ignored. */
export function followPointer(
  event: PointerEvent & { currentTarget: HTMLElement },
  onMove: (dx: number, dy: number) => void,
  onEnd?: () => void
) {
  if (event.button !== 0) {
    return;
  }

  const { currentTarget: element, clientX, clientY } = event;
  capturePointer(event);
  const move = (next: PointerEvent) => onMove(next.clientX - clientX, next.clientY - clientY);
  const end = () => {
    element.removeEventListener('pointermove', move);
    element.removeEventListener('pointerup', end);
    element.removeEventListener('pointercancel', end);
    onEnd?.();
  };
  element.addEventListener('pointermove', move);
  element.addEventListener('pointerup', end);
  element.addEventListener('pointercancel', end);
}
