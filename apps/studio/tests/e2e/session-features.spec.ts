// Covers: perspective
import { readFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { expect, test, type PaintPage } from './support/fixtures';

test('a frame holds the layers worked on, clips them, moves with them and is exported at its own size', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await openPart(paint, 'action:frames');
  const popup = page.getByRole('region', { name: 'Frames' });
  await popup.getByRole('button', { name: 'New frame' }).click();
  await expect(popup.getByRole('combobox')).toHaveValue(/.+/);
  await popup.getByRole('textbox', { name: 'Frame name' }).fill('Cover');
  await page.keyboard.press('Tab');
  await expect(popup.getByRole('option', { name: 'Cover' })).toBeAttached();
  // A frame of the user's own is not a picture to close.
  await expect(page.getByRole('toolbar', { name: 'Picture' })).toHaveCount(0);

  await popup.getByRole('button', { name: 'Adjust frame' }).click();
  const drag = async (handle: number, by: { x: number; y: number }) => {
    const box = (await page.getByLabel('Resize frame').nth(handle).boundingBox())!;
    const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await stroke(paint, from, { x: from.x + by.x, y: from.y + by.y });
  };
  await drag(0, { x: 300, y: 200 });
  await drag(4, { x: -300, y: -200 });
  await page.getByRole('button', { name: 'Done adjusting the frame' }).click();
  await expect(page.getByLabel('Frame handles')).toHaveCount(0);

  // A stroke across the frame's left edge shows only inside of it until the frame lets it out.
  const { left, top, width, height } = await frame(paint);
  const edge = await screen(paint, { x: left, y: top + height / 2 });
  await stroke(paint, { x: edge.x - 60, y: edge.y }, { x: edge.x + 60, y: edge.y });
  const painted = async (point: { x: number; y: number }) => {
    const { finalRgba } = await page.evaluate((at) => window.__paintDebug!.inspectPixel(at), point);
    return finalRgba[3]! > 0;
  };
  const across = async (at = left) =>
    [await painted({ x: at - 20, y: Math.round(top + height / 2) }), await painted({ x: at + 20, y: Math.round(top + height / 2) })];
  expect(await across()).toEqual([false, true]);
  await openPart(paint, 'action:frames');
  await popup.getByRole('button', { name: 'Clip to frame' }).click();
  await expect.poll(() => across()).toEqual([true, true]);
  await popup.getByRole('button', { name: 'Clip to frame' }).click();
  await expect.poll(() => across()).toEqual([false, true]);

  const [picture] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export frame as PNG' }).click()
  ]);
  expect(picture.suggestedFilename()).toBe('Cover.png');
  const png = PNG.sync.read(await readFile(await picture.path()));
  expect([png.width, png.height]).toEqual([width, height]);
  const [layers] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export frame as PSD' }).click()
  ]);
  expect(layers.suggestedFilename()).toBe('Cover.psd');

  // The paint moves with the frame, back and forth with undo and redo.
  await popup.getByRole('button', { name: 'Adjust frame' }).click();
  await paint.waitSettled();
  const { zoom } = (await state(paint)).camera;
  const body = await screen(paint, { x: left + width / 2, y: top + height / 4 });
  await stroke(paint, body, { x: body.x + Math.round(150 * zoom), y: body.y });
  await expect.poll(async () => (await frame(paint)).left).toBeGreaterThan(left + 140);
  const moved = await frame(paint);
  await expect.poll(() => across(moved.left)).toEqual([false, true]);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await frame(paint)).left).toBe(left);
  await expect.poll(() => across()).toEqual([false, true]);
});

