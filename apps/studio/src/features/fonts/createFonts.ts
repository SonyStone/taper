import { errorMessage } from '@taperpaint/solid-gpu/errors';
import { createSignal, onCleanup } from 'solid-js';
import { engineError, type PaintError } from '../../shared/errors';
import monoBold from './files/BoardMono-Bold.ttf?url';
import mono from './files/BoardMono-Regular.ttf?url';
import serifBold from './files/BoardSerif-Bold.ttf?url';
import serif from './files/BoardSerif-Regular.ttf?url';
import sansBold from './files/Inter-Bold.ttf?url';
import sans from './files/Inter-Regular.ttf?url';
import {
  hasLetter, mainParts, partUrl, readCatalogue, readCatalogueFont, type CatalogueEntry, type CatalogueFont, type FontKind, type FontPart
} from './fontCatalogue';
import { openFontStorage, type StoredFace, type StoredFamily } from './fontStorage';
import { spareFontsFor } from './scripts';
import { loadShaper, type Face, type FileFace, type Shaper } from './shaper';
import type { Typeface } from './typeface';

/** Which font text is in. `font` is a key of {@link builtInFonts}, or the name of a family. */
export type FontChoice = { font: string; bold?: boolean | undefined; weight?: number | undefined; italic?: boolean | undefined };

/** A family that text can be written in right away. */
export type DeviceFont = {
  name: string;
  source: 'built-in' | StoredFamily['source'];
  /** The weights there are, light to heavy; the ends of a range for a font that has all between them. */
  weights: readonly number[];
};

/**
 * The fonts text is written in. Three come with the editor; others are files of the user, fonts of the computer, or
 * families of a free catalogue, and stay on this device once they were chosen. Letters that a font lacks come from
 * free ones, downloaded when they are first needed. Must be created within a Solid owner.
 */
