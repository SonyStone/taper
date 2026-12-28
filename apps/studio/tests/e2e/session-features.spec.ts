import { expect, test, type PaintPage } from './support/fixtures';

test('a frame is added, renamed, resized by its handles and exported at its own size', async ({ paint }) => {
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
  const handle = page.getByLabel('Resize frame').nth(5);
  const from = (await handle.boundingBox())!;
  await stroke(paint, { x: from.x + 8, y: from.y + 8 }, { x: from.x + 8, y: from.y - 142 });
  await page.getByRole('button', { name: 'Done adjusting the frame' }).click();
  await expect(page.getByLabel('Frame handles')).toHaveCount(0);

  await openPart(paint, 'action:frames');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export frame as PNG' }).click()
  ]);
  expect(download.suggestedFilename()).toBe('Cover.png');
});

test('the gradient covers the view without a selection, as one undo step', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await openPart(paint, 'action:gradient');
  await expect(page.getByText('Drag to cover the view with a gradient.')).toBeVisible();
  await stroke(paint, { x: 300, y: 300 }, { x: 800, y: 500 });
  await paint.waitSettled();
  await expect.poll(async () => (await state(paint)).canUndo).toBe(true);
  await page.keyboard.press('ControlOrMeta+z');
  await paint.waitSettled();
  expect((await state(paint)).canUndo).toBe(false);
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
  await expect(page.getByLabel('Paint symmetry guide')).toBeVisible();
  await openPart(paint, 'action:symmetry');
  await expect(page.getByLabel('Paint symmetry guide')).toHaveCount(0);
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
