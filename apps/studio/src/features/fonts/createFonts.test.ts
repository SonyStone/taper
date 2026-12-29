// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { createRoot } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createFonts, nearestWeight, type FontChoice, type Fonts } from './createFonts';
import { spareFontsFor } from './scripts';
import { circleFont, fontFile, serveFonts, stretchFont } from '../../shared/testing/testFonts';
import { setText } from './typeface';

let storage: string;
let owners: (() => void)[] = [];
beforeEach(() => {
  storage = `fonts-${crypto.randomUUID()}`;
});
afterEach(() => {
  owners.forEach((dispose) => dispose());
  owners = [];
});

it('writes in the fonts that come with it, without a word to the internet', async () => {
  const { fonts, asked } = open();
  expect(fonts.typeface({ font: 'serif' })).toBeUndefined();
  expect(await fonts.load({ font: 'serif' })).toBe(true);
  expect(text(fonts, { font: 'serif' }, 'Привет').missing).toEqual([]);
  // The others came along.
  expect(fonts.typeface({ font: 'mono', bold: true })).toBeDefined();
  expect(asked).toEqual([]);
});

it('keeps the fonts of a file on the device, and forgets them on request', async () => {
  const { fonts } = open();
  expect(await fonts.add([file('stretch.ttf', stretchFont), file('circle.otf', circleFont)])).toEqual(['Stretch', 'Circle']);

  const later = open().fonts;
  await later.known();
  expect(later.device().map(({ name }) => name)).toEqual(['sans', 'serif', 'mono', 'Circle', 'Stretch']);
  expect(later.device().at(-1)).toMatchObject({ source: 'file', weights: [100, 200, 300, 400, 500, 600, 700, 800, 900] });
  await later.load({ font: 'Stretch', weight: 500 });
  expect(text(later, { font: 'Stretch', weight: 500 }, 'A').clusters[0]!.advance).toBe(0.8);

  await later.remove('Stretch');
  expect(later.typeface({ font: 'Stretch', weight: 500 })).toBeUndefined();
  const last = open();
  await last.fonts.known();
  expect(last.fonts.device().map(({ name }) => name)).toEqual(['sans', 'serif', 'mono', 'Circle']);
  expect(await last.fonts.load({ font: 'Stretch' })).toBe(false);
});

it('says which file is no font, and keeps the others apart from it', async () => {
  const { fonts } = open();
  await expect(fonts.add([file('note.ttf', new Uint8Array(40))])).rejects.toThrow('note.ttf cannot be used. It is not a font file.');
  expect(fonts.device()).toHaveLength(3);
});

it('downloads a family of the catalogue when it is chosen, and has it without the internet from then on', async () => {
  const { fonts, asked } = open();
  await fonts.browse();
  expect(fonts.catalogue()!.map(({ name }) => name)).toEqual(['Inter', 'Plain', 'Noto Sans JP']);
  expect(await fonts.load({ font: 'Plain' })).toBe(true);
  expect(asked.filter((url) => url.endsWith('.ttf'))).toEqual([part('plain', 'latin'), part('plain', 'cyrillic')]);
  expect(fonts.device().at(-1)).toMatchObject({ name: 'Plain', source: 'catalogue' });
  // It has no bold letters, and the regular ones do; nor italics, which lean.
  expect(await fonts.load({ font: 'Plain', bold: true, italic: true })).toBe(true);
  expect(fonts.typeface({ font: 'Plain', bold: true, italic: true })!.leans).toBe(true);

  const offline = open(() => undefined);
  expect(await offline.fonts.load({ font: 'Plain' })).toBe(true);
  expect(text(offline.fonts, { font: 'Plain' }, 'Да').missing).toEqual([]);
  expect(offline.asked).toEqual([]);
});

it('finds letters a font lacks in more files of it, and then in a font that has them', async () => {
  const { fonts, asked } = open();
  await fonts.load({ font: 'sans' });
  const written = 'ā あ';
  expect(text(fonts, { font: 'sans' }, written).missing).toEqual(['ā', 'あ']);
  // The file with the first letter turns out to lack it here, the one with the second has it.
  expect(await fonts.letters({ font: 'sans' }, ['\u0101', '\u3042'], written)).toBe(true);
  expect(asked.filter((url) => url.endsWith('.ttf'))).toEqual([part('inter', 'latin-ext'), part('noto-sans-jp', '7')]);
  expect(text(fonts, { font: 'sans' }, written)).toMatchObject({ missing: ['\u0101'], clusters: [{}, {}, { advance: 0.6 }] });
});

it('tells a font that is nowhere from a catalogue that cannot be reached', async () => {
  const { fonts } = open();
  expect(await fonts.load({ font: 'Nowhere' })).toBe(false);
  storage += '-offline';
  await expect(open(() => undefined).fonts.load({ font: 'Plain' })).rejects.toThrow('HTTP 404');
});