export function createFonts(options: {
  onError: (error: PaintError) => void;
  /** Database name; tests use their own. Default `paint-fonts`. */
  storage?: string;
  /** Default the browser's. */
  fetch?: typeof fetch;
}) {
  const storage = openFontStorage(options.storage ?? 'paint-fonts', (cause) =>
    options.onError(engineError('failed', `Fonts cannot be kept on this device: ${errorMessage(cause)}`, cause)));
  onCleanup(() => void storage.close());

  /** The families kept here, by name. */
  const families = new Map<string, StoredFamily>();
  const [device, setDevice] = createSignal<readonly DeviceFont[]>(builtInFamilies);
  const [catalogue, setCatalogue] = createSignal<readonly CatalogueEntry[]>();
  /** Fonts of the computer that were not chosen yet, once the user let us see them. */
  const [computer, setComputer] = createSignal<ReadonlyMap<string, LocalFont[]>>();
  /** Counts what {@link typeface} answers anew. */
  const [version, setVersion] = createSignal(0);
  /** Opened faces, by {@link faceKey}. */
  const faces = new Map<string, Face>();
  /** Where the files of catalogue fonts are, by ID. */
  const details = new Map<string, CatalogueFont>();
  /** Cuts of catalogue families whose main files are all open. */
  const complete = new Set<string>();
  /** Opened fonts that stand in for others, those for bold text apart. */
  const spares = { regular: new Set<Face>(), bold: new Set<Face>() };
  /** Work under way, which another request for the same thing waits for. */
  const pending = new Map<string, Promise<unknown>>();
  let shaper: Shaper | undefined;
  const seesComputer = typeof window !== 'undefined' && 'queryLocalFonts' in window;
  let knowing: Promise<void> | undefined;
  /** Reads which families are here, the first time it is asked for. */
  const known = () => (knowing ??= refresh());

  return {
    /** The families that are here, the built-in ones first, then by name. */
    device,
    /** The families that can be downloaded; undefined until {@link browse} has read them. */
    catalogue,
    /** The names of the computer's fonts, once {@link askComputer} was allowed to see them. */
    computer: () => {
      const all = computer();
      return all && [...all.keys()];
    },
    /** Whether this browser can show the fonts of the computer. */
    seesComputer,
    typeface,
    load,
    letters,
    /** Reads the families that earlier visits left, for `device` to have them. Everything else does that by itself. */
    known,
    /** Reads the catalogue, as it was last time until it arrives. Rejects when there is none. */
    browse: () => once('list', async () => {
      const last = await storage.readList();
      if (last) {
        setCatalogue(last);
      }

      try {
        const list = await readCatalogue(get);
        setCatalogue(list);
        void storage.putList(list);
      } catch (cause) {
        if (!last) {
          throw cause;
        }
      }
    }),
    named,
    /** Asks the browser for the fonts of the computer, which it does the user the first time. Rejects when it is refused. */
    askComputer,
    seeGranted,
    /** Keeps the fonts in `files` and returns the names of their families. Rejects for one that is no font. */
    async add(files: readonly File[]): Promise<string[]> {
      await known();
      const names = new Set<string>();
      for (const file of files) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let found: FileFace[];
        try {
          found = (await open()).read(bytes);
        } catch (cause) {
          throw new Error(`${file.name} cannot be used. ${errorMessage(cause)}`, { cause });
        }

        const id = await keepFile(bytes);
        for (const family of new Set(found.map(({ family }) => family))) {
          await keepFaces(family, 'file', found.filter((face) => face.family === family).map((face) => stored(face, id)));
          names.add(family);
        }
      }

      return [...names];
    },
    /** Forgets a family. Text in it stays as it is, and needs the font again only to be changed. */
    async remove(name: string) {
      const family = families.get(name);
      if (!family) {
        return;
      }

      families.delete(name);
      const others = new Set([...families.values()].flatMap(filesOf));
      const files = filesOf(family).filter((file) => !others.has(file));
      for (const key of [...faces.keys()]) {
        if (files.some((file) => key.startsWith(file))) {
          faces.delete(key);
        }
      }

      if (family.source === 'catalogue') {
        [...complete].filter((cut) => cut.startsWith(`${family.font.id}/`)).forEach((cut) => complete.delete(cut));
      }

      show();
      await storage.removeFamily(name, files);
    },
    /** A file, or its address, to show the name of a family of this device in; undefined where there is none. */
    async sample(name: string): Promise<Uint8Array<ArrayBuffer> | string | undefined> {
      const own = builtInFonts[name as BuiltInFont];
      if (own) {
        return own.regular;
      }

      const family = families.get(name);
      if (family?.source !== 'catalogue') {
        return family && storage.readFile(pick(family.faces, plain(false)).file);
      }

      const { font } = family;
      for (const weight of font.weights) {
        const bytes = await storage.readFile(partUrl(font, mainParts(font)[0]!, { weight, italic: !font.upright }));
        if (bytes) {
          return bytes;
        }
      }

      return undefined;
    }
  };

  /**
   * The font of `choice` as far as it is here, at once; undefined until {@link load} has brought it. Where the family
   * lacks the weight it is the nearest one, and where it has no italics they are leaning letters.
   */
  function typeface(choice: FontChoice): Typeface | undefined {
    version();
    const cut = cutOf(choice);
    const heavy = cut.weight >= 600;
    const base = faces.get(heavy ? builtInFonts.sans.bold : builtInFonts.sans.regular);
    if (!base) {
      return undefined;
    }

    const standIns = [base, ...spares[heavy ? 'bold' : 'regular']];
    const own = builtInFonts[choice.font as BuiltInFont];
    const more = details.get(own ? own.more : '');
    if (own) {
      const face = faces.get(heavy ? own.bold : own.regular);
      return face && {
        faces: [face, ...(more ? openParts(more, plain(heavy)) : [])], spares: standIns, leans: cut.italic,
        postScript: `${own.postScript}-${heavy ? 'Bold' : 'Regular'}`,
        awaits: (code) => !!more && awaited(more, plain(heavy), code)
      };
    }

    const family = families.get(choice.font);
    if (!family) {
      return undefined;
    }

    if (family.source !== 'catalogue') {
      const from = pick(family.faces, cut);
      const face = faces.get(faceKey(from, cut.weight));
      return face && {
        faces: [face], spares: standIns, leans: cut.italic && !from.italic, postScript: face.postScript, awaits: () => false
      };
    }

    const near = nearest(family.font, cut);
    const parts = openParts(family.font, near);
    return complete.has(cutKey(family.font, near))
      ? {
          faces: parts, spares: standIns, leans: cut.italic && !near.italic, postScript: parts[0]!.postScript,
          awaits: (code) => awaited(family.font, near, code)
        }
      : undefined;
  }

  /**
   * Brings the font of `choice`, so that {@link typeface} has it: from this device, from the computer once its fonts were
   * shown, or from the catalogue. Resolves false for a font that none of them has, and rejects when it cannot be read.
   */
  async function load(choice: FontChoice): Promise<boolean> {
    await known();
    if (typeface(choice)) {
      return true;
    }

    const cut = cutOf(choice);
    // Those that come with the editor come all at once, so that changing between them never waits.
    const base = Promise.all(Object.values(builtInFonts).flatMap(({ regular, bold }) => [regular, bold]).map((url) => openUrl(url)));
    if (builtInFonts[choice.font as BuiltInFont]) {
      await base;
    } else {
      const family = families.get(choice.font) ?? (await obtain(choice.font));
      if (!family) {
        return false;
      }

      if (family.source === 'catalogue') {
        const near = nearest(family.font, cut);
        await Promise.all([base, ...mainParts(family.font).map((part) => openUrl(partUrl(family.font, part, near), true))]);
        complete.add(cutKey(family.font, near));
      } else {
        await Promise.all([base, openStored(pick(family.faces, cut), cut.weight)]);
      }
    }

    setVersion((version) => version + 1);
    return true;
  }

  /**
   * Brings the letters `missing` in the font of `choice`, from other files of the family or from a free font that has
   * them. `text` is what they stand in. Resolves whether text set anew would look different, and rejects when the
   * catalogue cannot be reached.
   */
  async function letters(choice: FontChoice, missing: readonly string[], text: string): Promise<boolean> {
    const cut = cutOf(choice);
    const heavy = cut.weight >= 600;
    const own = builtInFonts[choice.font as BuiltInFont];
    const family = families.get(choice.font);
    const font = own ? await fontOf(own.more) : family?.source === 'catalogue' ? family.font : undefined;
    let found = false;
    for (const segment of new Set(missing)) {
      const code = segment.normalize('NFC').codePointAt(0)!;
      if (font && (await bring(font, own ? plain(heavy) : nearest(font, cut), code))) {
        found = true;
        continue;
      }

      const standIns = spares[heavy ? 'bold' : 'regular'];
      if ([...standIns].some((face) => face.has(code))) {
        continue;
      }

      for (const id of spareFontsFor(segment, text, navigator.languages)) {
        const spare = await fontOf(id);
        const face = await bring(spare, nearest(spare, plain(heavy)), code);
        if (face) {
          standIns.add(face);
          found = true;
          break;
        }
      }
    }

    if (found) {
      setVersion((version) => version + 1);
    }

    return found;
  }

  async function askComputer() {
    const found = new Map<string, LocalFont[]>();
    for (const font of await (window as unknown as { queryLocalFonts: () => Promise<LocalFont[]> }).queryLocalFonts()) {
      // Fonts the system keeps to itself start with a dot.
      if (!font.family.startsWith('.')) {
        found.set(font.family, [...(found.get(font.family) ?? []), font]);
      }
    }

    setComputer(found);
  }

  /** Reads the fonts of the computer without a question, where the user let the browser show them before. */
  async function seeGranted() {
    if (seesComputer && !computer() && (await navigator.permissions.query({ name: 'local-fonts' as PermissionName })).state === 'granted') {
      await askComputer();
    }
  }

  /**
   * The font that another program calls `postScript`, such as `PlayfairDisplay-BoldItalic`: one of this device, of the
   * computer once its fonts were shown, or of the catalogue. Undefined where none of them has it; rejects when it would
   * take a catalogue that cannot be reached.
   */
  async function named(postScript: string): Promise<FontChoice | undefined> {
    await known();
    for (const [name, family] of families) {
      const face = family.source === 'catalogue' ? undefined : family.faces.find((face) => face.postScript === postScript);
      if (face) {
        return { font: name, weight: within(face.weight, 400), italic: face.italic };
      }
    }

    const { family, weight, italic } = partsOfName(postScript);
    const builtIn = Object.entries(builtInFonts).find(([, own]) => own.postScript === family)?.[0];
    if (builtIn && !families.has(builtIn)) {
      return { font: builtIn, weight, italic };
    }

    const here = [...families.keys()].find((name) => name.replaceAll(' ', '') === family);
    if (here !== undefined) {
      return { font: here, weight, italic };
    }

    await seeGranted();
    for (const [name, fonts] of computer() ?? []) {
      const local = fonts.find((font) => font.postscriptName === postScript);
      if (local) {
        const style = styleOf(local.style.replaceAll(' ', ''));
        return { font: name, weight: style.weight, italic: style.italic };
      }
    }

    const list = catalogue() ?? (await storage.readList()) ?? (await readCatalogue(get));
    const entry = list.find(({ name }) => name.replaceAll(' ', '') === family);
    return entry && { font: entry.name, weight, italic };
  }

  /** Opens the part of `font` that has `code`, if any does; undefined where it turns out to lack the letter. */
  async function bring(font: CatalogueFont, cut: Cut, code: number): Promise<Face | undefined> {
    for (const part of font.parts.filter((part) => hasLetter(part, code))) {
      const face = await openUrl(partUrl(font, part, cut), true);
      if (face.has(code)) {
        return face;
      }
    }

    return undefined;
  }

  /** Makes a family of `name` one of this device, from the computer's fonts or the catalogue. */
  async function obtain(name: string): Promise<StoredFamily | undefined> {
    const local = computer()?.get(name);
    if (local) {
      const names = new Set(local.map(({ postscriptName }) => postscriptName));
      const read = new Set<string>();
      for (const font of local) {
        const bytes = new Uint8Array(await (await font.blob()).arrayBuffer());
        const id = await digest(bytes);
        if (read.has(id)) {
          continue;
        }

        read.add(id);
        const found = (await open()).read(bytes);
        const named = found.filter(({ postScript }) => names.has(postScript));
        await storage.putFile(id, bytes);
        // A variable font is listed once for every name it goes by, none of which need be that of its file.
        await keepFaces(name, 'computer', (named.length ? named : found).map((face) => stored(face, id)));
      }

      return families.get(name);
    }

    let list = catalogue() ?? (await storage.readList());
    if (!list) {
      list = await readCatalogue(get);
      void storage.putList(list);
    }

    const entry = list.find((entry) => entry.name === name);
    if (!entry) {
      return undefined;
    }

    const family: StoredFamily = { name, source: 'catalogue', font: await fontOf(entry.id) };
    await keep(family);
    return family;
  }

  async function refresh() {
    try {
      for (const family of await storage.families()) {
        families.set(family.name, family);
      }
    } catch (cause) {
      options.onError(engineError('failed', `The fonts of this device could not be read: ${errorMessage(cause)}`, cause));
    }

    show();
  }

  /** Publishes `families`. */
  function show() {
    setDevice([
      ...builtInFamilies,
      ...[...families.values()].map((family): DeviceFont => ({
        name: family.name, source: family.source,
        weights: family.source === 'catalogue' ? family.font.weights : weightsOf(family.faces)
      })).sort((a, b) => a.name.localeCompare(b.name))
    ]);
    setVersion((version) => version + 1);
  }

  async function keep(family: StoredFamily) {
    families.set(family.name, family);
    show();
    await storage.putFamily(family);
  }

  /** Adds faces to a family, in place of those of the same weight and slant. A file of the user counts more than the catalogue. */
  async function keepFaces(name: string, source: 'file' | 'computer', added: StoredFace[]) {
    const before = families.get(name);
    const others = before && before.source !== 'catalogue'
      ? before.faces.filter((old) => !added.some((face) => face.italic === old.italic && String(face.weight) === String(old.weight)))
      : [];
    await keep({ name, source, faces: [...others, ...added] });
  }

  async function keepFile(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
    const id = await digest(bytes);
    await storage.putFile(id, bytes);
    return id;
  }

  function fontOf(id: string): Promise<CatalogueFont> {
    return once(`font/${id}`, async () => {
      let font = details.get(id) ?? (await storage.readFont(id));
      if (!font) {
        font = await readCatalogueFont(id, get);
        void storage.putFont(font);
      }

      details.set(id, font);
      return font;
    });
  }

  function openParts(font: CatalogueFont, cut: Cut): Face[] {
    return font.parts.flatMap((part) => faces.get(partUrl(font, part, cut)) ?? []);
  }

  function awaited(font: CatalogueFont, cut: Cut, code: number): boolean {
    return font.parts.some((part) => hasLetter(part, code) && !faces.has(partUrl(font, part, cut)));
  }

  /** Opens the face at `url`, which stays on this device with `kept`. */
  function openUrl(url: string, kept = false): Promise<Face> {
    return once(url, async () => {
      let face = faces.get(url);
      if (!face) {
        let bytes = kept ? await storage.readFile(url) : undefined;
        if (!bytes) {
          bytes = new Uint8Array(await (await get(url)).arrayBuffer());
          if (kept) {
            await storage.putFile(url, bytes);
          }
        }

        face = (await open()).open(bytes);
        faces.set(url, face);
      }

      return face;
    });
  }

  function openStored(from: StoredFace, weight: number): Promise<Face> {
    const key = faceKey(from, weight);
    return once(key, async () => {
      let face = faces.get(key);
      if (!face) {
        const bytes = await storage.readFile(from.file);
        if (!bytes) {
          throw new Error('Its file is no longer on this device. Add it again.');
        }

        face = (await open()).open(bytes, { index: from.index, weight: within(from.weight, weight) });
        faces.set(key, face);
      }

      return face;
    });
  }

  async function open(): Promise<Shaper> {
    return (shaper ??= await once('shaper', loadShaper));
  }

  /** Runs `work` unless the same is under way, and shares its outcome. */
  function once<T>(key: string, work: () => Promise<T>): Promise<T> {
    let running = pending.get(key) as Promise<T> | undefined;
    if (!running) {
      running = work().finally(() => pending.delete(key));
      pending.set(key, running);
    }

    return running;
  }

  async function get(url: string): Promise<Response> {
    const response = await (options.fetch ?? fetch)(url);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    return response;
  }
}

