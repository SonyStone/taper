import type { Point } from '@taperpaint/core/camera';
import { operationFailed, type OperationSettlement } from '@taperpaint/core/operations/document';
import { applyMatrix, invertMatrix, shapeAt, type VectorShape } from '@taperpaint/core/vectorShapes';
import { errorMessage } from '@taperpaint/solid-gpu/errors';
import { createEventListener } from '@solid-primitives/event-listener';
import { createEffect, createSignal } from 'solid-js';
import { createStoredSettings } from '../../shared/createStoredSettings';
import { engineError, type PaintError } from '../../shared/errors';
import { jsonSetting, settingsKeys } from '../../shared/settings/settingsStore';
import { styledShape, type PlacedShape, type ShapeHandle, type Shapes, type ShapeStyle } from '../shapes';
import { createTextEditor, type TextSelection } from './createTextEditor';
import { layoutText, type TextLayout, type TextSource } from './textLayout';
import { loadTypefaces, type TextFont, type Typefaces } from './typefaces';
import { isText, resizeLines, rewrite, type TextShape } from './writtenText';

/**
 * The text tool. Text is a shape of a vector layer: it is selected, moved, turned and painted as the others are, by
 * `shapes`, and this adds the writing. With the tool a tap starts text there, a drag a box whose lines break to fit it,
 * and a tap on text puts the caret into it; with the shape tool a tap on the selected text does. While text is written,
 * presses in it move the caret and select, and one beside it is done. All of it is one undo step, kept as soon as
 * something else happens: another tool, a change of the drawing, or the page going out of sight. Text that ends up
 * empty is removed, and text the drawing does not take stays open. Touch keeps navigating. Must be created within a Solid owner.
 */
