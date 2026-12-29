import type { Point } from '@taperpaint/core/camera';
import { operationFailed, type OperationSettlement } from '@taperpaint/core/operations/document';
import { applyMatrix, invertMatrix, shapeAt, type VectorShape } from '@taperpaint/core/vectorShapes';
import { errorMessage } from '@taperpaint/solid-gpu/errors';
import { createEventListener } from '@solid-primitives/event-listener';
import { createEffect, createSignal, untrack } from 'solid-js';
import { createStoredSettings } from '../../shared/createStoredSettings';
import { engineError, type PaintError } from '../../shared/errors';
import { jsonSetting, settingsKeys } from '../../shared/settings/settingsStore';
import { fontLabel, weightOf, type FontChoice, type Fonts } from '../fonts';
import { styledShape, type PlacedShape, type ShapeHandle, type Shapes, type ShapeStyle } from '../shapes';
import { createTextEditor, type TextSelection } from './createTextEditor';
import { layoutText, type TextLayout, type TextSource } from './textLayout';
import { isText, resizeLines, rewrite, type TextShape } from './writtenText';

/**
 * The text tool. Text is a shape of a vector layer: it is selected, moved, turned and painted as the others are, by
 * `shapes`, and this adds the writing. With the tool a tap starts text there, a drag a box whose lines break to fit it,
 * and a tap on text puts the caret into it; with the shape tool a tap on the selected text does. While text is written,
 * presses in it move the caret and select, and one beside it is done. All of it is one undo step, kept as soon as
 * something else happens: another tool, a change of the drawing, or the page going out of sight. Text that ends up
 * empty is removed, and text the drawing does not take stays open. Touch keeps navigating.
 *
 * Text shows without its font, which is brought from `fonts` as soon as the text is written in or restyled. Must be
 * created within a Solid owner.
 */
