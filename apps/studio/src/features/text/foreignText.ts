import { builtInFonts, fontLabel, type FontChoice, type Fonts } from '../fonts';
import { fontsOf, layoutText, type TextLayout, type TextSource } from './textLayout';

/** Sets text that another program made, in its fonts where they can be had. */
export function createForeignText(fonts: Pick<Fonts, 'load' | 'letters' | 'typeface' | 'known'>) {
  /** The answers of {@link fontFor}, by the names that were asked for. */
  const found = new Map<string, Promise<{ font: string; lacks?: string }>>();
  return { fontFor, set };

  /**
   * The font for text whose style names `families`, the first of them that is here or in the free catalogue. Where there is
   * none it is one like it that comes with the editor, and `lacks` is the name of the first.
   */
  function fontFor(families: readonly string[], look: Omit<FontChoice, 'font'>): Promise<{ font: string; lacks?: string }> {
    const key = JSON.stringify([families, look]);
    let answer = found.get(key);
    if (!answer) {
      answer = find(families, look);
      found.set(key, answer);
    }

    return answer;
  }

  async function find(families: readonly string[], look: Omit<FontChoice, 'font'>): Promise<{ font: string; lacks?: string }> {
    await fonts.known();
    let lacks: string | undefined;
    for (const family of families) {
      const generic = generics[family.toLowerCase()];
      const builtIn = Object.entries(builtInFonts).find(([, { postScript }]) => postScript === family.replaceAll(' ', ''))?.[0];
      const font = generic ?? builtIn ?? family;
      // Without a network there is no catalogue, and the next one may do.
      if (await fonts.load({ ...look, font }).catch(() => false)) {
        return { font, ...(lacks !== undefined && { lacks }) };
      }

      lacks ??= family;
    }

    const font = /mono|courier|consol|menlo|typewriter/i.test(lacks ?? '') ? 'mono' : /times|serif|georgia|garamond|roman|palatino|cambria/i.test(lacks ?? '') && !/sans/i.test(lacks ?? '') ? 'serif' : 'sans';
    await fonts.load({ ...look, font });
    return { font, ...(lacks !== undefined && { lacks }) };
  }

  /** Lays `source` out, whose fonts {@link fontFor} brought. Letters they lack come from free ones where those can be had. */
  async function set(source: TextSource): Promise<TextLayout> {
    for (const choice of fontsOf(source)) {
      if (!(await fonts.load(choice))) {
        throw new Error(`The font ${fontLabel(choice.font)} is not here.`);
      }
    }

    let layout = layoutText(source, fonts.typeface);
    for (const { choice, letters } of layout.missing) {
      if (await fonts.letters(choice, letters, source.text).catch(() => false)) {
        layout = layoutText(source, fonts.typeface);
      }
    }

    return layout;
  }
}

export type ForeignText = ReturnType<typeof createForeignText>;

/** Families that style sheets name by their kind, as the fonts that come with the editor. */
const generics: Record<string, string> = {
  'sans-serif': 'sans', 'system-ui': 'sans', 'ui-sans-serif': 'sans', serif: 'serif', 'ui-serif': 'serif', monospace: 'mono', 'ui-monospace': 'mono'
};
