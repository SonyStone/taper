import type { Route } from '@playwright/test';
import { fontFile, stretchFont } from '../../src/shared/testing/testFonts';
import { expect, test, type PaintPage } from './support/fixtures';

/** Text in fonts that do not come with the editor. The free catalogue is a stand-in here, with two families. */

test('a font of the catalogue is found, downloaded and written in, and is there without the internet later', async ({ paint }) => {
  const { page } = paint;
  const internet = await serveCatalogue(paint);
  await paint.goto();
  await write(paint, 'Мост');
  expect(internet.asked).toEqual([]);
  await page.getByRole('button', { name: 'Select all text' }).click();

  await fontButton(paint, 'Sans').click();
  const list = page.getByRole('dialog', { name: 'Fonts' });
  await expect(list.getByRole('button', { name: 'Heavy' })).toBeVisible();
  await list.getByLabel('Alphabet').selectOption('cyrillic');
  await expect(list.getByRole('button', { name: 'Heavy' })).toHaveCount(0);
  await list.getByLabel('Search fonts').fill('brid');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(list).toBeHidden();
  await expect(fontButton(paint, 'Bridge')).toHaveAttribute('aria-busy', 'false');
  // The keys go on into the text.
  await page.keyboard.press('End');
  await page.keyboard.type('ы');
  await page.keyboard.press('Escape');
  await paint.waitSettled();
  expect(await texts(paint)).toMatchObject([{ text: 'Мосты', font: 'Bridge' }]);
  // It has no bold letters.
  await expect(page.getByRole('button', { name: 'Bold' })).toBeDisabled();

  internet.off();
  await page.reload();
  await paint.waitSettled();
  await page.keyboard.press('t');
  await page.mouse.click(440, 200);
  await expect(page.locator('[data-caret]')).toHaveCount(1);
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await page.keyboard.press('Escape');
  await paint.waitSettled();
  expect(await texts(paint)).toMatchObject([{ text: 'Мосты!', font: 'Bridge' }]);
});

test('a font file dropped on the canvas is written in at any of its weights, and can be removed', async ({ paint }) => {
  const { page } = paint;
  await serveCatalogue(paint);
  await paint.goto();
  await drop(paint, 'stretch.ttf', stretchFont);
  await expect(fontButton(paint, 'Stretch')).toHaveAttribute('aria-busy', 'false');
  await page.mouse.click(420, 200);
  await page.keyboard.type('AA');
  await page.getByRole('button', { name: 'Select all text' }).click();
  await page.getByLabel('Weight').selectOption('900');
  await page.mouse.click(800, 500);
  await expect.poll(async () => (await texts(paint))[0]).toMatchObject({ text: 'AA', font: 'Stretch', weight: 900, width: 96 });
  await paint.waitSettled();
  const [text] = await texts(paint);

  // The next text is in another font, and the text there is keeps its letters without the file.
  await page.mouse.click(420, 400);
  await fontButton(paint, 'Stretch').click();
  const list = page.getByRole('dialog', { name: 'Fonts' });
  // The first one narrows the list to its kind.
  await list.getByRole('button', { name: 'Serif', exact: true }).nth(1).click();
  await fontButton(paint, 'Serif').click();
  await list.getByRole('button', { name: 'Remove Stretch from this device' }).click();
  await expect(list.getByRole('button', { name: 'Stretch', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  // The keys go back to the text, which the next one ends.
  await expect(page.getByRole('textbox', { name: 'Text' })).toBeFocused();
  await page.keyboard.press('Escape');
  await page.mouse.click(440, 200);
  await expect(page.getByText(/The font Stretch is not on this device/)).toBeVisible();
  await expect(page.locator('[data-caret]')).toHaveCount(0);
  expect(await texts(paint)).toEqual([text]);
});

test('fonts of the computer are listed on request, and one is written in', async ({ paint }) => {
  const { page } = paint;
  await serveCatalogue(paint);
  await page.addInitScript((bytes) => {
    const font = (family: string) => ({ family, postscriptName: `${family}-Regular`, blob: async () => new Blob([new Uint8Array(bytes)]) });
    Object.assign(window, { queryLocalFonts: async () => [font('Stretch'), font('.Hidden')] });
  }, [...stretchFont]);
  await paint.goto();
  await write(paint, 'A');
  await page.getByRole('button', { name: 'Select all text' }).click();
  await fontButton(paint, 'Sans').click();
  const list = page.getByRole('dialog', { name: 'Fonts' });
  await list.getByRole('button', { name: 'Fonts of this computer…' }).click();
  await expect(list.getByRole('heading', { name: 'On this computer' })).toBeVisible();
  await expect(list.getByRole('button', { name: '.Hidden' })).toHaveCount(0);
  await list.getByLabel('Where from').selectOption('catalogue');
  await expect(list.getByRole('heading', { name: /^On this/ })).toHaveCount(0);
  await list.getByLabel('Where from').selectOption('computer');
  await expect(list.getByRole('heading', { name: 'Free catalogue' })).toHaveCount(0);
  await list.getByRole('button', { name: 'Stretch', exact: true }).click();
  await expect(fontButton(paint, 'Stretch')).toHaveAttribute('aria-busy', 'false');
  await page.mouse.click(800, 500);
  await paint.waitSettled();
  expect(await texts(paint)).toMatchObject([{ text: 'A', font: 'Stretch' }]);
});

async function write({ page }: PaintPage, text: string) {
  await page.keyboard.press('t');
  await expect(page.getByRole('button', { name: 'Font: Sans' })).toHaveAttribute('aria-busy', 'false');
  await page.mouse.click(420, 200);
  await page.keyboard.type(text);
}

function fontButton({ page }: PaintPage, name: string) {
  return page.getByRole('button', { name: `Font: ${name}`, exact: true });
}

/** Drops a file on the canvas, as from a folder of the computer. */
async function drop({ page }: PaintPage, name: string, bytes: Uint8Array) {
  await page.evaluate(({ name, bytes }) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], name));
    const canvas = document.elementFromPoint(600, 300)!;
    for (const type of ['dragenter', 'dragover', 'drop']) {
      canvas.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true, clientX: 600, clientY: 300 }));
    }
  }, { name, bytes: [...bytes] });
}

