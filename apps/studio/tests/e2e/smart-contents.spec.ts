import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { readPsdLayers, psdLinkedFile } from '@taperpaint/psd';
import { PNG } from 'pngjs';
import { dropFiles } from './support/dropFiles';
import { expect, test, type PaintPage } from './support/fixtures';

test('contents are painted on in their place, and every copy of the object then shows them, as one step', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await stroke(paint, [300, 200], [980, 640]);
  await dropPicture(paint);
  await place(paint, { offset: { x: -160, y: 0 }, scale: { x: 0.5, y: 0.5 }, angle: 0.3 });
  await dispatch(paint, 'layer.duplicate');
  await place(paint, { offset: { x: 330, y: 0 }, scale: { x: -1, y: 1 }, angle: 0 });
  const objects = await smartObjects(paint);
  expect(objects).toHaveLength(2);
  const [left, right] = (await Promise.all(objects.map((object) => middle(paint, object)))) as [Spot, Spot];
  const before = await shown(paint);
  const sky = await colorAt(paint, left);

  // The first press says why it does not paint, the second opens the contents.
  await page.mouse.dblclick(right.x, right.y);
  const bar = page.getByRole('status').filter({ hasText: 'Contents of “' });
  await expect(bar).toBeVisible();
  await paint.waitSettled();
  expect(await state(paint)).toMatchObject({ contents: { name: 'Sky', width: 600, height: 400, inPlace: true, depth: 1 }, canUndo: false });
  const dimmed = await shown(paint);
  expect(differing(dimmed, before)).toBeGreaterThan(10);
  await bar.getByRole('button', { name: 'Dim the drawing around' }).click();
  await paint.waitSettled();
  // Nothing moved: only the outline of the canvas of the contents is new.
  expect(differing(await shown(paint), before)).toBeLessThan(5);

  await stroke(paint, [right.x - 30, right.y], [right.x + 30, right.y]);
  await stroke(paint, [right.x - 30, right.y + 60], [right.x + 30, right.y + 60]);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await state(paint)).canRedo).toBe(true);
  await bar.getByRole('button', { name: 'Back' }).click();
  await expect(bar).toHaveCount(0);
  await paint.waitSettled();
  expect((await state(paint)).contents).toBeUndefined();
  const files = (await smartObjects(paint)).map(({ file }) => file);
  expect(files[0]).toBe(files[1]);
  expect(files[0]).not.toBe(objects[0]!.file);
  const painted = await colorAt(paint, right);
  expect(distance(painted, sky)).toBeGreaterThan(40);
  expect(distance(await colorAt(paint, left), painted)).toBeLessThan(12);
  expect(differing(await shown(paint), before)).toBeLessThan(8);

  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => distance(await colorAt(paint, left), sky)).toBeLessThan(6);
  expect((await smartObjects(paint)).map(({ file }) => file)).toEqual(objects.map(({ file }) => file));
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(async () => distance(await colorAt(paint, left), painted)).toBeLessThan(12);

  // Opened again they have the layers that were made, not the picture of them.
  await dispatch(paint, 'smartObject.openContents');
  await dispatch(paint, 'layer.add');
  await dispatch(paint, 'smartObject.closeContents');
  await dispatch(paint, 'smartObject.openContents');
  expect((await state(paint)).layers.filter(({ kind }) => kind === 'raster')).toHaveLength(2);

  // In a PSD they go on blending as they do here.
  await dispatch(paint, 'smartObject.closeContents');
  const [download] = await Promise.all([page.waitForEvent('download'), dispatch(paint, 'file.exportPsd')]);
  const saved = await readPsdLayers(await readFile(await download.path()));
  const { file } = saved.nodes.flatMap(({ smartObject }) => (smartObject ? [smartObject] : []))[0]!;
  const { bytes } = (await psdLinkedFile(saved.source!, file))!;
  expect([saved.linearBlending, (await readPsdLayers(bytes)).linearBlending]).toEqual([true, true]);
});

