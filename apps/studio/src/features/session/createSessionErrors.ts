import { createMemo, createSignal } from 'solid-js';
import { isRestartable, isRestorable, type PaintError } from '../../shared/errors';

/**
 * What went wrong and still matters, oldest first. An error stays until it is dismissed or its cause is gone: whoever
 * reports one with a `source` clears it once that works again, such as the next save. A later error of the same source
 * takes the place of the one before; errors of different sources stand side by side, and the same failure reported
 * twice, as by the engine and by the command that asked for it, stands once.
 *
 * Failures that stop the drawing all have the source {@link drawingSource}, as the engine is in one state at a time.
 * Must be created within a Solid owner.
 */
export function createSessionErrors() {
  const [published, publish] = createSignal<readonly SessionError[]>([]);
  /** The list with the changes of this turn, which `published` does not show yet. */
  let current: readonly SessionError[] = [];
  let lastId = 0;
  const set = (next: readonly SessionError[]) => {
    current = next;
    publish(next);
  };

  return {
    list: published,
    /** The one reported last, for a place that shows one. */
    latest: createMemo(() => published().at(-1)?.error),
    /** Whether `error` is reported and stands, changes of this turn included. */
    stands: (test: (error: PaintError) => boolean) => current.some(({ error }) => test(error)),
    /** Reports `error` of `source`: what has to work again for the error to be over. */
    report(error: PaintError, source: string | undefined = ownSource(error)) {
      const twin = current.find((other) => same(other.error, error));
      const replaced = source === undefined ? undefined : current.find((other) => other.source === source);
      set([
        ...current.filter((other) => other !== twin && other !== replaced),
        { id: (twin ?? replaced)?.id ?? ++lastId, error, source: source ?? twin?.source }
      ]);
    },
    /** Says that `message`, reported without a source, is a failure of `source`; nothing if no such error stands. */
    attribute(message: string, source: string) {
      if (current.some((other) => !other.source && other.error.message === message)) {
        set(current.map((other) => (!other.source && other.error.message === message ? { ...other, source } : other)));
      }
    },
    /** The cause is gone: removes the errors of `source`. */
    clear(source: string) {
      if (current.some((other) => other.source === source)) {
        set(current.filter((other) => other.source !== source));
      }
    },
    /** The user has seen it. */
    dismiss(error: PaintError) {
      set(current.filter((other) => other.error !== error));
    },
    /** Another engine starts, so that what the one before was stopped or kept by is over. What failed for good stays. */
    engineStarts() {
      set(current.filter(({ error, source }) =>
        source !== drawingSource && source !== savingSource &&
        !(error.kind === 'engine' && ['busy', 'timeout', 'disconnected'].includes(error.code))));
    }
  };
}

/** See {@link createSessionErrors}. */
export type SessionErrors = ReturnType<typeof createSessionErrors>;

export type SessionError = {
  /** Stays the same while the error is reported again, or another of the same source takes its place. */
  readonly id: number;
  readonly error: PaintError;
  readonly source?: string;
};

/** The source of failures that stop the drawing: a paused renderer, a stopped engine, a browser that cannot run one. */
export const drawingSource = 'drawing';

/** The source of a drawing that could not be saved. */
export const savingSource = 'saving';

/** The source of a failed command, over once `params` go through; a file is a matter of its own. */
export function commandSource(id: string, params?: unknown) {
  const file = typeof params === 'object' && params !== null && 'file' in params ? params.file : undefined;
  return `${id}${file instanceof File ? ` ${file.name}` : ''}`;
}

/** The command of a `source` made by {@link commandSource}. */
export function commandOf(source: string) {
  return source.split(' ')[0]!;
}

/** Whether `error` keeps the drawing from going on until something is done about it. */
export function stopsDrawing(error: PaintError) {
  return isRestorable(error) || isRestartable(error) || (error.kind === 'engine' && error.code === 'unsupported');
}

function ownSource(error: PaintError) {
  if (stopsDrawing(error)) {
    return drawingSource;
  }

  return error.kind === 'engine' && error.code === 'unsaved' ? savingSource : undefined;
}

function same(a: PaintError, b: PaintError) {
  return a.kind === b.kind && ('code' in a ? a.code : '') === ('code' in b ? b.code : '') && a.message === b.message;
}