/** The fonts of the editor; see {@link createFonts}. */
export type Fonts = ReturnType<typeof createFonts>;

type BuiltInFont = 'sans' | 'serif' | 'mono';

/** What comes with the editor: Latin and Cyrillic letters, and under `more` the ID of the family that has the others. */
export const builtInFonts: Record<BuiltInFont, {
  label: string; kind: FontKind; regular: string; bold: string; more: string;
  /** What other programs call the family it was made from. */
  postScript: string;
}> = {
  sans: { label: 'Sans', kind: 'sans-serif', regular: sans, bold: sansBold, more: 'inter', postScript: 'Inter' },
  serif: { label: 'Serif', kind: 'serif', regular: serif, bold: serifBold, more: 'lora', postScript: 'Lora' },
  mono: { label: 'Mono', kind: 'monospace', regular: mono, bold: monoBold, more: 'jetbrains-mono', postScript: 'JetBrainsMono' }
};

/** What a font is called in the editor. */
export function fontLabel(name: string): string {
  return builtInFonts[name as BuiltInFont]?.label ?? name;
}

/** How heavy text in `choice` is. */
export function weightOf({ bold, weight }: Pick<FontChoice, 'bold' | 'weight'>): number {
  return weight ?? (bold ? 700 : 400);
}

const builtInFamilies: readonly DeviceFont[] = Object.keys(builtInFonts).map((name) => ({ name, source: 'built-in', weights: [400, 700] }));

