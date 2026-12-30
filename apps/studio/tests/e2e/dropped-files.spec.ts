import { readPsdLayers } from '@taperpaint/psd';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { dropFiles } from './support/dropFiles';
import { expect, test, type PaintPage } from './support/fixtures';

const fixture = (name: string) => readFile(fileURLToPath(new URL(`../../../../tests/fixtures/${name}`, import.meta.url)));

// macOS calls a PSD an image; other systems may know no type for it.
for (const type of ['image/vnd.adobe.photoshop', '']) {
  test(`a PSD dropped ${type ? `as ${type}` : 'without a type'} opens with its layers`, async ({ paint }) => {
    await paint.goto();
    const bytes = await fixture('psd/adjustment-stack.psd');
    const { nodes } = await readPsdLayers(bytes);
    await dropFiles(paint, [{ name: 'adjustment-stack.psd', bytes, type }]);
    await expect.poll(() => layerNames(paint)).toEqual(nodes.filter(({ group }) => !group).map(({ name }) => name));
  });
}

test('text and Markdown become layers of text, which the text tool goes on with', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dropFiles(paint, [
    { name: 'Заметки.txt', bytes: Buffer.from('Первая строка\r\nВторая'), type: 'text/plain' },
    { name: 'Plan.md', bytes: Buffer.from('# Plan\n\nDraw **much** `now`.\n') }
  ]);
  await expect.poll(async () => (await texts(paint)).map(({ name }) => name)).toEqual(['Заметки', 'Plan']);
  const [notes, plan] = await texts(paint);
  expect(notes!.geometry).toMatchObject({ kind: 'text', text: 'Первая строка\nВторая', wraps: true });
  const { size } = notes!.geometry;
  expect(plan!.geometry).toMatchObject({
    text: 'Plan\n\nDraw much now.',
    spans: [{ start: 0, end: 4, weight: 700, size: size * 2 }, { start: 11, end: 15, weight: 700 }, { start: 16, end: 19, font: 'mono' }]
  });
  await page.keyboard.press('t');
  const { width, height } = page.viewportSize()!;
  await page.mouse.click(width / 2, height / 2);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('!');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await texts(paint))[1]!.geometry.text).toBe('Plan\n\nDraw much now.!');
});

test('brushes join the library, an SVG without a type becomes shapes, and all files of a drop are taken but the unusable', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dropFiles(paint, [{ name: 'Diamond.abr', bytes: await fixture('Diamond.abr') }]);
  await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().brush.name)).toMatch(/diamond/i);

  await dropFiles(paint, [
    { name: 'Contract.docx', bytes: Buffer.from('PK') },
    { name: 'Red.png', bytes: picture([255, 0, 0]), type: 'image/png' },
    { name: 'Blue.png', bytes: picture([0, 0, 255]), type: 'image/png' },
    { name: 'Square.svg', bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>') }
  ]);
  await expect(page.getByText(/Taper cannot use Contract\.docx/)).toBeVisible();
  await expect.poll(() => layerNames(paint)).toEqual(expect.arrayContaining(['Red', 'Blue', 'Square']));
});

test('a picture that cannot be read is named as such', async ({ paint }) => {
  await paint.goto();
  await dropFiles(paint, [{ name: 'Broken.png', bytes: Buffer.from('no picture'), type: 'image/png' }]);
  await expect(paint.page.getByText('This file is not an image Taper can read.')).toBeVisible();
});

function layerNames({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getState().layers.filter(({ kind }) => kind === 'raster').map(({ name }) => name));
}

/** The first shape of each layer of shapes, with the layer's name. */
function texts({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getState().layers.flatMap((layer) => {
    const [shape] = layer.kind === 'raster' ? (layer.shapes ?? []) : [];
    return shape?.geometry.kind === 'text' ? [{ name: layer.name, geometry: shape.geometry }] : [];
  }));
}

function picture([red, green, blue]: [number, number, number]) {
  const png = new PNG({ width: 40, height: 30 });
  for (let at = 0; at < png.data.length; at += 4) {
    png.data.set([red, green, blue, 255], at);
  }

  return PNG.sync.write(png);
}