test('open contents stay open over a reload, with the drawing around them, and end up in the drawing', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await stroke(paint, [300, 200], [980, 640]);
  await dropPicture(paint);
  const [object] = await smartObjects(paint);
  const spot = await middle(paint, object!);
  await dispatch(paint, 'smartObject.openContents');
  await stroke(paint, [spot.x - 30, spot.y], [spot.x + 30, spot.y]);
  const before = await shown(paint);
  await expect.poll(async () => (await state(paint)).saveState).toBe('saved');
  await page.reload();
  await paint.waitSettled();
  expect((await state(paint)).contents).toMatchObject({ name: 'Sky', inPlace: true });
  await expect.poll(async () => differing(await shown(paint), before)).toBeLessThan(5);
  await dispatch(paint, 'smartObject.closeContents');
  await paint.waitSettled();
  expect((await smartObjects(paint))[0]!.file).not.toBe(object!.file);
  expect((await colorAt(paint, spot))[2]).toBeLessThan(180);
});

test('a Photoshop document dropped on a drawing is a smart object with its layers, and stays one in a PSD', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await stroke(paint, [300, 200], [980, 640]);
  const bytes = await readFile(fileURLToPath(new URL('../../../../tests/fixtures/psd/adjustment-stack.psd', import.meta.url)));
  const { nodes } = await readPsdLayers(bytes);
  const names = nodes.filter(({ group }) => !group).map(({ name }) => name);
  await dropFiles(paint, [{ name: 'Stack.psd', bytes }]);
  await page.getByRole('toolbar', { name: 'Transform actions' }).getByRole('button', { name: 'Done', exact: true }).click();
  await paint.waitSettled();
  const [object] = await smartObjects(paint);
  const spot = await middle(paint, object!);
  const rasters = async () => (await state(paint)).layers.filter(({ kind }) => kind === 'raster').map(({ name }) => name);
  await dispatch(paint, 'smartObject.openContents');
  expect(await rasters()).toEqual(names);
  await dispatch(paint, 'layer.add');
  await stroke(paint, [spot.x - 20, spot.y], [spot.x + 20, spot.y]);
  await dispatch(paint, 'smartObject.closeContents');
  await paint.waitSettled();

  const [download] = await Promise.all([page.waitForEvent('download'), dispatch(paint, 'file.exportPsd')]);
  const saved = await readPsdLayers(await readFile(await download.path()));
  const [placed] = saved.nodes.flatMap(({ smartObject }) => (smartObject ? [smartObject] : []));
  const file = (await psdLinkedFile(saved.source!, placed!.file))!;
  expect(file.name).toBe('Stack.psd');
  const inside = await readPsdLayers(file.bytes);
  expect(inside.nodes.filter(({ group }) => !group)).toHaveLength(names.length + 1);
  // Each blends as it did here: the drawing as Paint's own do, the contents as the document that was dropped.
  expect(saved.linearBlending).toBe(true);
  expect(inside).toMatchObject({ width: object!.width, height: object!.height, linearBlending: false });
});

test('the drawing around follows the view wherever it goes', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await stroke(paint, [300, 200], [980, 640]);
  // One that fills the view, and the one to open over it.
  await dropPicture(paint, 1600, 1000);
  await dropPicture(paint);
  await place(paint, { offset: { x: 60, y: 0 }, scale: { x: 0.4, y: 0.4 }, angle: -0.5 });
  // From close by, the drawing around is mostly out of view.
  await dispatch(paint, 'camera.zoomBy', { factor: 4 });
  await dispatch(paint, 'smartObject.openContents');
  await dispatch(paint, 'smartObject.shadeAround', { on: false });
  // Well beyond what the picture taken as they were opened shows.
  await dispatch(paint, 'camera.zoomBy', { factor: 0.25 });
  await page.mouse.move(640, 360);
  await page.mouse.wheel(60, 30);
  await paint.waitSettled();
  // Taken anew once the view rests.
  let inside: number[][] = [];
  await expect(async () => {
    const now = await shown(paint);
    const same = inside.length > 0 && differing(now, inside) === 0;
    inside = now;
    expect(same).toBe(true);
  }).toPass({ intervals: [600] });
  await dispatch(paint, 'smartObject.closeContents');
  await paint.waitSettled();
  const outside = await shown(paint);
  expect(differing(outside, outside.map(() => paper))).toBeGreaterThan(100);
  expect(differing(outside, inside)).toBeLessThan(5);
  // Nothing was changed, so nothing is new in the drawing either.
  expect((await state(paint)).canRedo).toBe(false);
});