test('several frames are ticked, moved, clipped and exported together', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  const add = async (name: string, left: number) => {
    await page.evaluate((action) => window.__paintDebug!.dispatch('layer.action', action), { type: 'add-frame', name, frame: { left, top: -100, width: 120, height: 160, clips: true } });
    await paint.waitSettled();
  };
  for (const [index, name] of ['One', 'Two', 'Three'].entries()) {
    await add(name, -300 + index * 200);
    // Paint across the left edge of each.
    const edge = await screen(paint, { x: -300 + index * 200, y: 0 });
    await stroke(paint, { x: edge.x - 30, y: edge.y }, { x: edge.x + 40, y: edge.y });
  }

  const places = async () => (await state(paint)).layers.flatMap(({ name, frame }) => (frame ? [[name, frame.left, frame.clips] as const] : []));
  const painted = async (x: number) => (await page.evaluate((at) => window.__paintDebug!.inspectPixel(at), { x, y: 0 })).finalRgba[3]! > 0;
  await openPart(paint, 'action:frames');
  const popup = page.getByRole('region', { name: 'Frames' });
  await popup.getByRole('button', { name: 'Several' }).click();
  await popup.getByRole('checkbox', { name: 'One' }).check();
  await popup.getByRole('checkbox', { name: 'Three' }).check();
  await popup.getByRole('button', { name: 'Clip to the frames' }).click();
  await expect.poll(places).toEqual([['One', -300, false], ['Two', -100, true], ['Three', 100, false]]);
  expect([await painted(-310), await painted(-110), await painted(90)]).toEqual([true, false, true]);

  const files: string[] = [];
  let boards = '';
  page.on('download', async (download) => {
    files.push(download.suggestedFilename());
    if (files.at(-1)!.endsWith('.psd')) boards = await download.path();
  });
  await popup.getByRole('button', { name: 'Export the frames as PNG' }).click();
  await expect.poll(() => files.toSorted()).toEqual(['One.png', 'Three.png']);
  // As Photoshop documents they are the artboards of one.
  await popup.getByRole('button', { name: 'Export the frames as PSD' }).click();
  await expect.poll(() => files.slice(2)).toEqual(['Frames.psd']);

  await popup.getByRole('button', { name: 'Move the frames', exact: true }).click();
  await paint.waitSettled();
  await expect(page.getByLabel('Resize frame')).toHaveCount(0);
  const { zoom } = (await state(paint)).camera;
  const body = await screen(paint, { x: -250, y: 30 });
  await stroke(paint, body, { x: body.x + 20 * zoom, y: body.y + 100 * zoom });
  // Those that were not ticked stay.
  await expect.poll(async () => (await places()).map(([name, left]) => [name, Math.round(left / 10) * 10])).toEqual([['One', -280], ['Two', -100], ['Three', 120]]);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(places).toEqual([['One', -300, false], ['Two', -100, true], ['Three', 100, false]]);

  // All of them in rows, each with its paint, as one step too.
  await page.getByRole('button', { name: 'Done adjusting the frame' }).click();
  await openPart(paint, 'action:frames');
  await popup.getByRole('checkbox', { name: 'All frames' }).check();
  await popup.getByRole('button', { name: 'Arrange the frames in rows' }).click();
  const corners = async () => (await state(paint)).layers.flatMap(({ frame }) => (frame ? [[frame.left, frame.top]] : []));
  await expect.poll(corners).toEqual([[-300, -100], [-80, -100], [-300, 160]]);
  await paint.waitSettled();
  const paintedAt = async (x: number, y: number) => (await page.evaluate((at) => window.__paintDebug!.inspectPixel(at), { x, y })).finalRgba[3]! > 0;
  expect([await paintedAt(-70, 0), await paintedAt(-290, 260), await paintedAt(110, 0)]).toEqual([true, true, false]);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(corners).toEqual([[-300, -100], [-100, -100], [100, -100]]);

  // The document opens as the frames it was made of, and all of them go into the next one.
  await expect.poll(() => boards).not.toBe('');
  for (const name of ['Boards', 'Again']) {
    await page.keyboard.press('Escape');
    await openPart(paint, 'action:file');
    // The second document is like the first, which stays until this one is read.
    const before = (await state(paint)).layers.map(({ id }) => id);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: /Open drawing/ }).click()]);
    await chooser.setFiles({ name: `${name}.psd`, mimeType: 'image/vnd.adobe.photoshop', buffer: await readFile(boards) });
    await expect.poll(async () => (await state(paint)).layers.some(({ id }) => before.includes(id))).toBe(false);
    await expect.poll(places).toEqual([['One', 0, true], ['Three', 400, true]]);
    await paint.waitSettled();
    expect(await paintedAt(20, 100)).toBe(true);
    boards = '';
    await openPart(paint, 'action:file');
    await page.getByRole('menuitem', { name: /Export layers/ }).click();
    await expect.poll(() => files.at(-1)).toBe(`${name}.psd`);
    await expect.poll(() => boards).not.toBe('');
  }
});

