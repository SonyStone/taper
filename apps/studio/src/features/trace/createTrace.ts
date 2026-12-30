import type { OperationSettlement } from '@taperpaint/core/operations/document';
import type { Result } from 'neverthrow';
import { createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { engineError, type PaintError } from '../../shared/errors';
import type { PictureTracer } from './openTracer';
import type { TraceCommand, TracePicture } from './traceEdit';
import { traceShapes } from './traceShapes';

/**
 * Shapes made of what is painted on the active layer, or of its selected part. `start` shows them in its place, `update`
 * makes them anew with other settings, and `finish` puts them into a layer of their own, as one undo step. Until then the drawing
 * is as it was, and pens and mice do not change it: while one is down, the layer itself shows, to compare. It ends by
 * itself when the drawing changes. The settings stay as they were last, but for how dark ink is, which each picture tells
 * by itself. Must be created within a Solid owner.
 */
export function createTrace(options: {
  /** Reads the active layer; see `read` of `traceEdit`. */
  read: () => Promise<Result<unknown, PaintError>>;
  /** Runs one of the other commands of `traceEdit`. */
  send: (command: Exclude<TraceCommand, { action: 'read' }>, requestId?: string) => Promise<OperationSettlement>;
  open: (picture: TracePicture) => PictureTracer;
  /** Changes with everything that shapes belong to: the pixels, the layers and which one is active, and the engine. */
  drawing: () => unknown;
  onError: (error: PaintError) => void;
}) {
  const [shown, show] = createSignal<Work>();
  /** The same between an event and Solid's next flush. */
  let now: Work | undefined;
  let look: Pick<TraceLook, 'kind' | 'detail'> = { kind: 'areas', detail: 60 };
  let comparing = false;

  /** What shows as long as the drawing is the one it belongs to; the engine drops the shapes when that changes. */
  const current = createMemo(() => {
    const work = shown();
    return work && (work.drawing === undefined || work.drawing === options.drawing()) ? work : undefined;
  });

  createEffect(() => ({ work: shown(), over: !current() }), ({ work, over }) => {
    if (work && over && work === now) {
      work.tracer?.close();
      now = undefined;
    }
  });
  onCleanup(() => {
    now?.tracer?.close();
    now = undefined;
  });

  return {
    /** The settings and what came of them, for the bar that shows meanwhile; undefined while there is none. */
    view: createMemo((): TraceView | undefined => {
      const work = current();
      return work && { ...work.look, busy: work.busy, count: work.count, problem: work.problem };
    }),
    /** Makes shapes of the active layer. Resolves once they show. */
    async start(): Promise<void> {
      release();
      const opened: Work = { look: { ...look, darkness: 50 }, busy: true, count: 0, problem: undefined };
      set(opened);
      const picture = await options.read();
      if (now !== opened) {
        return;
      }

      if (picture.isErr()) {
        close();
        options.onError(picture.error);
        return;
      }

      const place = picture.value as TracePicture;
      const tracer = options.open(place);
      const work: Work = { ...opened, drawing: options.drawing(), picture: place, tracer };
      set(work);
      try {
        const darkness = Math.round((await tracer.darkness) / 2.55);
        if (now?.tracer === tracer) {
          set({ ...now, look: { ...now.look, darkness } });
          await refresh();
        }
      } catch (cause) {
        failed(tracer, cause);
      }
    },
    /** Changes the settings; the shapes follow as fast as they can be made. */
    async update(patch: Partial<TraceLook>): Promise<void> {
      if (now) {
        const next = { ...now.look, ...patch };
        look = { kind: next.kind, detail: next.detail };
        set({ ...now, look: next });
        await refresh();
      }
    },
    /** Puts the shapes that show into a layer of their own, which stands in for the picture. */
    async finish(requestId?: string): Promise<OperationSettlement | undefined> {
      if (!now || now.busy || !now.count) {
        return undefined;
      }

      close();
      const settled = await options.send({ action: 'keep' }, requestId);
      if (settled.status === 'rolled-back' || settled.status === 'refused') {
        options.onError(engineError('failed', settled.reason));
      }

      return settled;
    },
    /** Lets go of the shapes without keeping them. */
    release,
    /** Undo of what is not in the drawing yet; false when the drawing's own history is next. */
    step(direction: 'undo' | 'redo'): boolean {
      if (!now) {
        return false;
      }

      release();
      return direction === 'undo';
    },
    /** While shapes show, a press shows the picture instead for as long as it lasts. */
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'pointerType'>) => now !== undefined && event.pointerType !== 'touch',
      run() {
        if (now?.count && !now.busy) {
          comparing = true;
          void options.send({ action: 'compare', on: true });
        }
      },
      move() {},
      end() {
        if (comparing && now) {
          void options.send({ action: 'compare', on: false });
        }

        comparing = false;
      }
    }
  };

  /** Makes the shapes for the latest settings, one after the other, and shows them. */
  async function refresh(): Promise<void> {
    const { tracer, picture, making } = now ?? {};
    if (!tracer || !picture || making) {
      return;
    }

    set({ ...now!, making: true, busy: true });
    try {
      for (let made: TraceLook | undefined; now?.tracer === tracer && !sameLook(made, now.look);) {
        made = now.look;
        const traced = await tracer.trace(made.kind, made.kind === 'areas' ? detailOf(made.detail) : Math.max(1, Math.round(made.darkness * 2.55)));
        const shapes = traceShapes(traced, picture);
        // Settings that changed meanwhile come first.
        if (now?.tracer !== tracer || !sameLook(made, now.look)) {
          continue;
        }

        const settled = await options.send({ action: 'show', shapes: shapes ?? [] });
        if (now?.tracer !== tracer) {
          return;
        }

        if (settled.status !== 'committed' && settled.status !== 'noop') {
          throw new Error(settled.reason);
        }

        set({ ...now, count: shapes?.length ?? 0, problem: !shapes ? 'many' : shapes.length ? undefined : 'none' });
      }

      if (now?.tracer === tracer) {
        set({ ...now, making: false, busy: false });
      }
    } catch (cause) {
      failed(tracer, cause);
    }
  }

  function failed(tracer: PictureTracer, cause: unknown) {
    if (now?.tracer === tracer) {
      release();
      options.onError(engineError('failed', 'Shapes could not be made of this picture.', cause));
    }
  }

  function release() {
    if (now) {
      close();
      void options.send({ action: 'cancel' });
    }
  }

  function close() {
    now?.tracer?.close();
    comparing = false;
    set(undefined);
  }

  function set(next: Work | undefined) {
    now = next;
    show(next);
  }
}

