import type { Point } from '@taperpaint/core/camera';
import type { PsdOrigin } from '@taperpaint/core/document';
import { operationFailed, type OperationSettlement } from '@taperpaint/core/operations/document';
import type { Paint } from '@taperpaint/core/vectorPaint';
import { applyMatrix, invertMatrix, maxTextLength, shapeAt, type TextSpan, type VectorShape } from '@taperpaint/core/vectorShapes';
import { textCourse } from '@taperpaint/core/vectorTextLine';
import { errorMessage } from '@taperpaint/solid-gpu/errors';
import { createEventListener } from '@solid-primitives/event-listener';
import { createEffect, createMemo, createSignal, untrack } from 'solid-js';
import { createStoredSettings } from '../../shared/createStoredSettings';
import { engineError, type PaintError } from '../../shared/errors';
import { jsonSetting, settingsKeys } from '../../shared/settings/settingsStore';
import { fontLabel, weightOf, type FontChoice, type Fonts } from '../fonts';
import { styledShape, type PlacedShape, type ShapeHandle, type Shapes, type ShapeStyle } from '../shapes';
import { createTextEditor, type TextSelection } from './createTextEditor';
import { lineOf, withLine, withoutLine, type LinePatch } from './lineText';
import { originalAt, shapeOf } from './photoshopText';
import { fontsOf, layoutText, sourceOf, type TextLayout, type TextSource } from './textLayout';
import { differences, editRange, editSpans, styleAt, type SpanStyle, type TextEdit, type TextRange } from './textSpans';
import {
  inOneColor, isText, lookOf, resizeLines, restyle, restyled, rewrite, spanStyle, wholeStyle, type TextPatch, type TextShape,
  type TextStyle
} from './writtenText';

