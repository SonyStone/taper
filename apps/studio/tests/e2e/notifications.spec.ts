// Covers: notifications, storage-lock, smoothness, brush, brush-library
import type { Locator, Page } from '@playwright/test';
import { expect, test, type PaintPage } from './support/fixtures';

const cards = (page: Page) => page.locator('[data-notice]:not([data-leaving])');

test('errors stack without hiding one another, open by their count or a mouse, and not by a pen passing over', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await fail(paint);
  await expect(cards(page)).toHaveCount(2);
  const front = cards(page).last();
  await settled(page);
  const closed = await heights(page);
  expect(closed).toBeLessThan(110);
  const { x, y } = await middle(front);

  const client = await page.context().newCDPSession(page);
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', pointerType: 'pen', x, y });
  await settled(page);
  expect(await heights(page)).toBe(closed);

  await page.mouse.move(x - 40, y);
  await page.mouse.move(x, y + 1, { steps: 4 });
  await expect.poll(() => heights(page)).toBeGreaterThan(closed + 40);
  await page.mouse.move(x, y + 500);
  await expect.poll(() => heights(page)).toBe(closed);

  await page.getByRole('button', { name: 'Show all 2 errors' }).click();
  await page.mouse.move(x, y + 500);
  await settled(page);
  expect(await heights(page)).toBeGreaterThan(closed + 40);
  await page.mouse.click(x, y + 500);
  await expect.poll(() => heights(page)).toBe(closed);

  // Each is closed by itself.
  await page.getByRole('button', { name: 'Show all 2 errors' }).click();
  const empty = page.getByRole('alert').filter({ hasText: 'The active layer is empty.' });
  await empty.getByRole('button', { name: 'Close' }).click();
  await expect(empty).toHaveCount(0);
  await expect(cards(page)).toHaveCount(1);
});

test('a stroke on a hidden layer is explained on the board of a tablet, with the way to show the layer', async ({ paint }) => {
  const { page } = paint;
  await page.setViewportSize({ width: 1646, height: 1029 });
  await paint.goto();
  await dispatch(page, 'tool.choose', { tool: 'brush' });
  await stroke(page);
  await paint.waitSettled();
  expect(await dispatch(page, 'layer.setVisibility', { visible: false })).toMatchObject({ status: 'committed' });
  const visible = () => page.evaluate(() => window.__paintDebug!.getState().layers[0]!.visible);
  await expect.poll(visible).toBe(false);
  await stroke(page);

  const hint = page.getByRole('status').filter({ hasText: 'is hidden, so it cannot be painted on' });
  const show = hint.getByRole('button', { name: 'Show layer' });
  await expect(show).toBeInViewport({ ratio: 1 });
  await show.click();
  await expect.poll(visible).toBe(true);
  await expect(hint).toHaveCount(0);
});

test('an error stays in sight as something passing comes after it', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await fail(paint);
  await dispatch(page, 'smoothness.mark');
  const [error, word] = [page.getByRole('alert').last(), page.getByRole('status').filter({ hasText: 'Noted in the smoothness log' })];
  await expect(word).toBeInViewport({ ratio: 1 });
  await settled(page);
  const [above, below] = [(await error.boundingBox())!, (await word.boundingBox())!];
  expect(above.y + above.height).toBeLessThan(below.y);
  // The count is that of the errors.
  await expect(error.getByRole('button', { name: 'Show all 2 errors' })).toBeVisible();
  await expect(word.getByRole('button')).toHaveCount(1);
});

test('cards leave the sliders of a phone free', async ({ paint }) => {
  const { page } = paint;
  await page.setViewportSize({ width: 390, height: 800 });
  await paint.goto();
  await dispatch(page, 'workspace.switch', { id: 'procreate' });
  await fail(paint);
  await dispatch(page, 'smoothness.mark');
  await expect(cards(page)).toHaveCount(3);
  await settled(page);
  const right = await page.locator('[data-panel="pc-sliders"]').evaluate((panel) => panel.getBoundingClientRect().right);
  for (const card of await cards(page).all()) {
    expect((await card.boundingBox())!.x).toBeGreaterThanOrEqual(right);
  }
});

test('an error goes by itself once what failed works', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  paint.expectErrors([{ message: 'The active layer is empty.' }]);
  await dispatch(page, 'transform.toggle');
  const alert = page.getByRole('alert').filter({ hasText: 'The active layer is empty.' });
  await expect(alert).toBeVisible();
  await stroke(page);
  await paint.waitSettled();
  await expect(alert).toBeVisible();
  await dispatch(page, 'transform.toggle');
  await expect(alert).toHaveCount(0);
});

