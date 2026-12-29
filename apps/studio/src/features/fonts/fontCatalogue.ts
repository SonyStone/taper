import { z } from 'zod';

/** A family of the free catalogue, as its list names it. */
export type CatalogueEntry = {
  id: string;
  name: string;
  kind: FontKind;
  weights: readonly number[];
  /** It has upright letters, and italics drawn as such. */
  upright: boolean;
  italic: boolean;
  /** The alphabets it has, such as `cyrillic`. */
  alphabets: readonly string[];
};

export const fontKinds = ['sans-serif', 'serif', 'display', 'handwriting', 'monospace'] as const;
export type FontKind = (typeof fontKinds)[number];

/** What it takes to download a family of the catalogue, which has its letters in files by alphabet. */
export type CatalogueFont = {
  id: string;
  name: string;
  weights: readonly number[];
  upright: boolean;
  italic: boolean;
  /** Where its files are; see {@link partUrl}. */
  base: string;
  parts: readonly FontPart[];
};

/** One of the files of a family: which code points it has, as first and last ones. */
export type FontPart = { name: string; ranges: readonly (readonly [number, number])[] };

/** Reads the list of the free catalogue, Google Fonts as Fontsource serves them. Rejects when it cannot be reached. */
export async function readCatalogue(get: Get): Promise<CatalogueEntry[]> {
  const entries = z.array(entrySchema).parse(await (await get(`${api}`)).json());
  return entries.flatMap(({ id, family, category, weights, styles, subsets, type }): CatalogueEntry[] => {
    const kind = fontKinds.find((kind) => kind === category);
    // Icons, colored emoji and files whose origin the catalogue does not vouch for are no fonts to write with.
    return type === 'google' && kind && weights.length && !/color-emoji|adobe-blank/.test(id)
      ? [{
          id, name: family, kind, weights, upright: styles.includes('normal'), italic: styles.includes('italic'),
          alphabets: subsets.filter((name) => name !== 'extra')
        }]
      : [];
  });
}

/** Reads where the files of family `id` are and what is in them. Rejects when it cannot be reached. */
export async function readCatalogueFont(id: string, get: Get): Promise<CatalogueFont> {
  const { family, weights, styles, unicodeRange, variants } = fontSchema.parse(await (await get(`${api}/${id}`)).json());
  const [weight] = Object.keys(variants);
  const [style] = Object.keys(variants[weight!] ?? {});
  const files = variants[weight!]?.[style!] ?? {};
  let parts = Object.entries(unicodeRange).map(([name, ranges]): FontPart => ({ name: name.replace(/[[\]]/g, ''), ranges: rangesOf(ranges) }));
  // An emoji is often made of several code points, which only the whole font can join.
  if (files[wholeEmoji]) {
    parts = [{ name: wholeEmoji, ranges: parts.flatMap(({ ranges }) => ranges) }];
  }

  const [first] = parts;
  const url = first && files[first.name]?.url.ttf;
  const suffix = first && fileName(first, Number(weight), style === 'italic');
  if (!url || !suffix || !url.endsWith(suffix)) {
    throw new Error(`The catalogue has no usable files of ${family}.`);
  }

  // Its Latin letters come first: they give the lines their height.
  parts.sort((a, b) => Number(b.name === 'latin') - Number(a.name === 'latin'));
  return {
    id, name: family, weights, upright: styles.includes('normal'), italic: styles.includes('italic'),
    base: url.slice(0, -suffix.length), parts
  };
}

export function partUrl(font: CatalogueFont, part: FontPart, cut: { weight: number; italic: boolean }): string {
  return font.base + fileName(part, cut.weight, cut.italic);
}

/** The parts that come with a family; those that are only numbered, thousands of Chinese characters, come as they are needed. */
export function mainParts({ parts }: CatalogueFont): readonly FontPart[] {
  const named = parts.filter(({ name }) => !/^\d+$/.test(name));
  return named.length ? named : parts.slice(0, 1);
}

export function hasLetter({ ranges }: FontPart, code: number): boolean {
  return ranges.some(([first, last]) => code >= first && code <= last);
}

/** A small file with the Latin letters of a family, to show its name in; undefined for one without them. */
export function sampleUrl({ id, weights, upright, alphabets }: CatalogueEntry): string | undefined {
  if (!alphabets.includes('latin')) {
    return undefined;
  }

  const weight = weights.includes(400) ? 400 : weights[0]!;
  return `${files}/${id}@latest/latin-${weight}-${upright ? 'normal' : 'italic'}.woff2`;
}

/** Fetches a file; rejects for a failed answer too. */
export type Get = (url: string) => Promise<Response>;

const api = 'https://api.fontsource.org/v1/fonts';
const files = 'https://cdn.jsdelivr.net/fontsource/fonts';
const wholeEmoji = 'emoji';

function fileName({ name }: FontPart, weight: number, italic: boolean): string {
  return `${name}-${weight}-${italic ? 'italic' : 'normal'}.ttf`;
}

/** Reads a CSS `unicode-range`, such as `U+0-FF,U+131`. */
function rangesOf(css: string): [number, number][] {
  return css.split(',').map((range) => {
    const [first, last = first] = range.trim().replace(/^u\+/i, '').split('-');
    const ends = [parseInt(first!, 16), parseInt(last!, 16)] as [number, number];
    if (ends.some(Number.isNaN)) {
      throw new Error(`The catalogue names no code points with ${range}.`);
    }

    return ends;
  });
}

const entrySchema = z.object({
  id: z.string(), family: z.string(), subsets: z.array(z.string()), weights: z.array(z.number()), styles: z.array(z.string()),
  category: z.string(), type: z.string()
});
const fontSchema = z.object({
  family: z.string(), weights: z.array(z.number()).min(1), styles: z.array(z.string()),
  unicodeRange: z.record(z.string(), z.string()),
  variants: z.record(z.string(), z.record(z.string(), z.record(z.string(), z.object({ url: z.object({ ttf: z.string().optional() }) }))))
});
