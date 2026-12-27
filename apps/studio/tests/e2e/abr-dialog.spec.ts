import { expect, test } from './support/fixtures';

test('the editor fits inside the Taper dialog instead of the whole viewport', async ({ paint }) => {
  const { page } = paint;
  await page.setViewportSize({ width: 1000, height: 700 });
  await paint.goto('worker');
  await page.evaluate(() => window.__paintDebug!.dispatch('studio.openAbrViewer'));
  const dialog = page.getByRole('dialog', { name: 'ABR brush editor' });
  const status = dialog.getByRole('status');
  await expect(status).toBeVisible();

  const dialogBox = (await dialog.boundingBox())!;
  const statusBox = (await status.boundingBox())!;
  await paint.assertNoUnexpectedErrors();
  expect(statusBox.y + statusBox.height).toBeLessThanOrEqual(dialogBox.y + dialogBox.height);
});