test('a drawing that could not be saved says so until the next save goes through', async ({ paint }) => {
  const { page } = paint;
  await paint.goto('main');
  paint.expectErrors([{ message: 'No room.' }]);
  await page.evaluate(() => {
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'documents') {
        IDBObjectStore.prototype.put = put;
        throw new Error('No room.');
      }

      return put.apply(this, args);
    };
  });
  await stroke(page);
  const alert = page.getByRole('alert', { name: 'The drawing is not saved' });
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('No room.');
  await dispatch(page, 'layer.add');
  await expect(alert).toHaveCount(0);
  expect(await page.evaluate(() => window.__paintDebug!.getState().saveState)).toBe('saved');
});

test('nothing comes, goes or moves while the pen draws', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await page.mouse.move(500, 500);
  await page.mouse.down();
  await page.mouse.move(600, 520, { steps: 4 });
  await dispatch(page, 'smoothness.mark');
  await page.mouse.move(700, 540, { steps: 4 });
  await expect(cards(page)).toHaveCount(0);
  await page.mouse.up();
  await expect(cards(page).filter({ hasText: 'Noted in the smoothness log' })).toBeVisible();

  await page.mouse.move(500, 600);
  await page.mouse.down();
  await page.mouse.move(600, 620, { steps: 4 });
  const running = () => page.evaluate(() => document.getAnimations().filter((animation) =>
    animation.playState === 'running' && (animation as CSSAnimation).effect instanceof KeyframeEffect &&
    (animation.effect as KeyframeEffect).target?.closest('[data-notice]')).length);
  expect(await running()).toBe(0);
  await page.mouse.up();
});

test('cards move by transform and opacity alone, and only fade for those who asked for less motion', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  /** The properties that cards animate as one comes, over another. */
  const animated = async () => {
    await dispatch(page, 'smoothness.mark');
    await settled(page);
    return page.evaluate(async () => {
      const seen = new Set<string>();
      const note = (event: TransitionEvent) => {
        if ((event.target as Element).closest('[data-notice]')) {
          seen.add(event.propertyName);
        }
      };
      document.addEventListener('transitionrun', note);
      const broken = await window.__paintDebug!.dispatch('file.import', { file: new File(['no drawing'], 'Broken.paint') });
      while (!document.querySelector('[role="alert"][data-notice]')) {
        await new Promise(requestAnimationFrame);
      }

      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      document.removeEventListener('transitionrun', note);
      return { seen: [...seen].sort(), reason: 'reason' in broken ? broken.reason : '' };
    });
  };
  const { seen, reason } = await animated();
  paint.expectErrors([{ message: reason }]);
  expect(seen).toEqual(['opacity', 'transform']);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await paint.waitSettled();
  expect((await animated()).seen).toEqual(['opacity']);
});

test('a question stands in the middle, has the focus and keeps the keyboard until it is answered', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await stroke(page);
  await paint.waitSettled();
  const other = await page.context().newPage();
  await other.goto('/');
  const question = other.getByRole('alertdialog', { name: 'This drawing is open in another tab' });
  await expect(question).toBeVisible();
  const here = question.getByRole('button', { name: 'Draw here' });
  await expect(here).toBeFocused();
  await settled(other);
  const box = (await question.boundingBox())!;
  const view = other.viewportSize()!;
  expect(Math.abs(box.x + box.width / 2 - view.width / 2)).toBeLessThan(1);
  expect(Math.abs(box.y + box.height / 2 - view.height / 2)).toBeLessThan(1);

  await other.keyboard.press('Tab');
  await expect(question.getByRole('button', { name: 'Gallery' })).toBeFocused();
  await other.keyboard.press('Tab');
  await expect(here).toBeFocused();
  await other.keyboard.press('Escape');
  await expect(question).toBeVisible();
  // Nothing behind it can be pressed.
  const reached = await other.evaluate(() => document.elementFromPoint(20, 20)?.closest('button') ?? null);
  expect(reached).toBeNull();

  await other.keyboard.press('Enter');
  await expect(question).toHaveCount(0);
  await expect(page.getByRole('alertdialog', { name: 'This drawing was opened in another tab' })).toBeVisible();
});

test('a deleted brush can be brought back for as long as that is offered, and is gone after', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await page.locator('[data-part-kind="action:brush-editor"] button').first().click();
  const panel = page.locator('[data-brush-panel]');
  await panel.getByRole('button', { name: 'Save as new brush' }).click();
  await panel.getByRole('textbox').first().fill('Wet ink');
  await page.keyboard.press('Enter');
  const preset = () => page.evaluate(() => window.__paintDebug!.getState().brush.name);
  await expect.poll(preset).toBe('Wet ink');
  await panel.getByRole('button', { name: 'Brushes', exact: true }).click();
  const listed = panel.getByRole('option', { name: 'Wet ink' });
  await expect(listed).toBeVisible();

  const offer = cards(page).filter({ hasText: 'Wet ink deleted' });
  await panel.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(listed).toHaveCount(0);
  await offer.getByRole('button', { name: 'Undo' }).click();
  await expect(offer).toHaveCount(0);
  await expect.poll(preset).toBe('Wet ink');
  await expect(listed).toBeVisible();

  await panel.getByRole('button', { name: 'Delete', exact: true }).click();
  // The library closes with a press beside it, but the offer to undo stays.
  await page.mouse.click(700, 600);
  await expect(panel).toHaveCount(0);
  await expect(offer).toBeVisible();
  await offer.getByRole('button', { name: 'Close' }).click();
  await page.reload();
  await paint.waitSettled();
  await page.locator('[data-part-kind="action:brushes"] button').first().click();
  await expect(panel.getByRole('option').first()).toBeVisible();
  await expect(listed).toHaveCount(0);
});