test('a stroke made while contents are being opened lands in neither drawing', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await stroke(paint, [300, 200], [980, 640]);
  await dropPicture(paint, 4000, 3000);
  // From the list of layers, while one that can be painted on is active.
  const { layers } = await state(paint);
  const [below, object] = [layers.find((layer) => !('smartObject' in layer) && layer.kind === 'raster')!, layers.find((layer) => layer.smartObject)!];
  await dispatch(paint, 'layer.select', { id: below.id });
  const steps = (await state(paint)).revision;
  await page.evaluate((id) => { void window.__paintDebug!.dispatch('smartObject.openContents', { id }); }, object.id);
  await expect(page.getByText('Opening the contents of the smart object…')).toBeVisible();
  await page.mouse.move(600, 360);
  await page.mouse.down();
  await page.mouse.move(640, 380, { steps: 3 });
  await page.mouse.up();
  await expect(page.getByRole('status').filter({ hasText: 'Contents of “' })).toBeVisible();
  await paint.waitSettled();
  expect((await state(paint)).canUndo).toBe(false);
  await dispatch(paint, 'smartObject.closeContents');
  // Opened and left again, and nothing else.
  expect((await state(paint)).revision).toBe(steps + 2);
});

test('the gallery shows the whole drawing while contents are open in it', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await stroke(paint, [300, 200], [980, 640]);
  await dropPicture(paint);
  await place(paint, { offset: { x: 0, y: 0 }, scale: { x: 0.3, y: 0.3 }, angle: 0 });
  await dispatch(paint, 'smartObject.openContents');
  await dispatch(paint, 'studio.openGallery');
  const picture = page.getByRole('region', { name: 'Gallery' }).locator('img');
  await expect(picture).toHaveCount(1);
  // The stroke lies outside of the contents.
  await expect.poll(() => picture.evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    const context = new OffscreenCanvas(image.naturalWidth, image.naturalHeight).getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.naturalWidth, image.naturalHeight);
    let [dark, blue] = [0, 0];
    for (let at = 0; at < data.length; at += 4) {
      dark += Number(data[at + 2]! < 140);
      blue += Number(data[at + 2]! > 200 && data[at]! < 100);
    }

    return dark > 50 && blue > 50;
  })).toBe(true);
});

test('a stretched object opens upright by itself, and leaves the view on the drawing as it was', async ({ paint }) => {
  await paint.goto();
  await stroke(paint, [300, 200], [980, 640]);
  await dropPicture(paint);
  await place(paint, { offset: { x: 0, y: 0 }, scale: { x: 0.5, y: 1 }, angle: 0.3 });
  const { camera } = await state(paint);
  const [object] = await smartObjects(paint);
  const spot = await middle(paint, object!);
  await dispatch(paint, 'smartObject.openContents');
  expect(await state(paint)).toMatchObject({ contents: { inPlace: false }, camera: { x: 300, y: 200, angle: 0, mirrored: false } });
  await expect(paint.page.getByRole('button', { name: 'Dim the drawing around' })).toHaveCount(0);
  const { width, height } = (await state(paint)).canvas;
  await stroke(paint, [width / 2 - 40, height / 2], [width / 2 + 40, height / 2]);
  await dispatch(paint, 'smartObject.closeContents');
  await paint.waitSettled();
  expect((await state(paint)).camera).toEqual(camera);
  expect((await colorAt(paint, spot))[2]).toBeLessThan(180);
});

test('the layers in a smart object of Photoshop are painted on and go back into the PSD', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dropFiles(paint, [{ name: 'motif.psd', bytes: await readFile(fileURLToPath(new URL('../../../../tests/fixtures/psd/smart-object.psd', import.meta.url))) }]);
  await expect.poll(async () => (await smartObjects(paint)).length).toBeGreaterThan(0);
  await paint.waitSettled();
  const [object] = await smartObjects(paint);
  expect(object!.linked).toBe(true);
  await dispatch(paint, 'smartObject.openContents');
  await dispatch(paint, 'layer.add');
  const { width, height } = (await state(paint)).canvas;
  await stroke(paint, [width / 2 - 20, height / 2], [width / 2 + 20, height / 2]);
  const layers = (await state(paint)).layers.filter(({ kind }) => kind === 'raster').length;
  await dispatch(paint, 'smartObject.closeContents');
  await paint.waitSettled();
  const [changed] = await smartObjects(paint);
  expect(changed!.linked).toBeUndefined();

  const [download] = await Promise.all([page.waitForEvent('download'), dispatch(paint, 'file.exportPsd')]);
  const saved = await readPsdLayers(await readFile(await download.path()));
  const placed = saved.nodes.flatMap(({ smartObject }) => (smartObject ? [smartObject] : []));
  const files = await Promise.all(placed.map(({ file }) => psdLinkedFile(saved.source!, file)));
  const contents = await Promise.all(files.map((file) => readPsdLayers(file!.bytes)));
  expect(contents.find(({ nodes }) => nodes.filter(({ group }) => !group).length === layers)).toMatchObject({ linearBlending: false });
});