test('an opened Photoshop file is a frame with its layers, which is exported with its canvas', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await openPart(paint, 'action:frames');
  const popup = page.getByRole('region', { name: 'Frames' });
  await popup.getByRole('button', { name: 'New frame' }).click();
  await popup.getByRole('textbox', { name: 'Frame name' }).fill('Poster');
  await page.keyboard.press('Tab');
  await paint.waitSettled();
  const drawn = await frame(paint);
  await stroke(paint, { x: 600, y: 420 }, { x: 760, y: 460 });
  await openPart(paint, 'action:frames');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export frame as PSD' }).click()
  ]);
  const buffer = await readFile(await download.path());
  await page.keyboard.press('Escape');

  await openPart(paint, 'action:file');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('menuitem', { name: /Open drawing/ }).click()
  ]);
  await chooser.setFiles({ name: 'Poster.psd', mimeType: 'image/vnd.adobe.photoshop', buffer });
  // The file opens as a drawing of its own, which starts empty.
  await expect.poll(async () => (await state(paint)).layers.find((layer) => layer.frame)?.frame?.left).toBe(0);
  expect(await frame(paint)).toMatchObject({ top: 0, width: drawn.width, height: drawn.height, clips: true });
  expect((await state(paint)).layers.map(({ kind, name }) => [kind, name])).toEqual([
    ['raster', 'Layer 2'],
    ['group', 'Poster']
  ]);
});

test('the gradient covers a selection or the frame, never just the view', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await openPart(paint, 'action:gradient');
  await expect(page.getByText('Select an area or work in a frame to draw a gradient there.')).toBeVisible();
  await stroke(paint, { x: 300, y: 300 }, { x: 800, y: 500 });
  await paint.waitSettled();
  expect((await state(paint)).canUndo).toBe(false);

  await openPart(paint, 'action:frames');
  await page.getByRole('region', { name: 'Frames' }).getByRole('button', { name: 'New frame' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Drag to cover the frame with a gradient.')).toBeVisible();
  await paint.waitSettled();
  const { left, top, width, height } = await frame(paint);
  const alphas = () =>
    Promise.all(
      [[left, top], [left + width - 1, top + height - 1], [left - 1, top]].map(async ([x, y]) => {
        const { finalRgba } = await page.evaluate((at) => window.__paintDebug!.inspectPixel(at), { x: x!, y: y! });
        return finalRgba[3];
      })
    );
  expect(await alphas()).toEqual([0, 0, 0]);
  await stroke(paint, { x: 300, y: 300 }, { x: 800, y: 500 });
  await expect.poll(alphas).toEqual([255, 255, 0]);
});

test('symmetry opens its settings as it turns on, and keeps the segments chosen there', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await openPart(paint, 'action:symmetry');
  const mode = page.getByRole('combobox', { name: 'Paint symmetry mode' });
  await mode.selectOption('radial');
  await expect(page.getByLabel('Symmetry segments')).toHaveValue('6');
  await page.keyboard.press('Escape');
  await expect(mode).toHaveCount(0);
  const guide = page.locator('[data-part-kind="action:symmetry"] button').first();
  await expect(guide).toHaveAttribute('aria-pressed', 'true');
  await openPart(paint, 'action:symmetry');
  await expect(guide).toHaveAttribute('aria-pressed', 'false');
});

test('the Menu sets the hand that holds the pen, remembered on the device', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  const openPen = async () => {
    await openPart(paint, 'action:options');
    await page.locator('dialog[open] nav [data-item="pen"]').click();
  };
  await openPen();
  await page.getByRole('combobox', { name: 'Pen hand' }).selectOption('right');
  await page.keyboard.press('Escape');
  await page.reload();
  await paint.waitSettled();
  await openPen();
  await expect(page.getByRole('combobox', { name: 'Pen hand' })).toHaveValue('right');
});

function openPart({ page }: PaintPage, kind: string) {
  return page.locator(`[data-part-kind="${kind}"] button`).first().click();
}

function state({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getState());
}

async function stroke({ page }: PaintPage, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

/** The rectangle of the drawing's only frame. */
async function frame(paint: PaintPage) {
  return (await state(paint)).layers.find((layer) => layer.frame)!.frame!;
}

/** Where a document point of an upright view is on the page. */
async function screen(paint: PaintPage, point: { x: number; y: number }) {
  const { camera, canvas } = await state(paint);
  const box = (await paint.page.getByRole('main', { name: 'Drawing workspace' }).boundingBox())!;
  return {
    x: box.x + canvas.width / 2 + (point.x - camera.x) * camera.zoom,
    y: box.y + canvas.height / 2 + (point.y - camera.y) * camera.zoom
  };
}