/** What the browser tells of a font of the computer. */
type LocalFont = { family: string; style: string; postscriptName: string; blob: () => Promise<Blob> };

/** The family and the style that a PostScript name is made of, by the conventions fonts follow. */
function partsOfName(postScript: string): { family: string } & Cut {
  const [family, style = ''] = postScript.split('-');
  return { family: family!, ...styleOf(style) };
}

/** What a style without spaces, such as `SemiBoldItalic`, says. */
function styleOf(style: string): Cut {
  const weight = styleWeights.find(([names]) => names.test(style))?.[1] ?? 400;
  return { weight, italic: /italic|oblique/i.test(style) };
}

/** Longer names first, for the shorter ones are part of them. */
const styleWeights: readonly (readonly [RegExp, number])[] = [
  [/(?:extra|ultra)light/i, 200], [/(?:semi|demi)bold/i, 600], [/(?:extra|ultra)bold/i, 800], [/thin|hairline/i, 100], [/light/i, 300],
  [/medium/i, 500], [/bold/i, 700], [/black|heavy/i, 900]
];

/** One of the styles of a family. */
type Cut = { weight: number; italic: boolean };

function cutOf(choice: FontChoice): Cut {
  return { weight: weightOf(choice), italic: !!choice.italic };
}

function plain(heavy: boolean): Cut {
  return { weight: heavy ? 700 : 400, italic: false };
}