it('takes fonts of the computer, the file of a collection once', async () => {
  const blob = vi.fn(async () => new Blob([stretchFont]));
  vi.stubGlobal('queryLocalFonts', async () => [
    { family: 'Stretch', style: 'Regular', postscriptName: 'Stretch-Regular', blob },
    { family: 'Stretch', style: 'Black', postscriptName: 'Stretch-Black', blob },
    { family: '.Hidden', style: 'Regular', postscriptName: 'Hidden', blob }
  ]);
  try {
    const { fonts, asked } = open();
    expect(fonts.seesComputer).toBe(true);
    await fonts.askComputer();
    expect(fonts.computer()).toEqual(['Stretch']);
    expect(await fonts.named('Stretch-Black')).toEqual({ font: 'Stretch', weight: 900, italic: false });
    expect(await fonts.load({ font: 'Stretch' })).toBe(true);
    expect(fonts.device().at(-1)).toMatchObject({ name: 'Stretch', source: 'computer' });
    expect(asked).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('knows fonts by the names other programs give them', async () => {
  const { fonts, asked } = open();
  await fonts.add([file('stretch.ttf', stretchFont)]);
  expect(await fonts.named('Stretch-Regular')).toEqual({ font: 'Stretch', weight: 400, italic: false });
  expect(await fonts.named('Lora-Bold')).toEqual({ font: 'serif', weight: 700, italic: false });
  expect(asked).toEqual([]);
  expect(await fonts.named('NotoSansJP-ExtraLightItalic')).toEqual({ font: 'Noto Sans JP', weight: 200, italic: true });
  expect(await fonts.named('ArialMT')).toBeUndefined();
  // And it gives them the same names.
  await fonts.load({ font: 'serif', bold: true });
  expect(fonts.typeface({ font: 'serif', bold: true })!.postScript).toBe('Lora-Bold');
  await fonts.load({ font: 'Stretch' });
  expect(fonts.typeface({ font: 'Stretch' })!.postScript).toBe('Stretch-Regular');
});

it.each([
  [400, [300, 500, 700], 500], [400, [300, 600], 300], [500, [400, 600], 400], [700, [400, 900], 900], [700, [400, 600], 600], [200, [100, 300], 100]
])('takes for weight %i of %j the %i', (wanted, weights, taken) => {
  expect(nearestWeight(weights, wanted)).toBe(taken);
});

it('reads Chinese characters in the language around them', () => {
  expect(spareFontsFor('漢', '漢字かな', ['zh-CN'])).toEqual(['noto-sans-jp']);
  expect(spareFontsFor('漢', '한 漢', [])).toEqual(['noto-sans-kr']);
  expect(spareFontsFor('漢', '漢', ['en', 'zh-TW'])).toEqual(['noto-sans-tc']);
  expect(spareFontsFor('漢', '漢', ['ru'])).toEqual(['noto-sans-sc']);
  expect(spareFontsFor('ก', 'ก', [])).toEqual(['noto-sans-thai']);
  expect(spareFontsFor('👍', '👍', [])[0]).toBe('noto-emoji');
});

function open(answer: (url: string) => Uint8Array | object | undefined = catalogue): { fonts: Fonts; asked: string[] } {
  const asked: string[] = [];
  const serve = serveFonts((url) => {
    asked.push(url);
    return answer(url);
  });
  const fonts = createRoot((dispose) => {
    owners.push(dispose);
    return createFonts({ storage, fetch: serve, onError: ({ message }) => { throw new Error(message); } });
  });
  return { fonts, asked };
}

function text(fonts: Fonts, choice: FontChoice, written: string) {
  return setText(written, fonts.typeface(choice)!);
}

function file(name: string, bytes: Uint8Array<ArrayBuffer>): File {
  // jsdom's files cannot be read as bytes.
  return Object.assign(new File([], name), { arrayBuffer: async () => bytes.slice().buffer });
}

function part(id: string, name: string): string {
  return `https://files.test/${id}@1/${name}-400-normal.ttf`;
}

/** The free catalogue as its server has it, with three families. */
function catalogue(url: string): Uint8Array | object | undefined {
  const families = {
    inter: { family: 'Inter', ranges: { latin: 'U+0000-00FF', cyrillic: 'U+0400-045F', 'latin-ext': 'U+0100-02BA,U+1E00-1E9F' } },
    plain: { family: 'Plain', ranges: { cyrillic: 'U+0400-045F', latin: 'U+0000-00FF' } },
    'noto-sans-jp': { family: 'Noto Sans JP', ranges: { latin: 'U+0000-00FF', '[7]': 'U+3041-3096' } }
  };
  if (url.endsWith('.ttf')) {
    return url === part('noto-sans-jp', '7') ? stretchFont : fontFile('Inter-Regular.ttf');
  }

  const about = { weights: [400], styles: ['normal'], category: 'sans-serif', type: 'google' };
  if (url === 'https://api.fontsource.org/v1/fonts') {
    return [
      ...Object.entries(families).map(([id, { family, ranges }]) => ({ ...about, id, family, subsets: Object.keys(ranges) })),
      { ...about, id: 'icons', family: 'Icons', subsets: [], category: 'icons' }
    ];
  }

  const id = url.split('/').at(-1)!;
  const family = families[id as keyof typeof families];
  return family && {
    ...about, id, family: family.family, unicodeRange: family.ranges,
    variants: { 400: { normal: Object.fromEntries(Object.keys(family.ranges).map((name) => {
      const plain = name.replace(/[[\]]/g, '');
      return [plain, { url: { ttf: part(id, plain) } }];
    })) } }
  };
}