type Spot = { x: number; y: number };

const paper = [250, 248, 244];

function state({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getState());
}

/** How many of the same places have clearly another color in the other. */
function differing(one: number[][], other: number[][]) {
  return one.filter((color, index) => distance(color, other[index]!) > 12).length;
}

function distance(one: readonly number[], other: readonly number[]) {
  return Math.max(...one.map((value, channel) => Math.abs(value - other[channel]!)));
}

/** The color that the canvas shows at a place, with the pointer elsewhere. */
async function colorAt({ page }: PaintPage, { x, y }: Spot) {
  await page.mouse.move(600, 100);
  const { data } = PNG.sync.read(await page.screenshot({ clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 } }));
  return [...data.subarray(0, 3)];
}

/** The colors of the canvas as the screen shows them, on a grid. */
async function shown({ page }: PaintPage) {
  await page.mouse.move(600, 100);
  const canvas = page.locator('main canvas').first();
  const { data, width, height } = PNG.sync.read(await canvas.screenshot({ style: '[data-notice] { visibility: hidden; }' }));
  const colors: number[][] = [];
  for (let y = 150; y < height - 200; y += 40) {
    for (let x = 250; x < width - 300; x += 40) {
      colors.push([...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)]);
    }
  }

  return colors;
}

type Matrix = readonly number[];

/** Where the middle of a smart object is on the screen. */
function middle({ page }: PaintPage, { matrix, width, height }: { matrix: Matrix; width: number; height: number }) {
  const [a, b, c, d, e, f] = matrix as [number, number, number, number, number, number];
  const point = { x: (a * width + b * height) / 2 + c, y: (d * width + e * height) / 2 + f };
  return page.evaluate((point) => {
    const { camera, canvas: size } = window.__paintDebug!.getState();
    return { x: size.width / 2 + (point.x - camera.x) * camera.zoom, y: size.height / 2 + (point.y - camera.y) * camera.zoom };
  }, point);
}

function smartObjects({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getState().layers.flatMap((layer) => (layer.kind === 'raster' && layer.smartObject ? [layer.smartObject] : [])));
}

async function dropPicture(paint: PaintPage, width = 600, height = 400) {
  const png = new PNG({ width, height });
  for (let at = 0; at < png.data.length; at += 4) {
    const x = (at / 4) % width;
    png.data.set([x < width / 2 ? 40 : 90, 120, 220, 255], at);
  }

  await dropFiles(paint, [{ name: 'Sky.png', bytes: PNG.sync.write(png), type: 'image/png' }]);
  await paint.page.getByRole('toolbar', { name: 'Transform actions' }).getByRole('button', { name: 'Done', exact: true }).click();
  await paint.waitSettled();
}

async function place(paint: PaintPage, box: object) {
  await dispatch(paint, 'transform.toggle');
  await expect(paint.page.getByRole('toolbar', { name: 'Transform actions' })).toBeVisible();
  await dispatch(paint, 'transform.editPreview', { action: 'box', box });
  await dispatch(paint, 'transform.confirm');
  await paint.waitSettled();
}

async function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  const outcome = await page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params]);
  expect(outcome).toMatchObject({ status: 'committed' });
}

async function stroke(paint: PaintPage, [x0, y0]: [number, number], [x1, y1]: [number, number]) {
  const { mouse } = paint.page;
  await mouse.move(x0, y0);
  await mouse.down();
  await mouse.move(x1, y1, { steps: 8 });
  await mouse.up();
  await paint.waitSettled();
}
