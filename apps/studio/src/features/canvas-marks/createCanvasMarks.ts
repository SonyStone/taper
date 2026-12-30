import type { CanvasMark } from '@taperpaint/core/canvasMarks';
import type { PaintCommand } from '@taperpaint/core/protocol';
import { createEffect, onCleanup, type Accessor } from 'solid-js';

/**
 * Has the engine draw marks over the drawing. A part of the editor calls `draw` with its marks where it is mounted, and
 * they show until it is gone. They lie on the drawing: a view that moves or turns takes them along by itself, so marks
 * read the camera only when they change with what the view shows. The engine gets each part again when it is ready,
 * also after it was replaced.
 */
export function createCanvasMarks(options: {
  /** Whether the engine accepts view commands. */
  ready: Accessor<boolean>;
  send: (command: Extract<PaintCommand, { type: 'marks' }>) => void;
}): DrawMarks {
  const shown = new Map<MarkPart, { marks: readonly CanvasMark[]; drawer: symbol }>();
  let accepting = false;
  const send = (part: MarkPart) => {
    if (accepting) {
      options.send({ type: 'marks', part, order: markParts.indexOf(part), marks: shown.get(part)!.marks });
    }
  };
  createEffect(options.ready, (ready) => {
    accepting = ready;
    [...shown.keys()].forEach(send);
  });

  return (part, marks) => {
    const drawer = Symbol(part);
    createEffect(marks, (marks) => {
      shown.set(part, { marks, drawer });
      send(part);
    });
    onCleanup(() => {
      // Another one may have taken over the part before this one is gone.
      if (shown.get(part)?.drawer === drawer) {
        shown.set(part, { marks: [], drawer });
        send(part);
      }
    });
  };
}

/** Shows what `marks` returns as `part`, until the owner it is called under is disposed. */
export type DrawMarks = (part: MarkPart, marks: Accessor<readonly CanvasMark[]>) => void;

/** Everything that draws marks, from the lowest to what lies over all others. */
const markParts = ['frames', 'perspective', 'symmetry', 'frame-handles', 'perspective-points', 'local-undo', 'shape', 'pen', 'pencil', 'line-width', 'reshape', 'bend', 'two-lines', 'shape-gradient', 'areas', 'text', 'transform'] as const;
export type MarkPart = (typeof markParts)[number];