export function createText(options: {
  /** The text tool is active. */
  active: () => boolean;
  /** The active tool, whichever; a change of it ends the writing. */
  tool: () => string;
  shapes: Pick<
    Shapes,
    'selected' | 'held' | 'under' | 'select' | 'deselect' | 'canvasAction' | 'show' | 'put' | 'revert' | 'draw' | 'add' | 'remove'
  >;
  /** The current color, `#rrggbb`, which new text gets. */
  color: () => string;
  /** CSS pixels a document pixel takes on the screen. */
  scale: () => number;
  /** Whether the drawing can be changed now. */
  canEdit: () => boolean;
  /** Reads the fonts, once text is first needed; tests pass their own. */
  load?: () => Promise<Typefaces>;
  onError: (error: PaintError) => void;
}) {
  const { shapes } = options;
  const { settings, current: currentSettings, update } = createStoredSettings<TextSettings>(entry);
  const [typefaces, setTypefaces] = createSignal<Typefaces>();
  /** What is shown of the text being written. */
  const [view, setView] = createSignal<TextView>();
  /** The box a drag spans for new text. */
  const [frame, setFrame] = createSignal<{ start: Point; end: Point }>();
  /** The fonts, to read outside of tracking as soon as they are there. */
  let fonts: Typefaces | undefined;
  let loading = false;
  let writing: Writing | undefined;
  /** Text on its way into the drawing. */
  let keeping: Promise<unknown> | undefined;
  let contact: Contact | undefined;
  let presses: { at: Point; time: number; count: number } | undefined;

  const editor = createTextEditor({
    layout: () => writing!.layout,
    write: (text) => rewritten({ text }),
    onSelection: (selection) => {
      writing!.selection = selection;
      showWriting();
    },
    onDone: () => void finish()
  });

  createEffect(() => options.active() || isText(shapes.selected()), (needed) => {
    if (needed) {
      void load();
    }
  });
  createEffect(options.tool, (_tool, previous) => {
    if (previous !== undefined) {
      void finish();
    }
  });
  createEventListener(document, 'visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      void finish();
    }
  });
  createEventListener(document, 'selectionchange', editor.onSinkSelection);

  return {
    settings,
    /** The fonts are here, and text can be written and changed. */
    ready: () => typefaces() !== undefined,
    /** The text being written, laid out, with its caret and selection. */
    view,
    frame,
    /** Whether text is being written, also between an event and Solid's next flush. */
    isWriting: () => writing !== undefined,
    /** Handlers and the binding of the textarea that takes the keys; see `createTextEditor`. */
    editor,
    /** How the text being written looks, or the selected one, or else the next one. */
    look: (): TextStyle => {
      const shape = view()?.shape ?? shapes.selected();
      return isText(shape) ? styleOf(shape.geometry) : settings();
    },
    /**
     * Changes the look of the text being written or selected, and of the next one. `keep` false only shows it, and
     * without a patch stops showing it.
     */
    style(patch: Partial<TextStyle> | undefined, keep = true) {
      if (!patch) {
        revert();
        return;
      }

      if (keep) {
        update(patch);
      }

      change((shape) => (fonts ? rewrite(shape, patch, fonts).shape : shape), keep);
    },
    /** Changes the paint of the text being written or selected, `keep` as for `style`. */
    paint(patch: ShapeStyle | undefined, keep = true) {
      if (patch) {
        change((shape) => ({ ...styledShape(shape, patch), geometry: shape.geometry }), keep);
      } else {
        revert();
      }
    },
    /** A tap at `point` on text that was selected already, which puts the caret there. False for another shape. */
    press(held: PlacedShape, point: Point): boolean {
      if (!begin(held)) {
        return false;
      }

      editor.press(inBox(writing!.shape, point), false);
      return true;
    },
    /** `shape` after a drag of a side of it, which breaks its lines anew; undefined for other shapes and handles. */
    reflow(shape: VectorShape, handle: ShapeHandle, start: Point, end: Point): VectorShape | undefined {
      return fonts && isText(shape) && typeof handle === 'object' && 'x' in handle && handle.x && !handle.y
        ? resizeLines(shape, handle.x, start, end, fonts)
        : undefined;
    },
    /** Keeps what was written, if anything is, and resolves once the drawing has it. Never rejects. */
    finish,
    /**
     * Makes way for another change of the drawing: resolves once the text is part of it, or is undefined when there is
     * nothing to wait for. Choosing the layer of the text for writing in it is no such change.
     */
    settle: (): Promise<unknown> | undefined => (writing?.opening ? undefined : writing ? finish() : keeping),
    /** Steps through what was typed; false when the drawing's own history is next. */
    step: (direction: 'undo' | 'redo') => editor.step(direction),
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'altKey' | 'pointerType'>) =>
        (options.active() || writing !== undefined) && shapes.canvasAction.enabled(event),
      run(point: Point, { shiftKey }: { shiftKey: boolean }) {
        contact = undefined;
        if (writing) {
          if (shapeAt([writing.shape], point, pressReach / options.scale())) {
            contact = { kind: 'caret' };
            editor.press(inBox(writing.shape, point), shiftKey, countPress(point));
          } else {
            void finish();
          }

          return;
        }

        if (!options.canEdit() || !fonts) {
          return;
        }

        countPress(point);
        const own = shapes.held();
        if (own && shapeAt([own.shape], point, pressReach / options.scale())) {
          contact = { kind: 'shape' };
          shapes.canvasAction.run(point);
        } else {
          shapes.deselect();
          contact = { kind: 'new', start: point };
        }
      },
      move(point: Point, { shiftKey }: { shiftKey: boolean }) {
        switch (contact?.kind) {
          case 'caret':
            if (writing) {
              editor.press(inBox(writing.shape, point), true);
            }

            break;
          case 'shape':
            shapes.canvasAction.move(point, { shiftKey });
            break;
          case 'new': {
            const { start } = contact;
            if (contact.end || Math.hypot(point.x - start.x, point.y - start.y) * options.scale() > tapSlop) {
              contact.end = point;
              setFrame({ start, end: point });
            }
          }
        }
      },
      end(cancelled: boolean) {
        const ended = contact;
        contact = undefined;
        setFrame(undefined);
        if (ended?.kind === 'shape') {
          shapes.canvasAction.end(cancelled);
        } else if (ended?.kind === 'new' && !cancelled) {
          const under = ended.end ? undefined : shapes.under(ended.start);
          if (under && begin(under)) {
            editor.press(inBox(writing!.shape, ended.start), false);
          } else if (under) {
            void shapes.select(under);
          } else {
            create(ended.start, ended.end);
          }
        }
      }
    }
  };

  async function load() {
    if (fonts || loading) {
      return;
    }

    loading = true;
    try {
      fonts = await (options.load ?? loadTypefaces)();
      setTypefaces(fonts);
    } catch (cause) {
      options.onError(engineError('failed', `The fonts could not be loaded: ${errorMessage(cause)}`, cause));
    } finally {
      loading = false;
    }
  }

  /** Starts writing in text that is on its layer. */
  function begin(at: PlacedShape): boolean {
    const { shape, layerId } = at;
    if (!isText(shape) || !fonts || !options.canEdit()) {
      return false;
    }

    const { layout } = rewrite(shape, {}, fonts);
    const own: Writing = { shape, layout, layerId, before: shape, selection: { anchor: 0, focus: 0 }, opening: true };
    writing = own;
    void Promise.resolve(shapes.select(at)).finally(() => {
      own.opening = false;
    });
    editor.begin();
    return true;
  }

  /** Starts new text at `start`, or in the box from there to `end`. */
  function create(start: Point, end: Point | undefined) {
    const { size, lineHeight, align, ...style } = currentSettings();
    const width = end ? Math.max(size, Math.abs(end.x - start.x)) : 0;
    const layout = layoutText({ ...style, size, lineHeight, align, text: '', width, ...(end && { wraps: true }) }, fonts!);
    const shape: TextShape = {
      id: crypto.randomUUID(),
      geometry: layout.geometry,
      // A tap is where the middle of the first line begins, or ends for text aligned to the right.
      matrix: end
        ? [1, 0, 0, 1, Math.min(start.x, end.x), Math.min(start.y, end.y)]
        : [1, 0, 0, 1, start.x, start.y - (size * lineHeight) / 2],
      fill: options.color()
    };
    writing = { shape, layout, selection: { anchor: 0, focus: 0 } };
    editor.begin();
  }

  /** Changes what `change` makes of the text being written, or else of the selected one. */
  function change(change: (shape: TextShape) => TextShape, keep: boolean) {
    if (writing) {
      const from = writing.shown ?? writing.shape;
      writing.shown = keep ? undefined : from;
      takeShape(change(from));
      editor.focus();
      return;
    }

    const held = shapes.held();
    if (!held || !isText(held.shape) || !options.canEdit()) {
      return;
    }

    const next = { ...held, shape: change(held.shape) };
    void (keep ? shapes.put(next) : shapes.show(next));
  }

  /** Drops what shows without being kept. */
  function revert() {
    if (!writing) {
      void shapes.revert();
    } else if (writing.shown) {
      const { shown } = writing;
      writing.shown = undefined;
      takeShape(shown);
    }
  }

  function rewritten(patch: Partial<TextSource>) {
    Object.assign(writing!, rewrite(writing!.shape, patch, fonts!));
    writing!.shown = undefined;
    showText();
  }

  function takeShape(shape: TextShape) {
    writing!.shape = shape;
    writing!.layout = rewrite(shape, {}, fonts!).layout;
    showText();
    showWriting();
  }

  /** Shows the text as it is now: on its layer, or over the canvas while it has none. */
  function showText() {
    const { layerId, shape } = writing!;
    if (layerId === undefined) {
      shapes.draw(shape);
    } else {
      shapes.show({ layerId, shape });
    }
  }

  function showWriting() {
    const { shape, layout, selection } = writing!;
    setView({ shape, layout, selection });
  }

  function finish(): Promise<unknown> {
    if (!writing) {
      return keeping ?? Promise.resolve();
    }

    const ended = writing;
    writing = undefined;
    setView(undefined);
    editor.end();
    const done = keep(ended).then((kept) => {
      // What the drawing did not take, such as letters larger than it can be, is still there to be changed.
      if (kept && operationFailed(kept) && !writing) {
        writing = ended;
        editor.begin();
        showText();
      }
    });
    keeping = done;
    void done.finally(() => {
      if (keeping === done) {
        keeping = undefined;
      }
    });
    return done;
  }

  /** Puts the text into the drawing, or takes away what was left without any; undefined where that is no change. */
  async function keep({ shape: latest, shown, layerId, before }: Writing): Promise<OperationSettlement | undefined> {
    const shape = shown ?? latest;
    const blank = !shape.geometry.text.trim();
    if (layerId === undefined) {
      if (!blank) {
        return shapes.add(shape, 'Text');
      }

      shapes.draw(undefined);
      return undefined;
    }

    if (blank) {
      await shapes.revert();
      return shapes.remove({ layerId, shape });
    }

    return shape === before ? undefined : shapes.put({ layerId, shape });
  }

  /** How many presses in a row landed at `point`. */
  function countPress(point: Point): number {
    const time = performance.now();
    const again = presses && time - presses.time < repeatMs &&
      Math.hypot(point.x - presses.at.x, point.y - presses.at.y) * options.scale() <= pressReach;
    presses = { at: point, time, count: again ? presses!.count + 1 : 1 };
    return presses.count;
  }
}