function cutKey({ id }: CatalogueFont, { weight, italic }: Cut): string {
  return `${id}/${weight}/${italic}`;
}

/** The cut of a catalogue font nearest to `cut`. */
function nearest({ weights, upright, italic }: CatalogueFont, cut: Cut): Cut {
  return { weight: nearestWeight(weights, cut.weight), italic: cut.italic ? italic : !upright };
}

/** The face for `cut` among those of a family. */
function pick(faces: readonly StoredFace[], cut: Cut): StoredFace {
  const slanted = faces.filter(({ italic }) => italic === cut.italic);
  const among = slanted.length ? slanted : faces;
  const weight = nearestWeight(among.map((face) => within(face.weight, cut.weight)), cut.weight);
  return among.find((face) => within(face.weight, cut.weight) === weight)!;
}

/** The weight CSS would take for `wanted`: up to medium for regular text, else lighter for light and heavier for heavy text first. */
export function nearestWeight(weights: readonly number[], wanted: number): number {
  const rank = (weight: number) => {
    const near = Math.abs(weight - wanted);
    if (wanted >= 400 && wanted <= 500) {
      return weight >= wanted && weight <= 500 ? near : weight < wanted ? 1000 + near : 2000 + near;
    }

    return (wanted < 400 ? weight <= wanted : weight >= wanted) ? near : 1000 + near;
  };
  return weights.reduce((best, weight) => (rank(weight) < rank(best) ? weight : best));
}

function within([least, most]: StoredFace['weight'], weight: number): number {
  return Math.max(least, Math.min(most, weight));
}

/** The weights to offer for `faces`: those of its files, and every hundred that a variable one reaches. */
function weightsOf(faces: readonly StoredFace[]): number[] {
  const weights = faces.flatMap(({ weight: [least, most] }) =>
    least === most ? [least] : [100, 200, 300, 400, 500, 600, 700, 800, 900].filter((weight) => weight >= least && weight <= most));
  return [...new Set(weights)].sort((a, b) => a - b);
}

function faceKey(face: StoredFace, weight: number): string {
  return `${face.file}#${face.index}@${within(face.weight, weight)}`;
}

/** What the files of a family start with. */
function filesOf(family: StoredFamily): string[] {
  return family.source === 'catalogue'
    ? family.font.parts.flatMap((part) => family.font.weights.flatMap((weight) => [false, true].map((italic) => partUrl(family.font, part, { weight, italic }))))
    : family.faces.map(({ file }) => file);
}

function stored({ index, weight, italic, postScript }: FileFace, file: string): StoredFace {
  return { file, index, weight, italic, postScript };
}

async function digest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
