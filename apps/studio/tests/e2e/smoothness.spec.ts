// Covers: smoothness
import { expect, test } from './support/fixtures';

test('what took long is kept on the device until that is turned off, with numbers of the drawing and nothing else', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  const run = (id: string, params?: unknown) => page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
  const kept = () => page.evaluate(async () => {
    // Opening it before the page has would make an empty one.
    if (!(await indexedDB.databases()).some(({ name }) => name === 'taper-smoothness')) {
      return { sessions: [], moments: [] };
    }

    const open = indexedDB.open('taper-smoothness');
    const database = await new Promise<IDBDatabase>((resolve, reject) => { open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); });
    const all = (name: string) => new Promise<Record<string, unknown>[]>((resolve) => {
      const request = database.transaction(name).objectStore(name).getAll();
      request.onsuccess = () => resolve(request.result);
    });
    const found = { sessions: await all('sessions'), moments: await all('moments') };
    database.close();
    return found;
  });
  const { x, y, width, height } = (await page.locator('main canvas').first().boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width / 2 + 200, y + height / 2 + 60, { steps: 30 });
  await page.mouse.up();
  await paint.waitSettled();
  await run('smoothness.mark');
  await expect.poll(async () => (await kept()).sessions.at(-1)?.activities).toMatchObject({ stroke: { movements: 1 } });
  const { sessions, moments } = await kept();
  expect(moments.at(-1)).toMatchObject({ kind: 'mark', recent: [{ activity: 'stroke' }], drawing: { layers: 1, tool: 'brush', brush: { kind: expect.any(String) } } });
  expect((sessions[0]!.activities as { stroke: { frames: number } }).stroke.frames).toBeGreaterThan(0);

  // It goes on after a reload, which is no crash.
  await page.reload();
  await paint.waitSettled();
  await expect.poll(async () => (await kept()).sessions.length).toBe(2);
  expect((await kept()).sessions[1]).not.toHaveProperty('after');
  await run('smoothness.toggle');
  await run('smoothness.clear');
  await run('smoothness.mark');
  await expect.poll(kept).toEqual({ sessions: [], moments: [] });
});
