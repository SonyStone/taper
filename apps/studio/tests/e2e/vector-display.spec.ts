// Covers: shapes
import { expect, test, type PaintPage } from './support/fixtures';

for (const pixels of [false, true]) {
  test(`a shape stays in view in every frame while a point of it is dragged, shown ${pixels ? 'as pixels' : 'from its curves'}`, async ({ paint }) => {
    const { page } = paint;
    const { mouse } = page;
    await paint.goto();
    // From afar, where views show layers through smaller pictures of them.
    await dispatch(paint, 'camera.navigate', { ...(await state(paint)).camera, zoom: 0.45 });
    await dispatch(paint, 'shape.configure', { kind: 'ellipse', filled: true, stroked: false });
    await page.keyboard.press('u');
    await drag(paint, [300, 120], [760, 560]);
    await dispatch(paint, 'shape.edit', { action: 'look', layerId: (await state(paint)).activeId, pixels, hard: false });
    await page.keyboard.press('p');
    await mouse.click(760, 340);
    await paint.waitSettled();
    // A slow device, on which loading takes several frames.
    await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.evaluate(() => {
      const canvas = document.querySelector('main canvas') as HTMLCanvasElement;
      const probe = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
      const seen: number[] = [];
      Object.assign(window, { seen });
      const scale = canvas.width / canvas.clientWidth;
      const look = () => {
        probe.drawImage(canvas, 420 * scale, 340 * scale, 1, 1, 0, 0, 1, 1);
        seen.push(probe.getImageData(0, 0, 1, 1).data[0]!);
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await mouse.move(760, 340);
    await mouse.down();
    for (let step = 0; step < 40; step++) {
      await mouse.move(760 + Math.sin(step / 4) * 60, 340 + step);
      await page.evaluate(() => new Promise(requestAnimationFrame));
    }

    await mouse.up();
    await paint.waitSettled();
    const seen = await page.evaluate(() => (window as unknown as { seen: number[] }).seen);
    expect(seen.length).toBeGreaterThan(30);
    // The dark paint far from the point, never the pale paper under it.
    expect(seen.filter((red) => red > 100)).toEqual([]);
  });
}

test('shapes are as sharp as the screen at any zoom, and the layer can show its pixels or hard edges instead', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'shape.configure', { kind: 'ellipse', filled: true, stroked: false });
  await page.keyboard.press('u');
  await drag(paint, [545, 295], [555, 305]);
  const [, , , , left, top] = (await state(paint)).layers.find(({ shapes }) => shapes)!.shapes![0]!.matrix;
  await dispatch(paint, 'camera.navigate', { ...(await state(paint)).camera, x: left + 5, y: top + 5, zoom: 24 });
  await dispatch(paint, 'shape.deselect');
  await dispatch(paint, 'tool.choose', { tool: 'brush' });
  await paint.waitSettled();
  /** How many pixels in the middle of the canvas are paint, and how many between it and the paper, both with a faint grid. */
  const shades = async () => {
    const data = await page.evaluate(() => new Promise<number[]>((resolve) => requestAnimationFrame(() => {
      const canvas = document.querySelector('main canvas') as HTMLCanvasElement;
      const side = (300 * canvas.width) / canvas.clientWidth;
      const copy = new OffscreenCanvas(side, side).getContext('2d')!;
      copy.drawImage(canvas, (side - canvas.width) / 2, (side - canvas.height) / 2);
      const { data } = copy.getImageData(0, 0, side, side);
      resolve(Array.from({ length: data.length / 4 }, (_, index) => data[index * 4]!));
    })));
    return { edge: data.filter((red) => red > 90 && red < 205).length, inside: data.filter((red) => red <= 90).length };
  };
  const sharp = await shades();
  expect(sharp.inside).toBeGreaterThan(20_000);
  // About one pixel all around a circle of 240.
  expect(sharp.edge).toBeLessThan(2_500);

  await page.getByRole('button', { name: 'Layer properties for Shapes' }).click();
  await page.getByRole('button', { name: 'Open Shapes' }).click();
  const [pixels, smooth] = [page.getByRole('button', { name: 'Show pixels' }), page.getByRole('button', { name: 'Smooth edges' })];
  await expect(pixels).toHaveAttribute('aria-pressed', 'false');
  await expect(smooth).toHaveAttribute('aria-pressed', 'true');
  await smooth.click();
  await expect(smooth).toHaveAttribute('aria-pressed', 'false');
  await paint.waitSettled();
  expect((await shades()).edge).toBe(0);
  await smooth.click();
  await pixels.click();
  await expect(pixels).toHaveAttribute('aria-pressed', 'true');
  await paint.waitSettled();
  // The pixels of the drawing, each many of the screen's.
  expect((await shades()).edge).toBeGreaterThan(sharp.edge * 4);

  const look = async () => (await state(paint)).layers.find(({ shapes }) => shapes)!.shapeLook;
  await dispatch(paint, 'history.undo');
  expect(await look()).toBeUndefined();
  await dispatch(paint, 'history.redo');
  await paint.waitSettled();
  await page.reload();
  await paint.waitSettled();
  expect(await look()).toEqual({ pixels: true });
});

async function drag(paint: PaintPage, from: [number, number], to: [number, number]) {
  const { mouse } = paint.page;
  await mouse.move(...from);
  await mouse.down();
  await mouse.move(...to, { steps: 6 });
  await mouse.up();
  await paint.waitSettled();
}

function state({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getState());
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