/** The text tool's state and canvas action. */
export type Text = ReturnType<typeof createText>;

/** The text being written as it shows. */
export type TextView = { shape: TextShape; layout: TextLayout; selection: TextSelection };

/** How text looks, apart from its paint. */
export type TextStyle = {
  font: TextFont;
  /** Size of the letters, in pixels of the drawing. */
  size: number;
  /** From line to line, as a multiple of the size. */
  lineHeight: number;
  align: TextSource['align'];
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
};

/** The look of the next text, which the tool remembers. */
export type TextSettings = TextStyle;

type Writing = {
  shape: TextShape;
  layout: TextLayout;
  selection: TextSelection;
  /** The layer it is on; new text has none. */
  layerId?: string;
  /** The text as the drawing has it. */
  before?: TextShape;
  /** The text without the look that only shows for now. */
  shown?: TextShape | undefined;
  /** Its layer is being chosen. */
  opening?: boolean;
};

/** A pen or mouse contact: in the text being written, on the selected shape, or where new text goes. */
type Contact = { kind: 'caret' } | { kind: 'shape' } | { kind: 'new'; start: Point; end?: Point };

function styleOf({ font, size, lineHeight, align, bold, italic, underline, strike }: TextSource): TextStyle {
  return { font, size, lineHeight, align, bold: !!bold, italic: !!italic, underline: !!underline, strike: !!strike };
}