export type Trace = ReturnType<typeof createTrace>;

/** What shapes are made of a picture. */
export type TraceLook = {
  /** Areas of one color each, or the lines of a drawing. */
  kind: 'areas' | 'lines';
  /** How much of the picture areas keep, in percent: ten more make about twice as many. */
  detail: number;
  /** How dark on white paper what lines are made of is at least, in percent, 100 for all that is not white. */
  darkness: number;
};

/** What the bar shows while shapes are made of a picture. */
export type TraceView = TraceLook & {
  /** The shapes are not those of the settings yet. */
  busy: boolean;
  /** How many shapes there are. */
  count: number;
  /** Why there are none: nothing is as dark, or a layer has no room for as many. */
  problem: 'none' | 'many' | undefined;
};

type Work = {
  look: TraceLook; busy: boolean; count: number; problem: TraceView['problem'];
  /** Set once the picture is read. */
  drawing?: unknown; picture?: TracePicture; tracer?: PictureTracer;
  /** Shapes are being made. */
  making?: boolean;
};

/** `detail` in percent as `loadTracer` has it: from about three areas to two thousand. */
function detailOf(detail: number) {
  return Math.round(40 + detail * 2.4);
}

/** Whether two settings make the same shapes. */
function sameLook(a: TraceLook | undefined, b: TraceLook) {
  return a?.kind === b.kind && (a.kind === 'areas' ? a.detail === b.detail : a.darkness === b.darkness);
}