test('the layout editor moves the place of notifications, which stays on the screen and goes with the workspace', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(page, 'studio.editLayout');
  const handle = page.getByRole('button', { name: 'Place of notifications' });
  const from = await middle(handle);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  // Far beyond the corner.
  await page.mouse.move(300, 500, { steps: 6 });
  await page.mouse.move(-400, 2000, { steps: 4 });
  await page.mouse.up();
  const corner = (await handle.boundingBox())!;
  const view = page.viewportSize()!;
  expect(corner.x).toBeGreaterThanOrEqual(0);
  expect(corner.y + corner.height).toBeLessThanOrEqual(view.height);
  await page.keyboard.press('ArrowUp');
  await expect.poll(async () => (await handle.boundingBox())!.y).toBeLessThan(corner.y);
  await dispatch(page, 'studio.exitEdit');
  await expect(handle).toHaveCount(0);

  await page.reload();
  await paint.waitSettled();
  await fail(paint);
  await settled(page);
  const last = cards(page).last();
  const box = (await last.boundingBox())!;
  expect(box.x).toBe(corner.x);
  expect(box.y).toBeGreaterThan(view.height / 2);

  // Turned or made small, everything is still there, and the cards still grow away from the edge.
  for (const size of [{ width: 720, height: 1100 }, { width: 380, height: 560 }]) {
    await page.setViewportSize(size);
    await page.getByRole('button', { name: 'Show all 2 errors' }).click();
    await settled(page);
    for (const card of await cards(page).all()) {
      const { x, y, width, height } = (await card.boundingBox())!;
      expect(Math.min(x, y)).toBeGreaterThanOrEqual(0);
      expect(x + width).toBeLessThanOrEqual(size.width);
      expect(y + height).toBeLessThanOrEqual(size.height);
    }

    await page.getByRole('button', { name: 'Show the latest only' }).click();
  }

  await page.setViewportSize(view);
  await dispatch(page, 'workspace.switch', { id: 'procreate' });
  await expect.poll(async () => (await last.boundingBox())!.y).toBeLessThan(view.height / 2);
});

test('the Menu lists what was told', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(page, 'smoothness.mark');
  await fail(paint);
  await dispatch(page, 'studio.openCatalog', { target: 'interface' });
  await page.getByRole('dialog', { name: 'Menu' }).locator('[data-item="notifications"]').click();
  const list = page.getByRole('list', { name: 'Past notifications' });
  await expect(list.getByRole('listitem')).toHaveText([/JSON|drawing/, /The active layer is empty\./, /Noted in the smoothness log/]);
  await page.getByRole('region', { name: 'Notifications' }).getByRole('button', { name: 'Clear' }).click();
  await expect(list).toHaveCount(0);
});

/** Two failures of different causes. */
async function fail(paint: PaintPage) {
  const { page } = paint;
  await dispatch(page, 'transform.toggle');
  const broken = await page.evaluate(() => window.__paintDebug!.dispatch('file.import', { file: new File(['no drawing'], 'Broken.paint') }));
  paint.expectErrors([{ message: 'The active layer is empty.' }, { message: 'reason' in broken ? broken.reason : '' }]);
}

function dispatch(page: Page, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}

async function stroke(page: Page) {
  await page.mouse.move(420, 360);
  await page.mouse.down();
  await page.mouse.move(700, 420, { steps: 6 });
  await page.mouse.up();
}

/** From the top of the first card to the bottom of the last, in CSS pixels. */
function heights(page: Page) {
  return cards(page).evaluateAll((elements) => {
    const boxes = elements.map((element) => element.getBoundingClientRect());
    return Math.round(Math.max(...boxes.map(({ bottom }) => bottom)) - Math.min(...boxes.map(({ top }) => top)));
  });
}

async function middle(card: Locator) {
  const { x, y, width, height } = (await card.boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
}

/** Waits until the cards lie where they are going to. */
function settled(page: Page) {
  return page.evaluate(async () => {
    const all = [...document.querySelectorAll('[data-notice]')].flatMap((card) => card.getAnimations());
    await Promise.all(all.map(({ finished }) => finished.catch(() => {})));
  });
}