/** A point of the drawing in the space of the text's box. */
function inBox({ matrix }: TextShape, point: Point): Point {
  const back = invertMatrix(matrix);
  return back ? applyMatrix(back, point) : { x: 0, y: 0 };
}

/** How far beside text a press still is in it, in CSS pixels. */
const pressReach = 6;
/** How far a contact moves before it is a drag, in CSS pixels. */
const tapSlop = 4;
/** Within this long another press in the same place selects a word, and one more a paragraph. */
const repeatMs = 500;

export const textFonts = ['sans', 'serif', 'mono'] as const satisfies readonly TextFont[];
export const textAligns = ['left', 'center', 'right'] as const satisfies readonly TextSource['align'][];
/** What the bar offers, in pixels of the drawing. */
export const textSizes = { min: 1, max: 5000 };
/** What the bar offers, as multiples of the size. */
export const lineHeights = { min: 0.5, max: 4 };

const defaultSettings: TextSettings = {
  font: 'sans', size: 48, lineHeight: 1.2, align: 'left', bold: false, italic: false, underline: false, strike: false
};

/** Stored settings, with defaults for missing or invalid values. */
function readSettings(parsed: unknown): TextSettings {
  const stored = parsed as Partial<Record<keyof TextSettings, unknown>>;
  const number = (key: 'size' | 'lineHeight', { min, max }: { min: number; max: number }) => {
    const value = stored[key];
    return typeof value === 'number' && value >= min && value <= max ? value : defaultSettings[key];
  };
  return {
    font: textFonts.find((font) => font === stored.font) ?? defaultSettings.font,
    size: number('size', textSizes),
    lineHeight: number('lineHeight', lineHeights),
    align: textAligns.find((align) => align === stored.align) ?? defaultSettings.align,
    bold: stored.bold === true, italic: stored.italic === true,
    underline: stored.underline === true, strike: stored.strike === true
  };
}

const entry = jsonSetting(settingsKeys.prefs.text, defaultSettings, readSettings);
