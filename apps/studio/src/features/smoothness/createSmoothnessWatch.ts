/** What a hand does while frames have to follow each other. */
export type Activity = 'stroke' | 'view' | 'drag';

/** A frame of the engine, as `PaintEvent` has it, with when the page heard of it. */
export type SeenFrame = { arrived: number; renderMs: number; queueWaitMs: number; processedInputTime?: number | undefined };

/**
 * A stretch without a pause in which the hand moved, and how the picture followed. Times are in milliseconds. `waits`
 * counts the frames by how long the first move that each shows had waited for it, see {@link waitSteps}; the last count is
 * for all that took longer.
 */
export type Movement = {
  activity: Activity;
  ms: number;
  frames: number;
  waits: number[];
  /** From the first move of the hand to the first frame after it. */
  startMs?: number;
  /** The longest the picture stood still while the hand went on, and what the engine did in the frame that ended that. */
  worst?: { afterMs: number; waitMs: number; renderMs: number; queueWaitMs: number };
  /** The farthest a line was behind the pen. */
  behindMs?: number;
  /** The hand went on and no frame came any more. */
  stuck?: true;
};

/**
 * Tells how smoothly the picture follows the hand from moves and frames alone. `ended` gets each movement once the hand
 * rests. It keeps numbers only and does nothing between events, so that watching costs no time while something is drawn.
 */
export function createSmoothnessWatch(ended: (movement: Movement) => void) {
  let current: (Movement & { from: number; lastInput: number; unseen?: number; seen: boolean; moves: number }) | undefined;

  return {
    /** The hand moved at `at`. Another activity than the one before is another movement. */
    moved(activity: Activity, at: number) {
      if (current && (current.activity !== activity || at - current.lastInput > restMs)) {
        end(current.lastInput);
      }

      current ??= { activity, ms: 0, frames: 0, waits: waitSteps.map(() => 0).concat(0), from: at, lastInput: at, seen: false, moves: 0 };
      current.lastInput = at;
      current.unseen ??= at;
      current.moves++;
    },
    /** The engine showed a frame. One that follows nothing, such as the exact one of a view at rest, does not count. */
    frame({ arrived, renderMs, queueWaitMs, processedInputTime }: SeenFrame) {
      if (!current || arrived - current.lastInput > restMs) {
        return;
      }

      const { from, unseen, seen } = current;
      // Without a move since the frame before there was nothing to show.
      if (unseen !== undefined) {
        const waitMs = arrived - unseen;
        if (seen) {
          const step = waitSteps.findIndex((most) => waitMs <= most);
          current.waits[step < 0 ? waitSteps.length : step]!++;
          if (waitMs > (current.worst?.waitMs ?? 0)) {
            current.worst = { afterMs: arrived - from, waitMs, renderMs, queueWaitMs };
          }
        } else {
          current.startMs = waitMs;
        }
      }

      if (current.activity === 'stroke' && processedInputTime !== undefined && processedInputTime >= from) {
        current.behindMs = Math.max(current.behindMs ?? 0, arrived - processedInputTime);
      }

      current.frames++;
      current.seen = true;
      current.unseen = undefined;
    },
    /** Ends a movement whose hand has rested at `now`; call it now and then. */
    settle(now: number) {
      if (current && now - current.lastInput > restMs) {
        end(current.lastInput);
      }
    },
    /** Ends it at once, as when the page is left. */
    stop() {
      if (current) {
        end(current.lastInput);
      }
    }
  };

  function end(at: number) {
    const { from, lastInput: _, unseen, seen: __, moves, ...movement } = current!;
    current = undefined;
    // One change alone, such as that to where a drawing was left, follows no hand.
    if (moves < 2) {
      return;
    }

    const stuck = unseen !== undefined && at - unseen > stuckMs;
    ended({ ...movement, ms: at - from, ...(stuck && { stuck: true }) });
  }
}

/** Whether the hand noticed something of `movement`. */
export function wasSlow({ worst, startMs = 0, behindMs = 0, stuck }: Movement): boolean {
  return !!stuck || startMs > slowStartMs || behindMs > slowBehindMs || (!!worst && worst.waitMs > slowWaitMs);
}

/** Up to how many milliseconds each of `waits` holds: a frame of 60, 30 and 20 a second, and longer ones. */
export const waitSteps = [18, 35, 52, 100, 250, 1000];

/** A hand that did not move for so long rests. */
const restMs = 250;
/** Three frames of 60 a second in one: a jerk that is seen. */
const slowWaitMs = 52;
/** What a hand feels as waiting for a movement to begin, and as a line that lags. */
const slowStartMs = 120;
const slowBehindMs = 80;
/** With no frame for so long the picture stands still. */
const stuckMs = 1000;
