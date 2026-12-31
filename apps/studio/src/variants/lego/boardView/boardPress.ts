/**
 * A press on a grip, header or edge of the board, by the pen, a finger or the mouse's main button. `start` begins a drag,
 * for which the board holds the pointer from there on (see `createBoardInteraction`), so the element may be drawn anew
 * under it. The press reaches nothing else.
 */
export function boardPress(start: (event: PointerEvent) => void) {
  return {
    onPointerDown(event: PointerEvent) {
      if (event.button === 0) {
        event.preventDefault();
        event.stopPropagation();
        start(event);
      }
    }
  };
}