export function createText(options: {
  /** The text tool is active. */
  active: () => boolean;
  /** The active tool, whichever; a change of it ends the writing. */
  tool: () => string;
  shapes: Pick<
    Shapes,
    'selected' | 'held' | 'find' | 'under' | 'select' | 'deselect' | 'canvasAction' | 'show' | 'put' | 'revert' | 'draw' | 'add' | 'remove'
  >;
  /** The current color, `#rrggbb`, which new text gets. */
  color: () => string;
  /** CSS pixels a document pixel takes on the screen. */
  scale: () => number;
  /** Whether the drawing can be changed now. */
  canEdit: () => boolean;
  fonts: Pick<Fonts, 'device' | 'known' | 'typeface' | 'load' | 'letters'>;
  onError: (error: PaintError) => void;
}) {
  const { shapes, fonts } = options;
  const { settings, current: currentSettings, update } = createStoredSettings<TextSettings>(entry);
  /** What is shown of the text being written. */
  const [view, setView] = createSignal<TextView>();
  /** The box a drag spans for new text. */
  const [frame, setFrame] = createSignal<{ start: Point; end: Point }>();
  /** The font that is on its way. */
  const [awaited, setAwaited] = createSignal<string>();
  /** Counts the changes of a look, the last of which counts when one had to wait for its font. */
  let changes = 0;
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

  // A font that is on this device is ready before it is needed; another one waits until the text is changed.
  createEffect(() => {
    const style = options.active() || isText(shapes.selected()) ? look() : undefined;
    return style && { style, here: fonts.device().some(({ name }) => name === style.font) };
  }, (needed) => {
    if (needed) {
      void fonts.known();
    }

    if (needed?.here) {
      void bring(needed.style);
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
    /** The font of `look` is here, and text can be written in it. */
    ready: () => fonts.typeface(look()) !== undefined,
    /** The name of the font that is being brought. */
    awaited,
    /** The text being written, laid out, with its caret and selection. */
    view,
    frame,
    /** Whether text is being written, also between an event and Solid's next flush. */
    isWriting: () => writing !== undefined,
    /** Handlers and the binding of the textarea that takes the keys; see `createTextEditor`. */
    editor,
    /** How the text being written looks, or the selected one, or else the next one. */
    look,
    style,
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
      if (!isText(shape) || typeof handle !== 'object' || !('x' in handle) || !handle.x || handle.y) {
        return undefined;
      }

      const typeface = fonts.typeface(shape.geometry);
      if (!typeface) {
        // The lines stay as they are until the font is here, and break anew with the next move.
        void bring(shape.geometry);
        return shape;
      }

      return resizeLines(shape, handle.x, start, end, typeface);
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

        if (!options.canEdit()) {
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

  function look(): TextStyle {
    const shape = view()?.shape ?? shapes.selected();
    return isText(shape) ? styleOf(shape.geometry) : settings();
  }

  /**
   * Changes the look of the text being written or selected, and of the next one, once its font is here. `keep` false
   * only shows it, and without a patch stops showing it.
   */
  function style(patch: Partial<TextStyle> | undefined, keep = true) {
    changes++;
    if (!patch) {
      revert();
      return;
    }

    const shape = writing ? (writing.shown ?? writing.shape) : shapes.held()?.shape;
    const next = restyled(isText(shape) ? styleOf(shape.geometry) : currentSettings(), patch);
    const typeface = fonts.typeface(next);
    if (typeface) {
      if (keep) {
        update(restyled(currentSettings(), patch));
      }

      change((shape) => rewrite(shape, next, typeface).shape, keep);
      if (keep && !writing && isText(shape)) {
        completeSelected();
      }

      return;
    }

    if (keep) {
      const own = changes;
      void bring(next).then(async (here) => {
        // What was chosen since then counts, and other text does not change along.
        if (!here || own !== changes) {
          return;
        }

        if (!shape || writing?.shape.id === shape.id) {
          style(patch);
          return;
        }

        // The text was done with meanwhile, and is on its layer by now.
        await keeping;
        const placed = shapes.find(shape.id);
        const typeface = fonts.typeface(next);
        if (own === changes && placed && isText(placed.shape) && typeface && options.canEdit()) {
          update(restyled(currentSettings(), patch));
          await shapes.put({ ...placed, shape: rewrite(placed.shape, restyled(styleOf(placed.shape.geometry), patch), typeface).shape });
        }
      });
    }
  }

  /** Brings the font of `style`. Resolves whether it is here now, having told the user why not. */
  async function bring(style: FontChoice): Promise<boolean> {
    if (untrack(() => fonts.typeface(style))) {
      return true;
    }

    setAwaited(style.font);
    try {
      const here = await fonts.load(style);
      if (!here) {
        options.onError(engineError('failed',
          `The font ${fontLabel(style.font)} is not on this device. Add its file in the list of fonts, or choose another font.`));
      }

      return here;
    } catch (cause) {
      options.onError(engineError('failed', `The font ${fontLabel(style.font)} could not be loaded: ${errorMessage(cause)}`, cause));
      return false;
    } finally {
      setAwaited((font) => (font === style.font ? undefined : font));
    }
  }

  /** Has the letters brought that `layout` lacks, each asked for once, and runs `then` if any of them came. */
  function complete({ geometry, missing }: TextLayout, asked: Set<string>, then: () => void) {
    const letters = missing.filter((letter) => !asked.has(letter));
    if (!letters.length) {
      return;
    }

    letters.forEach((letter) => asked.add(letter));
    fonts.letters(geometry, letters, geometry.text).then((came) => {
      if (came) {
        then();
      }
    }, (cause: unknown) => {
      options.onError(engineError('failed',
        `Some letters are not in this font, and the one that has them could not be downloaded: ${errorMessage(cause)}`, cause));
    });
  }

  /** The same for text that was given a look without being written in. */
  function completeSelected() {
    const setAnew = () => {
      const held = shapes.held();
      const typeface = held && isText(held.shape) ? fonts.typeface(held.shape.geometry) : undefined;
      return held && isText(held.shape) && typeface ? { held, ...rewrite(held.shape, {}, typeface) } : undefined;
    };
    const now = setAnew();
    if (now) {
      complete(now.layout, new Set(), () => {
        const later = setAnew();
        const { text, font } = now.shape.geometry;
        if (later && later.shape.id === now.shape.id && later.shape.geometry.text === text && later.shape.geometry.font === font && options.canEdit()) {
          void shapes.put({ ...later.held, shape: later.shape });
        }
      });
    }
  }

  /** Starts writing in text that is on its layer, or does so once its font is here. */
  function begin(at: PlacedShape): boolean {
    const { shape, layerId } = at;
    if (!isText(shape) || !options.canEdit()) {
      return false;
    }

    const typeface = fonts.typeface(shape.geometry);
    if (!typeface) {
      const own = ++changes;
      void bring(shape.geometry).then((here) => {
        const held = shapes.held();
        if (here && own === changes && !writing && held?.shape.id === shape.id) {
          begin(held);
        }
      });
      return false;
    }

    const { layout } = rewrite(shape, {}, typeface);
    const own: Writing = {
      shape, layout, layerId, before: shape, selection: { anchor: 0, focus: 0 }, opening: true, asked: new Set()
    };
    writing = own;
    void Promise.resolve(shapes.select(at)).finally(() => {
      own.opening = false;
    });
    editor.begin();
    askLetters();
    return true;
  }

  /** Starts new text at `start`, or in the box from there to `end`. */
  function create(start: Point, end: Point | undefined) {
    const { size, lineHeight, align, ...style } = currentSettings();
    const typeface = fonts.typeface(currentSettings());
    if (!typeface) {
      void bring(currentSettings());
      return;
    }

    const width = end ? Math.max(size, Math.abs(end.x - start.x)) : 0;
    const layout = layoutText({ ...style, size, lineHeight, align, text: '', width, ...(end && { wraps: true }) }, typeface);
    const shape: TextShape = {
      id: crypto.randomUUID(),
      geometry: layout.geometry,
      // A tap is where the middle of the first line begins, or ends for text aligned to the right.
      matrix: end
        ? [1, 0, 0, 1, Math.min(start.x, end.x), Math.min(start.y, end.y)]
        : [1, 0, 0, 1, start.x, start.y - (size * lineHeight) / 2],
      fill: options.color()
    };
    writing = { shape, layout, selection: { anchor: 0, focus: 0 }, asked: new Set() };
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
    Object.assign(writing!, rewrite(writing!.shape, patch, fonts.typeface(writing!.shape.geometry)!));
    writing!.shown = undefined;
    showText();
    askLetters();
  }

  /** Has the letters brought that the text being written lacks, and shows them when they come. */
  function askLetters() {
    const own = writing!;
    complete(own.layout, own.asked, () => {
      if (writing === own) {
        const { shown } = own;
        rewritten({});
        own.shown = shown;
        showWriting();
      }
    });
  }

  function takeShape(shape: TextShape) {
    writing!.shape = shape;
    writing!.layout = rewrite(shape, {}, fonts.typeface(shape.geometry)!).layout;
    showText();
    showWriting();
    askLetters();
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
  /** A key of `builtInFonts`, or the name of a family. */
  font: string;
  /** Size of the letters, in pixels of the drawing. */
  size: number;
  /** From line to line, as a multiple of the size. */
  lineHeight: number;
  align: TextSource['align'];
  bold: boolean;
  /** How heavy the letters are, where that is neither 400 nor the 700 of `bold`. */
  weight?: number | undefined;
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
  /** The letters that were looked for in other fonts. */
  asked: Set<string>;
};

/** A pen or mouse contact: in the text being written, on the selected shape, or where new text goes. */
type Contact = { kind: 'caret' } | { kind: 'shape' } | { kind: 'new'; start: Point; end?: Point };

function styleOf({ font, size, lineHeight, align, bold, weight, italic, underline, strike }: TextSource): TextStyle {
  return { font, size, lineHeight, align, bold: !!bold, weight, italic: !!italic, underline: !!underline, strike: !!strike };
}

/** `style` with `patch`: one weight takes the place of the other, whichever way it is given. */
function restyled(style: TextStyle, patch: Partial<TextStyle>): TextStyle {
  const weight = patch.weight ?? (patch.bold === undefined ? weightOf(style) : weightOf({ bold: patch.bold }));
  return { ...style, ...patch, bold: weight === 700, weight: weight === 400 || weight === 700 ? undefined : weight };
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
    font: typeof stored.font === 'string' && stored.font ? stored.font : defaultSettings.font,
    size: number('size', textSizes),
    lineHeight: number('lineHeight', lineHeights),
    align: textAligns.find((align) => align === stored.align) ?? defaultSettings.align,
    bold: stored.bold === true,
    ...(typeof stored.weight === 'number' && stored.weight >= 1 && stored.weight <= 1000 ? { weight: Math.round(stored.weight) } : {}),
    italic: stored.italic === true,
    underline: stored.underline === true, strike: stored.strike === true
  };
}

const entry = jsonSetting(settingsKeys.prefs.text, defaultSettings, readSettings);
