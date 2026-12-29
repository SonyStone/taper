import type { Point } from '@taperpaint/core/camera';
import { caretPlace, adjacentOffset, cursorAt, lineBoundary, verticalCursor, wordAt, type Cursor } from './textCursor';
import type { TextLayout } from './textLayout';
import { editBetween, type TextEdit } from './textSpans';

/** The caret at `focus`, and the selected text between it and `anchor`. */
export type TextSelection = Cursor & {
  anchor: number;
  /** What an input method is still composing, from its start to its end. */
  composing?: { start: number; end: number };
};

/**
 * Typing into text that is drawn elsewhere. Keys, the clipboard, dictation and input methods go to an unseen textarea,
 * which `bind` receives; moving through the lines, selecting and undo go by the text as it is laid out. Undo steps back
 * word by word, and only through what was typed and restyled since `begin`. `Content` is the text with its look.
 */
export function createTextEditor<Content>(options: {
  /** The text as it is laid out now. */
  layout: () => TextLayout;
  /** Takes changed text, and what was done to it; `layout` has it once this returns. */
  write: (text: string, edit: TextEdit) => void;
  /** The text as it is now, for `restore` to bring back. */
  content: () => Content;
  restore: (content: Content) => void;
  /** Ctrl or Cmd with B, I or U. */
  onToggle: (style: 'bold' | 'italic' | 'underline') => void;
  /** Receives every change of the selection, after that of the text. */
  onSelection: (selection: TextSelection) => void;
  /** Escape, or Enter with Ctrl or Cmd: the text is done. */
  onDone: () => void;
}) {
  let sink: HTMLTextAreaElement | undefined;
  let session: Session<Content> | undefined;

  return {
    /** Takes the textarea. */
    bind: (element: HTMLTextAreaElement) => {
      sink = element;
    },
    /** Starts typing at the end of the text. On a tablet this opens the keyboard, which only a press may do. */
    begin() {
      const { text } = options.layout().geometry;
      session = { selection: { anchor: text.length, focus: text.length }, text, undo: [], redo: [] };
      select(session.selection);
      focus();
    },
    /** Lets go of the keyboard. What was typed stays. */
    end() {
      session = undefined;
      sink?.blur();
    },
    focus,
    selectAll,
    /** Makes what is about to change in the look of the text a step of its own. */
    mark() {
      if (session) {
        session.undo.push(snapshot(session));
        session.redo.length = 0;
        session.typedTo = undefined;
      }
    },
    /**
     * A press at `point`, in the space of the text's box: it puts the caret there, `extend` selects up to it, a second
     * press selects the word and a third one the paragraph.
     */
    press(point: Point, extend: boolean, presses = 1) {
      if (!session || session.composing) {
        return;
      }

      const layout = options.layout();
      const cursor = cursorAt(layout, point);
      const { text } = session;
      if (presses >= 3) {
        const end = text.indexOf('\n', cursor.focus);
        select({ anchor: text.lastIndexOf('\n', cursor.focus - 1) + 1, focus: end < 0 ? text.length : end });
      } else if (presses === 2) {
        select(wordAt(text, point.x < caretPlace(layout, cursor).x ? Math.max(0, cursor.focus - 1) : cursor.focus));
      } else {
        select({ ...cursor, anchor: extend ? session.selection.anchor : cursor.focus });
      }
    },
    step,
    /** Handlers of the textarea. */
    sink: {
      onKeyDown,
      onInput,
      onBeforeInput(event: InputEvent) {
        // The browser's own menus undo in the textarea, which holds no history of ours.
        if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
          event.preventDefault();
          step(event.inputType === 'historyUndo' ? 'undo' : 'redo');
        }
      },
      onCompositionStart() {
        if (session) {
          session.composing = snapshot(session);
        }
      },
      onCompositionEnd() {
        const before = session?.composing;
        if (!session || !before) {
          return;
        }

        session.composing = undefined;
        if (before.text !== session.text) {
          session.undo.push(before);
          session.redo.length = 0;
        }

        onInput();
      },
      /** The canvas takes the focus with every press, also with one that moves the view. */
      onBlur(event: FocusEvent) {
        if (session && event.relatedTarget instanceof HTMLCanvasElement) {
          focus();
        }
      }
    },
    /** The selection of the textarea changed: a tablet's keyboard moves the caret there by itself. */
    onSinkSelection() {
      if (!session || session.composing || !sink || document.activeElement !== sink) {
        return;
      }

      const { anchor, focus } = sinkSelection(sink);
      if (sink.value === session.text && (anchor !== session.selection.anchor || focus !== session.selection.focus)) {
        select({ anchor, focus });
      }
    }
  };

  /** Steps through what was typed since `begin`; false when there is no step. */
  function step(direction: 'undo' | 'redo'): boolean {
    const taken = session?.composing ? undefined : session?.[direction].pop();
    if (!session || !taken) {
      return false;
    }

    session[direction === 'undo' ? 'redo' : 'undo'].push(snapshot(session));
    session.text = taken.text;
    options.restore(taken.content);
    select(taken.selection);
    return true;
  }

  function focus() {
    if (session) {
      sink?.focus({ preventScroll: true });
    }
  }

  function selectAll() {
    if (session) {
      select({ anchor: 0, focus: session.text.length });
      focus();
    }
  }

  function snapshot({ text, selection }: Session<Content>): Snapshot<Content> {
    return { text, selection, content: options.content() };
  }

  /** Moves the selection, and the textarea's with it unless an input method is at work there. */
  function select(selection: TextSelection) {
    if (!session) {
      return;
    }

    session.selection = selection;
    session.typedTo = undefined;
    if (sink && !selection.composing) {
      if (sink.value !== session.text) {
        sink.value = session.text;
      }

      const { anchor, focus } = selection;
      sink.setSelectionRange(Math.min(anchor, focus), Math.max(anchor, focus), anchor > focus ? 'backward' : 'forward');
    }

    options.onSelection(selection);
  }

  function change(current: Session<Content>, text: string, selection: TextSelection) {
    if (text !== current.text) {
      const { anchor, focus } = current.selection;
      const edit = editBetween(current.text, text, Math.min(anchor, focus), Math.max(selection.anchor, selection.focus));
      current.text = text;
      options.write(text, edit);
    }

    select(selection);
  }

  /** Takes what the browser did to the textarea. */
  function onInput(event?: InputEvent) {
    if (!session || !sink) {
      return;
    }

    const text = sink.value;
    const { anchor, focus } = sinkSelection(sink);
    const { composing } = session;
    if (composing) {
      const { anchor: from, focus: to } = composing.selection;
      const end = text.length - (composing.text.length - Math.max(from, to));
      change(session, text, { anchor, focus, composing: { start: Math.min(from, to), end } });
      return;
    }

    if (text !== session.text) {
      const before = snapshot(session);
      const { selection, typedTo } = session;
      const typed = event?.inputType === 'insertText' && anchor === focus ? text.slice(selection.focus, focus) : '';
      // Letters typed on after each other are one step, up to the start of the next word.
      const goesOn = typed !== '' && selection.anchor === selection.focus && typedTo === selection.focus &&
        !(typed.trim() && /\s$/u.test(session.text.slice(0, selection.focus)));
      if (!goesOn) {
        session.undo.push(before);
      }

      session.redo.length = 0;
      change(session, text, { anchor, focus });
      session.typedTo = typed ? focus : undefined;
    } else {
      select({ anchor, focus });
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    // The editor's own shortcuts are letters.
    event.stopPropagation();
    if (!session || !sink || event.isComposing || session.composing) {
      return;
    }

    const { key, code, shiftKey } = event;
    const command = event.ctrlKey || event.metaKey;
    const { selection, text } = session;
    if (key === 'Escape' || (key === 'Enter' && command)) {
      event.preventDefault();
      options.onDone();
      return;
    }

    if (command && !event.altKey && (code === 'KeyZ' || code === 'KeyY')) {
      event.preventDefault();
      step(shiftKey || code === 'KeyY' ? 'redo' : 'undo');
      return;
    }

    const style = command && !event.altKey && !shiftKey ? styleKeys[code] : undefined;
    if (style) {
      event.preventDefault();
      options.onToggle(style);
      return;
    }

    if (command && !event.altKey && code === 'KeyA') {
      event.preventDefault();
      selectAll();
      return;
    }

    if (key === 'Tab') {
      event.preventDefault();
      sink.setRangeText('\t', sink.selectionStart, sink.selectionEnd, 'end');
      onInput();
      return;
    }

    const target = cursorAfter(event, selection, text);
    if (!target) {
      // The browser types, pastes, cuts and copies, and hands over what came of it.
      return;
    }

    event.preventDefault();
    if (key === 'Backspace' || key === 'Delete') {
      const other = selection.anchor === selection.focus ? target.focus : selection.anchor;
      sink.setRangeText('', Math.min(other, selection.focus), Math.max(other, selection.focus), 'start');
      onInput();
    } else {
      select({ ...target, anchor: shiftKey ? selection.anchor : target.focus });
    }
  }

  /** Where a key takes the caret, or how far it deletes; undefined for a key that does neither. */
  function cursorAfter(event: KeyboardEvent, selection: TextSelection, text: string): Cursor | undefined {
    const layout = options.layout();
    const { anchor, focus } = selection;
    const command = event.ctrlKey || event.metaKey;
    const forward = ['ArrowRight', 'ArrowDown', 'End', 'Delete'].includes(event.key);
    switch (event.key) {
      case 'ArrowUp':
      case 'ArrowDown':
        return command ? { focus: forward ? text.length : 0 } : verticalCursor(layout, selection, forward ? 1 : -1);
      case 'Home':
      case 'End':
        return command ? { focus: forward ? text.length : 0 } : lineBoundary(layout, selection, forward);
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'Backspace':
      case 'Delete':
        // Without Shift a selection closes at its side.
        if (anchor !== focus && !event.shiftKey && !command && !event.altKey) {
          return { focus: forward ? Math.max(anchor, focus) : Math.min(anchor, focus) };
        }

        // Cmd goes to the end of the line, Option on a Mac and Ctrl elsewhere over a word.
        return event.metaKey
          ? lineBoundary(layout, selection, forward)
          : { focus: adjacentOffset(text, focus, forward, event.altKey || event.ctrlKey), upstream: forward };
      default:
        return undefined;
    }
  }
}

export type TextEditor = ReturnType<typeof createTextEditor>;

const styleKeys: Partial<Record<string, 'bold' | 'italic' | 'underline'>> = { KeyB: 'bold', KeyI: 'italic', KeyU: 'underline' };

type Snapshot<Content> = { text: string; selection: TextSelection; content: Content };
type Session<Content> = Omit<Snapshot<Content>, 'content'> & {
  undo: Snapshot<Content>[];
  redo: Snapshot<Content>[];
  /** Where the last typed letter ended, while nothing but typing went on since. */
  typedTo?: number | undefined;
  /** The text before what an input method is composing. */
  composing?: Snapshot<Content> | undefined;
};

function sinkSelection(sink: HTMLTextAreaElement): { anchor: number; focus: number } {
  const { selectionStart, selectionEnd, selectionDirection } = sink;
  return selectionDirection === 'backward'
    ? { anchor: selectionEnd, focus: selectionStart }
    : { anchor: selectionStart, focus: selectionEnd };
}