/** Answers for the free catalogue. `asked` lists what was asked of it; after `off` nothing answers any more. */
async function serveCatalogue({ page }: PaintPage) {
  const families = [
    { id: 'bridge', family: 'Bridge', ranges: { latin: 'U+0000-00FF', cyrillic: 'U+0400-045F' } },
    { id: 'heavy', family: 'Heavy', ranges: { latin: 'U+0000-00FF' } }
  ];
  const about = { weights: [400], styles: ['normal'], category: 'display', type: 'google' };
  const asked: string[] = [];
  let on = true;
  const answer = (body: (url: string) => object | undefined) => async (route: Route) => {
    const url = route.request().url();
    asked.push(url);
    const found = on ? body(url) : undefined;
    const headers = { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' };
    await (found ? route.fulfill(found instanceof Uint8Array ? { headers, body: Buffer.from(found) } : { headers, json: found }) : route.abort());
  };
  await page.route('https://api.fontsource.org/**', answer((url) => {
    const family = families.find(({ id }) => url.endsWith(`/${id}`));
    return family
      ? {
          ...about, id: family.id, family: family.family, unicodeRange: family.ranges,
          variants: { 400: { normal: Object.fromEntries(Object.keys(family.ranges).map((name) => [name, {
            url: { ttf: `https://cdn.jsdelivr.net/fontsource/fonts/${family.id}@1/${name}-400-normal.ttf` }
          }])) } }
        }
      : url.endsWith('/fonts') ? families.map(({ id, family, ranges }) => ({ ...about, id, family, subsets: Object.keys(ranges) })) : undefined;
  }));
  await page.route('https://cdn.jsdelivr.net/**', answer(() => fontFile('BoardSerif-Regular.ttf')));
  return { asked, off: () => { on = false; } };
}

/** The text of the active layer, as the drawing has it. */
async function texts({ page }: PaintPage) {
  const { layers, activeId } = await page.evaluate(() => window.__paintDebug!.getState());
  const shapes = layers.find(({ id }) => id === activeId)?.shapes ?? [];
  return shapes.flatMap(({ geometry }) => (geometry.kind === 'text' ? [geometry] : []));
}
