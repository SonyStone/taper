import { readFile } from 'node:fs/promises';
import { expect, test, type PaintPage } from './support/fixtures';

test('a new drawing leaves the one before in the gallery, which opens again with its undo history', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await stroke(paint);
  const first = await hash(paint);

  await another(paint, () => fileCommand(paint, 'New drawing'));
  expect((await state(paint)).canUndo).toBe(false);
  expect(await hash(paint)).not.toBe(first);
  // The tool in hand stays; only the drawing is another one.
  await stroke(paint, 120);
  await stroke(paint, 160);
  const second = await hash(paint);

  await fileCommand(paint, 'Gallery');
  const gallery = page.getByRole('region', { name: 'Gallery' });
  await expect(gallery.getByRole('button', { name: /^Open / })).toHaveCount(2);
  // Both cards show their paint, not just the paper.
  await expect(gallery.locator('img')).toHaveCount(2);
  // The card for a new drawing is as large as the others, and in a low window the rows scroll rather than close up.
  const view = page.viewportSize()!;
  await page.setViewportSize({ width: 420, height: 400 });
  await expect(async () => {
    const [blank, one, two] = await gallery.getByRole('listitem').evaluateAll((cards) =>
      cards.map((card) => { const { top, bottom, width, height } = card.getBoundingClientRect(); return { top, bottom, size: `${width}x${height}` }; })
    );
    expect([one!.size, two!.size]).toEqual([blank!.size, blank!.size]);
    expect(two!.top).toBeGreaterThan(blank!.bottom);
  }).toPass();
  await page.setViewportSize(view);
  await another(paint, () => gallery.getByRole('button', { name: /^Open / }).nth(1).click());
  await expect(gallery).toHaveCount(0);
  await expect.poll(() => hash(paint)).toBe(first);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await state(paint)).canRedo).toBe(true);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(() => hash(paint)).toBe(first);

  // The address keeps the drawing over a reload, and the other one is still there.
  await page.reload();
  await paint.waitSettled();
  expect(await hash(paint)).toBe(first);
  await fileCommand(paint, 'Gallery');
  await another(paint, () => gallery.getByRole('button', { name: /^Open / }).nth(0).click());
  await expect.poll(() => hash(paint)).toBe(second);
});

test('an opened file becomes a drawing of its own, named after it, and a broken one leaves nothing', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await stroke(paint);
  const first = await hash(paint);
  const [download] = await Promise.all([page.waitForEvent('download'), fileCommand(paint, 'Save drawing')]);
  const buffer = await readFile(await download.path());
  await stroke(paint, 150);
  const changed = await hash(paint);

  await another(paint, () => openFile(paint, { name: 'Harbour.paint', mimeType: 'application/octet-stream', buffer }));
  await expect.poll(() => hash(paint)).toBe(first);
  await fileCommand(paint, 'Gallery');
  const gallery = page.getByRole('region', { name: 'Gallery' });
  await expect(gallery.getByRole('button', { name: 'Open Harbour' })).toHaveAttribute('aria-current', 'true');
  await another(paint, () => gallery.getByRole('button', { name: 'Open Untitled' }).click());
  await expect.poll(() => hash(paint)).toBe(changed);

  await openFile(paint, { name: 'Broken.paint', mimeType: 'application/octet-stream', buffer: Buffer.from('no drawing') });
  await expect(page.getByRole('alert')).toBeVisible();
  await expect.poll(() => hash(paint)).toBe(changed);
  await page.getByRole('alert').getByRole('button').last().click();
  await fileCommand(paint, 'Gallery');
  await expect(gallery.getByRole('button', { name: /^Open / })).toHaveCount(2);
  expect(await databases(paint)).toHaveLength(2);
});

