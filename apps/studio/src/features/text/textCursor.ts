import type { Point } from '@taperpaint/core/camera';
import type { TextLayout, TextLine } from './textLayout';

/** Where the caret is. The place where a line wraps is the end of one line and the start of the next. */
export type Cursor = {
  focus: number;
  /** At such a place, the caret stands at the end of the upper line. */
  upstream?: boolean;
  /** Where moves up and down through shorter lines come back to. */
  preferredX?: number;
};

type Box = { x: number; y: number; width: number; height: number };
type Layout = Pick<TextLayout, 'lines' | 'space'>;

/** The place between two characters nearest to `point`, on the first or last line for one above or below the text. */
export function cursorAt({ lines }: Layout, { x, y }: Point): Cursor {
  const [first] = lines;
  const index = Math.floor((y - first!.y) / first!.height);
  const line = lines[Math.max(0, Math.min(lines.length - 1, index))]!;
  const past = line.stops.findIndex((stop, at) => {
    const next = line.stops[at + 1];
    return !next || x - line.x < (stop.x + next.x) / 2;
  });
  const focus = line.stops[past]!.offset;
  return { focus, upstream: focus === line.end };
}

/** Where the caret stands: its x, and the top and the height of its line. */
export function caretPlace(layout: Layout, { focus, upstream }: Cursor): Omit<Box, 'width'> {
  const line = layout.lines[lineIndex(layout.lines, focus, upstream)]!;
  return { x: advanceTo(line, focus), y: line.y, height: line.height };
}

/** The boxes behind the text from `anchor` to `focus`, one per line; a line break in it shows as wide as a space. */
export function selectionBoxes(layout: Layout, anchor: number, focus: number): Box[] {
  const [from, to] = [Math.min(anchor, focus), Math.max(anchor, focus)];
  const { lines, space } = layout;
  return lines.flatMap((line, index) => {
    if (from === to || line.start >= to || line.end < from) {
      return [];
    }

    const x = advanceTo(line, from);
    const breaks = to > line.end && (lines[index + 1]?.start ?? 0) > line.end;
    const width = advanceTo(line, to) - x + (breaks ? space : 0);
    return width > 0 ? [{ x, y: line.y, width, height: line.height }] : [];
  });
}

/** The cursor a line above or below, or at the start or end of the text where there is none. */
export function verticalCursor(layout: Layout, cursor: Cursor, direction: -1 | 1): Cursor {
  const { lines } = layout;
  const index = lineIndex(lines, cursor.focus, cursor.upstream);
  const preferredX = cursor.preferredX ?? advanceTo(lines[index]!, cursor.focus);
  const target = lines[index + direction];
  return target
    ? { ...cursorAt(layout, { x: preferredX, y: target.y + target.height / 2 }), preferredX }
    : { focus: direction < 0 ? 0 : lines.at(-1)!.end, preferredX };
}

/** The start or the end of the line the cursor is on. */
export function lineBoundary({ lines }: Layout, cursor: Cursor, end: boolean): Cursor {
  const line = lines[lineIndex(lines, cursor.focus, cursor.upstream)]!;
  return { focus: end ? line.end : line.start, upstream: end };
}

const words = new Intl.Segmenter(undefined, { granularity: 'word' });
const clusters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** The word, or what stands between two, at `offset`. */
export function wordAt(text: string, offset: number): { anchor: number; focus: number } {
  const part = words.segment(text).containing(Math.min(text.length - 1, offset));
  return part ? { anchor: part.index, focus: part.index + part.segment.length } : { anchor: 0, focus: 0 };
}

/** The offset one character on, or with `word` past the next word. */
export function adjacentOffset(text: string, offset: number, forward: boolean, word: boolean): number {
  const segments = (word ? words : clusters).segment(text);
  let at = offset;
  let part = segments.containing(forward ? at : at - 1);
  while (part) {
    at = forward ? part.index + part.segment.length : part.index;
    if (!word || part.isWordLike) {
      break;
    }

    part = segments.containing(forward ? at : at - 1);
  }

  return at;
}

function lineIndex(lines: readonly TextLine[], offset: number, upstream = false): number {
  const index = lines.findIndex((line) => line.end >= offset);
  if (index < 0) {
    return lines.length - 1;
  }

  return !upstream && lines[index + 1]?.start === offset ? index + 1 : index;
}

function advanceTo(line: TextLine, offset: number): number {
  return line.x + (line.stops.findLast((stop) => stop.offset <= offset) ?? line.stops[0]!).x;
}
