/** The ISO 15924 tag of the script of a character, or undefined for one that any script uses, such as a digit. */
export function scriptOf(character: string): string | undefined {
  const code = character.codePointAt(0)!;
  let found = known.get(code);
  if (found === undefined) {
    found = scripts.find(({ letters }) => letters.test(character)) ?? null;
    known.set(code, found);
  }

  return found?.tag;
}

/** Whether a character is of a script written from right to left, which the text tool cannot set yet. */
export function runsLeft(character: string): boolean {
  return rightToLeft.test(character);
}

/**
 * The fonts of the free catalogue to look in for a character that the chosen font lacks, by ID and in order. Chinese
 * characters look different in each of the languages that share them: `text` they stand in tells which it is, or else
 * the reader's `languages`.
 */
export function spareFontsFor(character: string, text: string, languages: readonly string[]): readonly string[] {
  if (emoji.test(character)) {
    return ['noto-emoji', ...signs];
  }

  if (ideographs.test(character)) {
    return [ideographFont(text, languages)];
  }

  const script = scriptOf(character);
  return script ? [scripts.find(({ tag }) => tag === script)!.spare] : signs;
}

function ideographFont(text: string, languages: readonly string[]): string {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) {
    return 'noto-sans-jp';
  }

  if (/\p{Script=Hangul}/u.test(text)) {
    return 'noto-sans-kr';
  }

  for (const language of languages) {
    if (/^ja/i.test(language)) {
      return 'noto-sans-jp';
    }

    if (/^ko/i.test(language)) {
      return 'noto-sans-kr';
    }

    if (/^zh/i.test(language)) {
      return /hant|-tw|-hk|-mo/i.test(language) ? 'noto-sans-tc' : 'noto-sans-sc';
    }
  }

  return 'noto-sans-sc';
}

const script = (tag: string, name: string, spare = `noto-sans-${name.toLowerCase().replaceAll('_', '-')}`) =>
  ({ tag, letters: new RegExp(`\\p{Script=${name}}`, 'u'), spare });

/** The scripts text can be set in, each with a free font that has it. */
const scripts = [
  script('Latn', 'Latin', 'inter'), script('Cyrl', 'Cyrillic', 'inter'), script('Grek', 'Greek', 'inter'),
  script('Hani', 'Han', 'noto-sans-sc'), script('Hira', 'Hiragana', 'noto-sans-jp'), script('Kana', 'Katakana', 'noto-sans-jp'),
  script('Hang', 'Hangul', 'noto-sans-kr'), script('Thai', 'Thai'), script('Laoo', 'Lao'), script('Khmr', 'Khmer'),
  script('Mymr', 'Myanmar'), script('Tibt', 'Tibetan', 'noto-serif-tibetan'), script('Deva', 'Devanagari'),
  script('Beng', 'Bengali'), script('Gujr', 'Gujarati'), script('Guru', 'Gurmukhi'), script('Knda', 'Kannada'),
  script('Mlym', 'Malayalam'), script('Orya', 'Oriya'), script('Sinh', 'Sinhala'), script('Taml', 'Tamil'),
  script('Telu', 'Telugu'), script('Armn', 'Armenian'), script('Geor', 'Georgian'), script('Ethi', 'Ethiopic'),
  script('Cher', 'Cherokee'), script('Cans', 'Canadian_Aboriginal'), script('Java', 'Javanese'), script('Bali', 'Balinese'),
  script('Olck', 'Ol_Chiki'), script('Tfng', 'Tifinagh'), script('Vaii', 'Vai'), script('Yiii', 'Yi'), script('Osge', 'Osage'),
  script('Runr', 'Runic'), script('Goth', 'Gothic'), script('Ogam', 'Ogham'), script('Glag', 'Glagolitic'), script('Copt', 'Coptic'),
  script('Brai', 'Braille', 'noto-sans-symbols-2')
];
const known = new Map<number, (typeof scripts)[number] | null>();

/** Han characters, and the punctuation and wide forms that go with them. */
const ideographs = /[\p{Script=Han}　-〿＀-￯]/u;
const emoji = /\p{Emoji_Presentation}|\p{Extended_Pictographic}/u;
/** Arrows, shapes, mathematics and whatever else belongs to no script. */
const signs = ['noto-sans-symbols-2', 'noto-sans-symbols', 'noto-sans-math', 'inter', 'noto-sans'];
const rightToLeft =
  /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}\p{Script=Mandaic}\p{Script=Samaritan}\p{Script=Hanifi_Rohingya}]/u;