test('drawings are named, copied and deleted for good, the open one too', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await stroke(paint);
  const first = await hash(paint);
  await fileCommand(paint, 'Gallery');
  const gallery = page.getByRole('region', { name: 'Gallery' });
  await gallery.getByRole('button', { name: 'More about Untitled' }).click();
  await gallery.getByRole('button', { name: 'Rename' }).click();
  await gallery.getByRole('textbox', { name: 'Drawing name' }).fill('Lighthouse');
  await page.keyboard.press('Enter');
  await gallery.getByRole('button', { name: 'More about Lighthouse' }).click();
  await gallery.getByRole('button', { name: 'Duplicate' }).click();
  await expect(gallery.getByRole('button', { name: 'Open Lighthouse copy' })).toBeVisible();

  // Escape in the name field gives the name up, and only the next one closes the gallery.
  await gallery.getByRole('button', { name: 'More about Lighthouse copy' }).click();
  await gallery.getByRole('button', { name: 'Rename' }).click();
  await gallery.getByRole('textbox', { name: 'Drawing name' }).fill('Nothing');
  await page.keyboard.press('Escape');
  await expect(gallery.getByRole('button', { name: 'Open Lighthouse copy' })).toBeVisible();

  // Deleting the open drawing opens the other one.
  await gallery.getByRole('button', { name: 'More about Lighthouse', exact: true }).click();
  await gallery.getByRole('button', { name: 'Delete' }).click();
  await gallery.getByRole('group', { name: 'Delete Lighthouse?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(gallery.getByRole('button', { name: /^Open / })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(gallery).toHaveCount(0);
  await opened(paint);
  await expect.poll(() => hash(paint)).toBe(first);
  expect(await databases(paint)).toHaveLength(1);

  // Even the last one can go: a new empty drawing takes its place.
  await fileCommand(paint, 'Gallery');
  await gallery.getByRole('button', { name: 'More about Lighthouse copy' }).click();
  await gallery.getByRole('button', { name: 'Delete' }).click();
  await gallery.getByRole('group', { name: 'Delete Lighthouse copy?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(gallery.getByRole('button', { name: 'Open Untitled' })).toBeVisible();
  await page.keyboard.press('Escape');
  await opened(paint);
  expect((await state(paint)).canUndo).toBe(false);
  await expect.poll(async () => (await databases(paint)).length).toBe(1);
});

test('two tabs draw in two drawings, and a link to a drawing that is gone says so', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await stroke(paint);
  const first = await hash(paint);

  // The other tab finds the same drawing busy, and makes one of its own.
  const other = await page.context().newPage();
  await other.goto('/');
  await expect(other.getByRole('alertdialog')).toContainText('open in another tab');
  await other.getByRole('alertdialog').getByRole('button', { name: 'Gallery' }).click();
  await other.getByRole('region', { name: 'Gallery' }).getByRole('button', { name: 'New drawing' }).click();
  await expect(other.getByRole('alertdialog')).toHaveCount(0);
  await expect.poll(() => state({ page: other }).then(({ ready }) => ready)).toBe(true);
  // This tab hears of it, and cannot delete it while it is open there.
  await fileCommand(paint, 'Gallery');
  const gallery = page.getByRole('region', { name: 'Gallery' });
  await expect(gallery.getByRole('button', { name: /^Open / })).toHaveCount(2);
  const link = other.url();
  await gallery.getByRole('button', { name: /^More about / }).nth(0).click();
  await gallery.getByRole('button', { name: 'Delete' }).click();
  const confirm = gallery.getByRole('group').getByRole('button', { name: 'Delete' });
  await confirm.click();
  await expect(gallery.getByRole('alert')).toContainText('open in another tab');
  await expect(gallery.getByRole('button', { name: /^Open / })).toHaveCount(2);
  await other.close();
  await confirm.click();
  await expect(gallery.getByRole('button', { name: /^Open / })).toHaveCount(1);

  await page.goto(link);
  await expect(page.getByText('The linked drawing is not on this device.')).toBeVisible();
  await paint.waitSettled();
  expect(await hash(paint)).toBe(first);
});

async function fileCommand({ page }: Pick<PaintPage, 'page'>, name: string) {
  await page.locator('[data-part-kind="action:file"] button').first().click();
  await page.getByRole('menuitem', { name }).click();
}

async function openFile(paint: PaintPage, file: { name: string; mimeType: string; buffer: Buffer }) {
  const [chooser] = await Promise.all([paint.page.waitForEvent('filechooser'), fileCommand(paint, 'Open drawing')]);
  await chooser.setFiles(file);
}

/** Runs `open`, which puts another drawing in place of the open one, until that one is there; the address names it. */
async function another(paint: PaintPage, open: () => Promise<unknown>) {
  const before = paint.page.url();
  await open();
  await expect.poll(() => paint.page.url()).not.toBe(before);
  await opened(paint);
}

/** Waits for the engine that took over, whose drawing is loaded and saved. */
async function opened(paint: PaintPage) {
  await expect.poll(async () => (await state(paint)).ready).toBe(true);
  await paint.waitSettled();
}

async function stroke(paint: PaintPage, down = 0) {
  await paint.page.mouse.move(420, 260 + down);
  await paint.page.mouse.down();
  await paint.page.mouse.move(760, 320 + down, { steps: 8 });
  await paint.page.mouse.up();
  await paint.waitSettled();
}

function state({ page }: Pick<PaintPage, 'page'>) {
  return page.evaluate(() => window.__paintDebug!.getState());
}

function hash({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getDocumentHash());
}

/** The storages that hold drawings. */
function databases({ page }: PaintPage) {
  return page.evaluate(async () =>
    (await indexedDB.databases()).map(({ name }) => name!).filter((name) => /^paint-(?:studio|drawing-)/.test(name))
  );
}
