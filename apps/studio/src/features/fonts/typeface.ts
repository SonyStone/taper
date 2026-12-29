import type { Face, LetterOutline, ShapedCluster } from './shaper';
import { runsLeft, scriptOf } from './scripts';

/** A font in one weight, upright or italic, with all that is at hand to set text in it. */
export type Typeface = {
  /** Its files, each with letters of its own; the first gives the lines their height. Never empty. */
  faces: readonly Face[];
  /** Fonts that stand in for the letters it lacks. */
  spares: readonly Face[];
  /** The name documents of other programs know it by. */
  postScript: string;
  /** It has no italics of its own, and gets them by leaning. */
  leans: boolean;
  /** Whether it has a letter for this code point that was not downloaded yet. */
  awaits: (code: number) => boolean;
};

/** Text of one line as it is set. */
export type SetText = {
  clusters: ShapedCluster[];
  /** The characters that show as an empty square, or in a font standing in for the chosen one until it is there. */
  missing: string[];
};

/** Sets `text`, which has no line breaks, in `typeface`. A tab is as wide as four spaces. */
export function setText(text: string, typeface: Typeface): SetText {
  const clusters: ShapedCluster[] = [];
  const missing: string[] = [];
  let run: { start: number; face: Face | undefined; script: string | undefined } = { start: 0, face: undefined, script: undefined };
  const all = [...typeface.faces, ...typeface.spares];
  const square = all.find((face) => face.has(missingLetter));
  const finish = (end: number) => {
    const { start, face, script } = run;
    if (end === start) {
      return;
    }

    if (face) {
      for (const cluster of face.shape(text.slice(start, end), script)) {
        clusters.push({ ...cluster, start: cluster.start + start, end: cluster.end + start, letters: cluster.letters.map(lean) });
      }

      return;
    }

    for (const { index, segment } of graphemes(text.slice(start, end))) {
      const [sign] = segment === '\t'
        ? [{ advance: 4 * widthOfSpace(typeface), letters: [] }]
        : (square?.shape(String.fromCodePoint(missingLetter), undefined) ?? [{ advance: 1, letters: [] }]);
      clusters.push({ ...sign!, start: start + index, end: start + index + segment.length });
    }
  };
  const lean = typeface.leans
    ? (letter: ShapedCluster['letters'][number]) => ({ ...letter, outline: leaning(letter.outline) })
    : (letter: ShapedCluster['letters'][number]) => letter;

  for (const { index, segment } of graphemes(text)) {
    const setting = segment !== '\t' && !runsLeft(segment);
    // A space or a sign between two words stays in the font of the first one, which knows the distances to both.
    const usual = setting ? (run.face && typeface.faces.includes(run.face) && covers(run.face, segment) ? run.face : all.find((face) => covers(face, segment))) : undefined;
    if (setting) {
      const code = segment.normalize('NFC').codePointAt(0)!;
      if (!usual || (!typeface.faces.includes(usual) && typeface.awaits(code))) {
        missing.push(segment);
      }
    }

    const script = scriptOf(segment);
    if (usual !== run.face || (script && run.script && script !== run.script)) {
      finish(index);
      run = { start: index, face: usual, script };
    } else {
      run.script ??= script;
    }
  }

  finish(text.length);
  return { clusters, missing };
}

/** How far a space moves what follows it, in ems. */
export function widthOfSpace({ faces, spares }: Typeface): number {
  const face = [...faces, ...spares].find((face) => face.has(32));
  return face?.shape(' ', undefined)[0]?.advance ?? 0.25;
}

/** What a reader takes for single characters, each of which the caret passes in one step. */
export function* graphemes(text: string): Iterable<{ index: number; segment: string }> {
  if (compound.test(text)) {
    yield* segmenter.segment(text);
    return;
  }

  for (let index = 0; index < text.length; index++) {
    yield { index, segment: text[index]! };
  }
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
/** Text that may have characters of several code units: marks, joiners, Hangul letters and what lies past U+FFFF. */
const compound = /[\p{Mark}‍ᄀ-ᇿꥠ-꥿ힰ-퟿\u{10000}-\u{10ffff}]/u;

/** Whether `face` has all of a character: as one letter, or as a letter and its marks. */
function covers(face: Face, segment: string): boolean {
  const has = (form: string) => Array.from(form).every((part) => face.has(part.codePointAt(0)!) || unseen.test(part));
  return segment.length === 1 && segment.charCodeAt(0) < 0xc0 ? has(segment) : has(segment.normalize('NFC')) || has(segment.normalize('NFD'));
}

/** Says how its neighbors join, and shows as nothing itself. */
const unseen = /\p{Default_Ignorable_Code_Point}/u;

/** □ */
const missingLetter = 0x25a1;

/** `outline` leaning over the baseline. */
function leaning(outline: LetterOutline): LetterOutline {
  let result = leaned.get(outline);
  if (!result) {
    result = outline.map((contour) => contour.map((value, index) => (index % 2 ? value : Math.round((value - lean * contour[index + 1]!) * 1e5) / 1e5)));
    leaned.set(outline, result);
  }

  return result;
}

/** How far it leans over an em, in ems. */
const lean = 0.2;
const leaned = new WeakMap<LetterOutline, LetterOutline>();