/**
 * The text tool. Text is a shape of a vector layer: it is selected, moved, turned and painted as the others are, by
 * `shapes`, and this adds the writing. With the tool a tap starts text there, a drag a box whose lines break to fit it,
 * a tap on the line of a shape text that stands on a copy of that, and a tap on text puts the caret into it; with the
 * shape tool a tap on the selected text does. While text is written,
 * presses in it move the caret and select, and one beside it is done. All of it is one undo step, kept as soon as
 * something else happens: another tool, a change of the drawing, or the page going out of sight. Text that ends up
 * empty is removed, and text the drawing does not take stays open. Touch keeps navigating.
 *
 * While text is written, a look is that of the selected letters, or of those typed next where none is selected; otherwise
 * it is that of the whole text, and of the next one.
 *
 * A type layer of an opened Photoshop document is written in as well. It becomes a shape with the first change, and keeps
 * its own pixels until then.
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
    'selected' | 'chosen' | 'held' | 'find' | 'under' | 'outlined' | 'select' | 'deselect' | 'canvasAction' | 'show' | 'put' | 'revert' | 'draw' | 'add' | 'remove'
  >;
  /** The layers that show, bottom to top, with the text of those that Photoshop made; see `PsdOrigin`. */
  originals: () => readonly PhotoshopText[];
  /** The current color, `#rrggbb`, which new text gets. */
  color: () => string;
  /** Where a pen or a mouse is over the drawing without pressing, if one is. */
  hovered: () => Point | undefined;
  /** CSS pixels a document pixel takes on the screen. */
  scale: () => number;
  /** Whether the drawing can be changed now. */
  canEdit: () => boolean;
  fonts: Pick<Fonts, 'device' | 'known' | 'typeface' | 'load' | 'letters' | 'named'>;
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
    write,
    content: () => writing!.shown ?? writing!.shape,
    restore: (shape) => {
      writing!.shown = undefined;
      takeShape(shape);
    },
    onToggle: (key) => style({ [key]: !lookNow()[key] }),
    onSelection: (selection) => {
      writing!.selection = selection;
      // Letters that were typed have the look chosen for them, and elsewhere another one is going on.
      writing!.next = undefined;
      showWriting();
    },
    onDone: () => void finish()
  });

  // A font that is on this device is ready before it is needed; another one waits until the text is changed.
  createEffect(() => {
    const shape = view()?.shape ?? shapes.selected();
    const device = fonts.device();
    const choices = isText(shape) ? fontsOf(sourceOf(shape.geometry)) : options.active() ? [settings()] : [];
    return { needed: choices.length > 0, here: choices.filter(({ font }) => device.some(({ name }) => name === font)) };
  }, ({ needed, here }) => {
    if (needed) {
      void fonts.known();
    }

    if (here.length) {
      void bring(here);
    }
  });
  // It runs for every change of the tools, such as of the color.
  createEffect(options.tool, (tool, previous) => {
    if (previous !== undefined && tool !== previous) {
      void finish();
    }
  });
  /** The shape whose line a tap writes on: the one under the pointer, or else the only selected one. */
  const target = createMemo(() => {
    if (!options.active() || view() || frame()) {
      return undefined;
    }

    const point = options.hovered();
    const selected = offered(shapes.chosen());
    return (point && lineUnder(point)?.shape) ?? (selected?.text ? undefined : selected?.shape);
  }, { equals: (a, b) => a?.id === b?.id && a?.matrix === b?.matrix && a?.geometry === b?.geometry });
  createEventListener(document, 'visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      void finish();
    }
  });
  createEventListener(document, 'selectionchange', editor.onSinkSelection);

  return {
    settings,
    /** The font of `look` and all others of the text are here, and it can be written in. */
    ready: () => {
      const shape = view()?.shape ?? shapes.selected();
      return [look(), ...(isText(shape) ? fontsOf(sourceOf(shape.geometry)) : [])].every((choice) => fonts.typeface(choice) !== undefined);
    },
    /** The name of the font that is being brought. */
    awaited,
    /** The text being written, laid out, with its caret and selection. */
    view,
    frame,
    target,
    /** Whether text is being written, also between an event and Solid's next flush. */
    isWriting: () => writing !== undefined,
    /**
     * Sets `content` in the look of the next text, in a column from (0, 0) down that is at most `most` wide. Text longer
     * than a shape holds goes on in the next one, under it. Brings the fonts and letters for it first; resolves to
     * undefined when a font is not here, which the user was told.
     */
    column,
    /** Handlers and the binding of the textarea that takes the keys; see `createTextEditor`. */
    editor,
    /** How the text being written looks, or the selected one, or else the next one. */
    look,
    style,
    /** Changes the paint of the text being written or selected, `keep` as for `style`. A line is around all of its letters. */
    paint(patch: ShapeStyle | undefined, keep = true) {
      if (!patch) {
        revert();
        return;
      }

      const { fill, ...line } = patch;
      if (fill !== undefined && targetNow() !== 'whole') {
        style({ fill }, keep);
        if (!Object.keys(line).length) {
          return;
        }
      }

      const whole: ShapeStyle = targetNow() === 'whole' ? patch : line;
      change((shape) => {
        const painted: TextShape = { ...styledShape(shape, whole), geometry: shape.geometry };
        return whole.fill === undefined ? painted : inOneColor(painted);
      }, keep);
    },
    /** How the text being written or selected stands on its line; undefined for text without one. */
    line: (): { flipped: boolean; lift: number } | undefined => {
      const shape = view()?.shape ?? shapes.selected();
      const line = isText(shape) ? shape.geometry.line : undefined;
      return line && { flipped: !!line.flipped, lift: line.lift ?? 0 };
    },
    /** Changes that, `keep` as for `style`. */
    setLine(patch: LinePatch | undefined, keep = true) {
      if (patch) {
        change((shape) => withLine(shape, patch), keep);
      } else {
        revert();
      }
    },
    /** Takes the text being written or selected off its line, straight from the place where that held it. */
    leaveLine: () => change(withoutLine, true),
    /** What the selected shapes allow: with the text tool writing on the line of the only one, or putting the one that is text on that of the other. */
    lineOffer: (): 'write' | 'put' | undefined => {
      const offer = view() ? undefined : offered(shapes.chosen());
      return offer?.text ? 'put' : offer && options.active() ? 'write' : undefined;
    },
    /** Does what `lineOffer` says. */
    async takeLine() {
      const offer = writing ? undefined : offered(shapes.chosen().flatMap(({ id }) => shapes.find(id)?.shape ?? []));
      if (!offer || !options.canEdit()) {
        return;
      }

      const { text, shape } = offer;
      if (!text) {
        writeOn(shape, currentSettings().align);
        return;
      }

      const own = ++changes;
      if (!(await bring(fontsOf(sourceOf(text.geometry)))) || own !== changes || !options.canEdit()) {
        return;
      }

      const [placed, place] = [shapes.find(text.id), lineOf(shape, text.geometry.align)];
      if (placed && isText(placed.shape) && place) {
        const { wraps: _, ...geometry } = placed.shape.geometry;
        await shapes.put({ ...placed, shape: { ...rewrite({ ...placed.shape, geometry }, { line: place.line }, fonts.typeface).shape, matrix: place.matrix } });
        void shapes.select(placed);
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
      if (!isText(shape) || shape.geometry.line || typeof handle !== 'object' || !('x' in handle) || !handle.x || handle.y) {
        return undefined;
      }

      const choices = fontsOf(sourceOf(shape.geometry));
      if (!here(choices)) {
        // The lines stay as they are until the font is here, and break anew with the next move.
        void bring(choices);
        return shape;
      }

      return resizeLines(shape, handle.x, start, end, fonts.typeface);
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
          contact = { kind: 'shape', start: point, moved: false };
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
            contact.moved ||= beyondTap(contact.start, point);
            shapes.canvasAction.move(point, { shiftKey });
            break;
          case 'new': {
            const { start } = contact;
            if (contact.end || beyondTap(start, point)) {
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
          const on = cancelled || ended.moved ? undefined : lineUnder(ended.start);
          shapes.canvasAction.end(cancelled || !!on);
          if (on) {
            writeOn(on.shape, ended.start);
          }
        } else if (ended?.kind === 'new' && !cancelled) {
          const under = ended.end ? undefined : shapes.under(ended.start);
          const on = ended.end ? undefined : lineUnder(ended.start);
          if (on) {
            writeOn(on.shape, ended.start);
          } else if (under && begin(under)) {
            editor.press(inBox(writing!.shape, ended.start), false);
          } else if (under) {
            void shapes.select(under);
          } else {
            const original = ended.end ? undefined : originalAt(options.originals(), ended.start, pressReach / options.scale());
            if (original) {
              void beginOriginal(original, ended.start);
            } else {
              create(ended.start, ended.end);
            }
          }
        }
      }
    }
  };

  function look(): TextStyle {
    const shown = view();
    const shape = shapes.selected();
    return shown?.look ?? (isText(shape) ? lookOf(shape, allOf(shape)) : settings());
  }

  /** The same between an event and Solid's next flush, while text is written. */
  function lookNow(): ReturnType<typeof lookOf> {
    const { shape, selection: { anchor, focus }, next } = writing!;
    if (anchor !== focus) {
      return lookOf(shape, { start: Math.min(anchor, focus), end: Math.max(anchor, focus) });
    }

    // At the caret it is the look of what would be typed there.
    const at = next ?? styleAt(shape.geometry.spans, Math.max(0, focus - 1));
    return lookOf({ ...shape, geometry: { ...shape.geometry, spans: [{ start: 0, end: 1, ...at }] } }, { start: 0, end: 1 });
  }

  /** What a change of the look is for now. */
  function targetNow(): Target {
    if (!writing) {
      return 'whole';
    }

    const { shape: { geometry: { text } }, selection: { anchor, focus } } = writing;
    const [start, end] = [Math.min(anchor, focus), Math.max(anchor, focus)];
    if (end - start === text.length) {
      return 'whole';
    }

    return start === end ? 'next' : { start, end };
  }

  /**
   * Changes the look of the text being written or selected, and of the next one, once its font is here. `keep` false
   * only shows it, and without a patch stops showing it. What concerns whole lines changes in the whole text.
   */
  function style(patch: TextPatch | undefined, keep = true, target = targetNow()) {
    changes++;
    if (!patch) {
      revert();
      return;
    }

    const { lineHeight, align, ...letters } = patch;
    if (target !== 'whole' && (lineHeight !== undefined || align !== undefined)) {
      style({ ...(lineHeight === undefined ? {} : { lineHeight }), ...(align === undefined ? {} : { align }) }, keep, 'whole');
      if (Object.keys(letters).length) {
        style(letters, keep, target);
      }

      return;
    }

    const shape = writing ? (writing.shown ?? writing.shape) : shapes.held()?.shape;
    if (target === 'next') {
      const next = { ...(writing!.next ?? styleAt(writing!.shape.geometry.spans, Math.max(0, writing!.selection.focus - 1))), ...spanStyle(patch) };
      const choices = fontsOf({ ...sourceOf(writing!.shape.geometry), text: '-', spans: [{ start: 0, end: 1, ...next }] });
      if (keep && here(choices)) {
        writing!.next = next;
        showWriting();
        editor.focus();
      } else if (keep) {
        restyleLater(patch, target, choices);
      }

      return;
    }

    const range = target === 'whole' ? undefined : target;
    const choices = isText(shape) ? fontsOf(restyle(shape, patch, range).source) : [restyled(currentSettings(), patch)];
    if (!here(choices)) {
      if (keep) {
        restyleLater(patch, target, choices);
      }

      return;
    }

    if (keep && !range) {
      remember(patch);
    }

    change((shape) => {
      const { shape: painted, source } = restyle(shape, patch, range);
      return rewrite(painted, source, fonts.typeface).shape;
    }, keep);
    if (keep && !writing && isText(shape)) {
      completeSelected();
    }
  }

  /** Has the next text look like this too. */
  function remember({ fill: _, ...patch }: TextPatch) {
    update(restyled(currentSettings(), patch));
  }

  /** Does what `style` was asked for once `choices` are here, unless another look was chosen by then. */
  function restyleLater(patch: TextPatch, target: Target, choices: readonly FontChoice[]) {
    const own = changes;
    const asker = writing;
    const id = (writing?.shape ?? shapes.held()?.shape)?.id;
    if (asker) {
      asker.awaiting = typeof target === 'object' ? target : undefined;
    }

    void bring(choices).then(async (here) => {
      if (!here || own !== changes) {
        return;
      }

      // The letters it was for, wherever they are by now.
      const range = typeof target === 'object' ? asker?.awaiting : undefined;
      if (typeof target === 'object' && !range) {
        return;
      }

      if (id === undefined || (writing && writing === asker)) {
        style(patch, true, range ?? (target === 'whole' ? target : targetNow()));
        return;
      }

      // The text was done with meanwhile, and is on its layer by now.
      await keeping;
      const placed = shapes.find(id);
      if (own !== changes || target === 'next' || !placed || !isText(placed.shape) || !options.canEdit()) {
        return;
      }

      const { shape, source } = restyle(placed.shape, patch, range);
      if (await bring(fontsOf(source))) {
        if (!range) {
          remember(patch);
        }

        await shapes.put({ ...placed, shape: rewrite(shape, source, fonts.typeface).shape });
      }
    });
  }

  function here(choices: readonly FontChoice[]): boolean {
    return untrack(() => choices.every((choice) => fonts.typeface(choice) !== undefined));
  }

  /** Brings the fonts `choices`. Resolves whether they are here now, having told the user why not. */
  async function bring(choices: readonly FontChoice[]): Promise<boolean> {
    for (const choice of choices.filter((choice) => !here([choice]))) {
      setAwaited(choice.font);
      try {
        if (!(await fonts.load(choice))) {
          options.onError(engineError('failed',
            `The font ${fontLabel(choice.font)} is not on this device. Add its file in the list of fonts, or choose another font.`));
          return false;
        }
      } catch (cause) {
        options.onError(engineError('failed', `The font ${fontLabel(choice.font)} could not be loaded: ${errorMessage(cause)}`, cause));
        return false;
      } finally {
        setAwaited((font) => (font === choice.font ? undefined : font));
      }
    }

    return true;
  }

  /** Has the letters brought that `layout` lacks, each asked for once, and runs `then` if any of them came. */
  async function complete({ geometry: { text }, missing }: TextLayout, asked: Set<string>, then: () => void) {
    let came = false;
    try {
      for (const { choice, letters } of missing) {
        const key = (letter: string) => `${choice.font}/${choice.weight}/${choice.italic}/${letter}`;
        const wanted = letters.filter((letter) => !asked.has(key(letter)));
        wanted.forEach((letter) => asked.add(key(letter)));
        if (wanted.length && (await fonts.letters(choice, wanted, text))) {
          came = true;
        }
      }
    } catch (cause) {
      options.onError(engineError('failed',
        `Some letters are not in this font, and the one that has them could not be downloaded: ${errorMessage(cause)}`, cause));
    }

    if (came) {
      then();
    }
  }

  /** The same for text that was given a look without being written in. */
  function completeSelected() {
    const setAnew = () => {
      const held = shapes.held();
      return held && isText(held.shape) && here(fontsOf(sourceOf(held.shape.geometry)))
        ? { held, ...rewrite(held.shape, {}, fonts.typeface) }
        : undefined;
    };
    const now = setAnew();
    if (now) {
      void complete(now.layout, new Set(), () => {
        const later = setAnew();
        const same = JSON.stringify(sourceOf(now.shape.geometry)) === JSON.stringify(later && sourceOf(later.shape.geometry));
        if (later && later.shape.id === now.shape.id && same && options.canEdit()) {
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

    const choices = fontsOf(sourceOf(shape.geometry));
    if (!here(choices)) {
      const own = ++changes;
      void bring(choices).then((here) => {
        const held = shapes.held();
        if (here && own === changes && !writing && held?.shape.id === shape.id) {
          begin(held);
        }
      });
      return false;
    }

    open(at, shape, rewrite(shape, {}, fonts.typeface).layout);
    return true;
  }

  /** Writes in `shape` of layer `layerId`, whose lines are `layout`. */
  function open({ layerId }: Pick<PlacedShape, 'layerId'>, shape: TextShape, layout: TextLayout) {
    const own: Writing = {
      shape, layout, layerId, before: shape, selection: { anchor: 0, focus: 0 }, opening: true, asked: new Set()
    };
    writing = own;
    void Promise.resolve(shapes.select({ layerId, shape })).finally(() => {
      own.opening = false;
    });
    editor.begin();
    askLetters();
  }

  /** Starts writing at `point` in the text of a Photoshop document, once its fonts are here. */
  async function beginOriginal({ layerId, text }: PhotoshopText, point: Point) {
    if (!options.canEdit()) {
      return;
    }

    const own = ++changes;
    const names = [...new Set(text.runs.map(({ font }) => font))];
    const choices = new Map<string, FontChoice>();
    try {
      for (const name of names) {
        setAwaited(name);
        const choice = await fonts.named(name);
        if (choice) {
          choices.set(name, choice);
        }
      }
    } catch (cause) {
      options.onError(engineError('failed', `The fonts of this text could not be looked up: ${errorMessage(cause)}`, cause));
      return;
    } finally {
      setAwaited((font) => (font !== undefined && names.includes(font) ? undefined : font));
    }

    const missing = names.filter((name) => !choices.has(name));
    if (missing.length) {
      options.onError(engineError('failed',
        `This text needs ${missing.join(' and ')}, which ${missing.length > 1 ? 'are' : 'is'} not on this device. Add ${missing.length > 1 ? 'their files' : 'its file'} in the list of fonts, or show the fonts of this computer there.`));
      return;
    }

    const { source } = shapeOf(text, (name) => choices.get(name)!);
    if (!(await bring(fontsOf(source))) || own !== changes || writing || !options.canEdit()) {
      return;
    }

    const { shape, layout } = shapeOf(text, (name) => choices.get(name)!, fonts.typeface);
    open({ layerId }, shape, layout!);
    editor.press(inBox(writing!.shape, point), false);
  }

  /** The shape whose line is under `point`, with no text over it. */
  function lineUnder(point: Point): PlacedShape | undefined {
    return isText(shapes.under(point)?.shape) ? undefined : shapes.outlined(point);
  }

  function beyondTap(start: Point, point: Point) {
    return Math.hypot(point.x - start.x, point.y - start.y) * options.scale() > tapSlop;
  }

  /** Starts new text on the line of `shape`, at the place of it that `lineOf` finds. */
  function writeOn(shape: VectorShape, at: Parameters<typeof lineOf>[1]) {
    const place = lineOf(shape, at);
    if (!place) {
      return;
    }

    if (!here([currentSettings()])) {
      void bring([currentSettings()]);
      return;
    }

    shapes.deselect();
    const layout = layoutText({ ...currentSettings(), text: '', width: 0, line: place.line }, fonts.typeface);
    startNew({ id: crypto.randomUUID(), geometry: layout.geometry, matrix: place.matrix, fill: options.color() }, layout);
  }

  /** Starts new text at `start`, or in the box from there to `end`. */
  function create(start: Point, end: Point | undefined) {
    const { size, lineHeight, align, ...style } = currentSettings();
    if (!here([currentSettings()])) {
      void bring([currentSettings()]);
      return;
    }

    const width = end ? Math.max(size, Math.abs(end.x - start.x)) : 0;
    const layout = layoutText({ ...style, size, lineHeight, align, text: '', width, ...(end && { wraps: true }) }, fonts.typeface);
    startNew({
      id: crypto.randomUUID(),
      geometry: layout.geometry,
      // A tap is where the middle of the first line begins, or ends for text aligned to the right.
      matrix: end
        ? [1, 0, 0, 1, Math.min(start.x, end.x), Math.min(start.y, end.y)]
        : [1, 0, 0, 1, start.x, start.y - (size * lineHeight) / 2],
      fill: options.color()
    }, layout);
  }

  function startNew(shape: TextShape, layout: TextLayout) {
    writing = { shape, layout, selection: { anchor: 0, focus: 0 }, asked: new Set() };
    editor.begin();
  }

  async function column(content: TextContent, most: number): Promise<{ shapes: TextShape[]; width: number; height: number } | undefined> {
    const look = currentSettings();
    const width = Math.max(look.size, Math.min(most, columnEms * look.size));
    const fill = options.color();
    const whole = { ...look, weight: weightOf(look), fill };
    const sources = pieces(content).map(({ text, spans = [] }): TextSource => ({
      ...look, text, width, wraps: true,
      spans: spans.map(({ start, end, scale, ...style }) => ({
        start, end, ...differences({ ...style, ...(scale && { size: look.size * scale }) }, whole)
      }))
    }));
    if (!(await bring(sources.flatMap(fontsOf)))) {
      return undefined;
    }

    const asked = new Set<string>();
    const placed: TextShape[] = [];
    let height = 0;
    for (const source of sources) {
      let layout = layoutText(source, fonts.typeface);
      await complete(layout, asked, () => { layout = layoutText(source, fonts.typeface); });
      placed.push({ id: crypto.randomUUID(), geometry: layout.geometry, matrix: [1, 0, 0, 1, 0, height], fill });
      height += layout.geometry.height;
    }

    return { shapes: placed, width, height };
  }

  /** Changes what `change` makes of the text being written, or else of the selected one. */
  function change(change: (shape: TextShape) => TextShape, keep: boolean) {
    if (writing) {
      const from = writing.shown ?? writing.shape;
      if (keep) {
        editor.mark();
      }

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

  /** Takes what was typed, in the look chosen for it, or else that of the letter before it or in its place. */
  function write(text: string, edit: TextEdit) {
    const own = writing!;
    const { geometry: { spans } } = own.shape;
    const { start, end } = edit.replaced;
    const look = own.next ? differences(own.next, wholeStyle(own.shape)) : styleAt(spans, end > start ? start : Math.max(0, start - 1));
    own.awaiting = own.awaiting && editRange(own.awaiting, edit);
    rewritten({ text, spans: editSpans(spans, edit, look) });
  }

  function rewritten(patch: Partial<TextSource>) {
    Object.assign(writing!, rewrite(writing!.shape, patch, fonts.typeface));
    writing!.shown = undefined;
    showText();
    askLetters();
  }

  /** Has the letters brought that the text being written lacks, and shows them when they come. */
  function askLetters() {
    const own = writing!;
    void complete(own.layout, own.asked, () => {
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
    writing!.layout = rewrite(shape, {}, fonts.typeface).layout;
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
    setView({ shape, layout, selection, look: lookNow() });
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

    if (shape === before) {
      // What was changed and changed back may still show in place of the drawing.
      await shapes.revert();
      return undefined;
    }

    return shapes.put({ layerId, shape });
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

/** What the screen has of it; everything else goes through its commands. */
export const textView = [
  'settings', 'ready', 'awaited', 'view', 'frame', 'look', 'editor', 'style', 'paint', 'target', 'line', 'setLine', 'lineOffer'
] as const satisfies readonly (keyof Text)[];

/** A layer of an opened Photoshop document that shows text. */
export type PhotoshopText = { layerId: string; text: NonNullable<PsdOrigin['text']> };

/** The text being written as it shows. */
export type TextView = {
  shape: TextShape;
  layout: TextLayout;
  selection: TextSelection;
  /** How the selected letters look, or those typed next. */
  look: TextStyle & { fill: Paint | null };
};

/** The look of the next text, which the tool remembers. */
export type TextSettings = TextStyle;
/** Text from elsewhere, with what stretches of it look like; `scale` is how many times larger than the rest one is. */
export type TextContent = { text: string; spans?: (Omit<TextSpan, 'size'> & { scale?: number })[] };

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
  /** The look chosen for the letters typed next. */
  next?: SpanStyle | undefined;
  /** The letters that get a look as soon as its font is here. */
  awaiting?: TextRange | undefined;
  /** The letters that were looked for in other fonts. */
  asked: Set<string>;
};

/** What a look is for: the whole text, some of its letters, or those typed next. */
type Target = 'whole' | 'next' | TextRange;

function allOf({ geometry: { text } }: TextShape): TextRange {
  return { start: 0, end: text.length };
}

/** A pen or mouse contact: in the text being written, on the selected shape, or where new text goes. */
type Contact = { kind: 'caret' } | { kind: 'shape'; start: Point; moved: boolean } | { kind: 'new'; start: Point; end?: Point };

/** A point of the drawing in the space of the text's box, as if its lines were straight. */
function inBox({ geometry, matrix }: TextShape, point: Point): Point {
  const back = invertMatrix(matrix);
  return back ? textCourse(geometry).straighten(applyMatrix(back, point)) : { x: 0, y: 0 };
}

/** The one of `chosen` whose line text can take, with the text among them; undefined for any other choice of shapes. */
function offered(chosen: readonly VectorShape[]): { shape: VectorShape; text?: TextShape } | undefined {
  const texts = chosen.filter(isText);
  const [shape, ...others] = chosen.filter((one) => !isText(one));
  return shape && !others.length && texts.length < 2 ? { shape, ...(texts[0] && { text: texts[0] }) } : undefined;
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
/** What the bar offers, as shares of the size. */
export const trackings = { min: -0.5, max: 2 };

/** How wide a column of text is at most, in ems: lines longer than that are hard to follow. */
const columnEms = 32;

/** `content` in parts that a shape holds, cut between lines where there are any, or else between words. */
function pieces({ text, spans = [] }: TextContent): TextContent[] {
  const parts: TextContent[] = [];
  for (let start = 0; start < text.length;) {
    const rest = text.length - start <= maxTextLength;
    const breakAt = (mark: string) => {
      const at = text.lastIndexOf(mark, start + maxTextLength);
      return at > start ? at : undefined;
    };
    const gap = rest ? undefined : (breakAt('\n') ?? breakAt(' '));
    const end = rest ? text.length : (gap ?? start + maxTextLength);
    const from = start;
    parts.push({
      text: text.slice(from, end),
      spans: spans.filter((span) => span.end > from && span.start < end).map((span) => (
        { ...span, start: Math.max(span.start, from) - from, end: Math.min(span.end, end) - from }
      ))
    });
    start = gap === undefined ? end : gap + 1;
  }

  return parts;
}

const defaultSettings: TextSettings = {
  font: 'sans', size: 48, lineHeight: 1.2, align: 'left', bold: false, italic: false, underline: false, strike: false, tracking: 0
};

/** Stored settings, with defaults for missing or invalid values. */
function readSettings(parsed: unknown): TextSettings {
  const stored = parsed as Partial<Record<keyof TextSettings, unknown>>;
  const number = (key: 'size' | 'lineHeight' | 'tracking', { min, max }: { min: number; max: number }) => {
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
    underline: stored.underline === true, strike: stored.strike === true, tracking: number('tracking', trackings)
  };
}

const entry = jsonSetting(settingsKeys.prefs.text, defaultSettings, readSettings);
