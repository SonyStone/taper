import type { Paint } from '@taperpaint/core/vectorPaint';
import type { TextSpan } from '@taperpaint/core/vectorShapes';

/** What a stretch of text has of its own, in place of the look of the whole; see `TextSpan`. */
export type SpanStyle = Omit<TextSpan, 'start' | 'end'>;
/** What the whole text has for each of those; a gradient is only for all of it. */
export type WholeStyle = Required<Omit<SpanStyle, 'fill'>> & { fill: Paint | null };
/** A stretch of text, from one offset up to another. */
export type TextRange = { start: number; end: number };

/** What the character at `offset` has of its own. */
export function styleAt(spans: readonly TextSpan[] | undefined, offset: number): SpanStyle {
  const span = spans?.find(({ start, end }) => offset >= start && offset < end);
  return span ? ownStyle(span) : {};
}

/**
 * `spans` with `patch` for the characters in `range`. What comes out as in the whole text, whose look is `whole`, is no
 * longer a difference.
 */
export function styleSpans(
  spans: readonly TextSpan[] | undefined, range: TextRange, patch: SpanStyle, whole: WholeStyle
): TextSpan[] {
  const pieces = split(spans ?? [], range).map(({ start, end, ...style }) => (
    start >= range.start && end <= range.end ? { start, end, ...style, ...patch } : { start, end, ...style }
  ));
  return joined(pieces.map(({ start, end, ...style }) => ({ start, end, ...differences(style, whole) })));
}

/** What of `style` is not as in the whole text. */
export function differences(style: SpanStyle, whole: WholeStyle): SpanStyle {
  return Object.fromEntries(Object.entries(style).filter(([key, value]) => value !== undefined && value !== whole[key as keyof SpanStyle]));
}

/** `spans` without what `keys` name, for a whole text that got those anew. */
export function clearSpans(spans: readonly TextSpan[] | undefined, keys: readonly (keyof SpanStyle)[]): TextSpan[] {
  return joined((spans ?? []).map((span) => {
    const next = { ...span };
    keys.forEach((key) => delete next[key]);
    return next;
  }));
}

/** An edit of a text: what `replaced` held gave way to `inserted` characters. */
export type TextEdit = { replaced: TextRange; inserted: number };

/**
 * What was done to `before`, to turn it into `after` and leave the caret at `caret`, whose text up to there may have
 * been typed. `from` is where the selection started before.
 */
export function editBetween(before: string, after: string, from: number, caret: number): TextEdit {
  const end = before.length - (after.length - caret);
  let start = 0;
  const most = Math.min(from, caret, end);
  while (start < most && before[start] === after[start]) {
    start++;
  }

  return { replaced: { start, end }, inserted: caret - start };
}

/** `spans` after `edit`, whose new characters have `style`. */
export function editSpans(spans: readonly TextSpan[] | undefined, { replaced, inserted }: TextEdit, style: SpanStyle): TextSpan[] {
  const shift = inserted - (replaced.end - replaced.start);
  const pieces = split(spans ?? [], replaced);
  return joined([
    ...pieces.filter(({ end }) => end <= replaced.start),
    { start: replaced.start, end: replaced.start + inserted, ...style },
    ...pieces.filter(({ start }) => start >= replaced.end).map((span) => ({ ...span, start: span.start + shift, end: span.end + shift }))
  ]);
}

/** Where the characters of `range` are after `edit`; undefined once they are gone. */
export function editRange(range: TextRange, { replaced, inserted }: TextEdit): TextRange | undefined {
  const shift = inserted - (replaced.end - replaced.start);
  const start = range.start >= replaced.end ? range.start + shift : range.start < replaced.start ? range.start : replaced.start + inserted;
  const end = range.end >= replaced.end ? range.end + shift : Math.min(range.end, replaced.start);
  return end > start ? { start, end } : undefined;
}

/** The stretches of `text` that look alike, one after the other, those without a style of their own included. */
export function stretches(spans: readonly TextSpan[] | undefined, { start, end }: TextRange): (TextRange & { style: SpanStyle })[] {
  const found: (TextRange & { style: SpanStyle })[] = [];
  let at = start;
  for (const span of spans ?? []) {
    if (span.end <= at || span.start >= end) {
      continue;
    }

    if (span.start > at) {
      found.push({ start: at, end: span.start, style: {} });
    }

    at = Math.min(end, span.end);
    found.push({ start: Math.max(start, span.start), end: at, style: ownStyle(span) });
  }

  if (at < end) {
    found.push({ start: at, end, style: {} });
  }

  return found;
}

function ownStyle({ start: _, end: __, ...style }: TextSpan): SpanStyle {
  return style;
}

/** `spans` cut at both ends of `range`, and with a piece for each stretch in it that has none. */
function split(spans: readonly TextSpan[], range: TextRange): TextSpan[] {
  const pieces = spans.flatMap((span) => {
    const cuts = [span.start, ...[range.start, range.end].filter((cut) => cut > span.start && cut < span.end), span.end];
    return cuts.slice(1).map((end, index) => ({ ...span, start: cuts[index]!, end }));
  });
  const gaps = stretches(spans, range).filter(({ start }) => !spans.some((span) => start >= span.start && start < span.end));
  return [...pieces, ...gaps.map(({ start, end }) => ({ start, end }))].sort((a, b) => a.start - b.start);
}

/** `spans` without those that say nothing, neighbors that say the same made one. */
function joined(spans: readonly TextSpan[]): TextSpan[] {
  const result: TextSpan[] = [];
  for (const span of spans) {
    if (span.end <= span.start || !Object.values(ownStyle(span)).some((value) => value !== undefined)) {
      continue;
    }

    const last = result.at(-1);
    if (last?.end === span.start && same(ownStyle(last), ownStyle(span))) {
      result[result.length - 1] = { ...last, end: span.end };
    } else {
      result.push(span);
    }
  }

  return result;
}

function same(a: SpanStyle, b: SpanStyle): boolean {
  return ([...new Set([...Object.keys(a), ...Object.keys(b)])] as (keyof SpanStyle)[]).every((key) => a[key] === b[key]);
}
