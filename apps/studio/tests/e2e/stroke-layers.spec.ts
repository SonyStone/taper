import { expect, test, type PaintPage } from './support/fixtures';
import { sampledBrushArchive } from './support/sampledBrush';

test('what is painted on a layer of strokes stays strokes, painted as on a layer of pixels', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'color.set', { color: '#ff0000' });
  await scribble(paint);
  const pixels = await layerPixels(paint);
  await dispatch(paint, 'layer.setVisibility', { id: 'layer-1', visible: false });
  await dispatch(paint, 'layer.addStrokes');
  await scribble(paint);
  const [red, eraser, again] = await strokes(paint);
  expect([red, eraser, again]).toMatchObject([
    { stroke: { color: '#ff0000', brush: { settings: { tool: 'brush' } } } }, { stroke: { brush: { settings: { tool: 'eraser' } } } },
    { stroke: { brush: { settings: { tool: 'brush' } } } }
  ]);
  const drawn = await layerPixels(paint);
  expect(difference(drawn, pixels)).toBeLessThan(0.05);

  // A stroke under the others moves, and what goes over it is painted again where it is now.
  await dispatch(paint, 'shape.configure', { kind: 'select' });
  await page.keyboard.press('u');
  await page.mouse.click(440, 200);
  await drag(paint, [440, 200], [440, 320]);
  expect(await cover(paint, 440, 200)).toBe(0);
  expect(await cover(paint, 440, 320)).toBeGreaterThan(0.9);
  await drag(paint, [440, 320], [440, 200]);
  expect(difference(await layerPixels(paint), drawn)).toBe(0);

  // Undone, redone and opened again it is the same, and stays strokes until it is turned into pixels.
  await page.keyboard.press('Control+z');
  await paint.waitSettled();
  expect(await cover(paint, 440, 320)).toBeGreaterThan(0.9);
  await page.reload();
  await paint.waitSettled();
  await page.keyboard.press('u');
  await page.mouse.click(440, 320);
  await drag(paint, [440, 320], [440, 200]);
  expect(difference(await layerPixels(paint), drawn)).toBe(0);
  await dispatch(paint, 'layer.rasterize');
  await paint.waitSettled();
  expect(await strokes(paint)).toEqual([]);
  expect(difference(await layerPixels(paint), drawn)).toBe(0);
});

test('a stroke takes its brush of images along with the drawing, whatever becomes of the brush', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  const { bytes } = await sampledBrushArchive('diamond', 'Diamond');
  await page.evaluate((bytes) => window.__paintDebug!.dispatch('brush.importFile', {
    file: new File([new Uint8Array(bytes)], 'diamond.paintbrush', { type: 'application/zip' })
  }), [...bytes]);
  await dispatch(paint, 'color.set', { color: '#ff0000' });
  await dispatch(paint, 'layer.addStrokes');
  await paint.waitSettled();
  await drag(paint, [420, 200], [720, 200]);
  expect(await strokes(paint)).toMatchObject([{ stroke: { brush: { images: [expect.stringMatching(/\w+/)] } } }]);
  const middle = await cover(paint, 570, 200);
  expect(middle).toBeGreaterThan(0.5);

  await dispatch(paint, 'brush.managePreset', { action: 'delete', id: 'diamond' });
  await paint.waitSettled();
  const file = await page.evaluate(() => window.__paintDebug!.exportPaintFile());
  await page.reload();
  await paint.waitSettled();
  await page.evaluate((file) => window.__paintDebug!.loadPaintFile(file), file);
  await paint.waitSettled();
  await dispatch(paint, 'shape.configure', { kind: 'select' });
  await page.keyboard.press('u');
  await page.mouse.click(570, 200);
  await drag(paint, [570, 200], [570, 300]);
  expect(await cover(paint, 570, 200)).toBe(0);
  expect(await cover(paint, 570, 300)).toBeCloseTo(middle, 1);

  // Another brush for it, at its own size.
  await page.getByRole('toolbar', { name: 'Shapes' }).getByRole('button', { name: 'Brush of the stroke' }).click();
  await page.getByRole('menuitem', { name: 'Soft round' }).or(page.getByRole('menuitemradio', { name: 'Soft round' })).click();
  await paint.waitSettled();
  expect(await strokes(paint)).toMatchObject([{ stroke: { width: 32, brush: { name: 'Soft round', images: [] } } }]);
});

test('the tools for lines work on strokes, and those that need pixels say that they do not', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'color.set', { color: '#ff0000' });
  await dispatch(paint, 'layer.addStrokes');
  await paint.waitSettled();
  // The pencil of shapes draws with the brush in use here.
  await dispatch(paint, 'shape.configure', { kind: 'pencil', width: 3 });
  await page.keyboard.press('u');
  await drag(paint, [420, 200], [720, 200]);
  expect(await strokes(paint)).toMatchObject([{ stroke: { width: 32, brush: { name: 'Soft round' } } }]);
  // Twice as wide in the middle, which presses the brush no harder but makes it larger.
  await page.keyboard.press('Shift+W');
  await drag(paint, [570, 205], [570, 237]);
  expect(await cover(paint, 570, 222)).toBeGreaterThan(0.5);

  // Mirrored by symmetry it is two strokes.
  const symmetry = { x: 0, y: 0, angle: 0, segments: 6, visible: true };
  await page.keyboard.press('b');
  await dispatch(paint, 'symmetry.configure', { ...symmetry, mode: 'horizontal' });
  await drag(paint, [420, 460], [520, 470]);
  await expect.poll(() => strokes(paint)).toHaveLength(3);
  expect(await cover(paint, 470, 465)).toBeGreaterThan(0.9);
  await dispatch(paint, 'symmetry.configure', { ...symmetry, mode: 'off' });

  // A transform of the layer paints them where it puts them.
  await dispatch(paint, 'transform.toggle');
  await dispatch(paint, 'transform.editPreview', { action: 'flip', axis: 'x' });
  await dispatch(paint, 'transform.confirm');
  await paint.waitSettled();
  expect([await cover(paint, 470, 465), await cover(paint, 670, 465)]).toEqual([0, expect.closeTo(0.95, 1)]);
  expect(await strokes(paint)).toHaveLength(3);
  await page.keyboard.press('Control+z');
  await paint.waitSettled();

  const eraser = page.getByRole('button', { name: 'Eraser', exact: true }).first();
  const fill = page.getByRole('button', { name: 'Fill', exact: true }).first();
  await expect(eraser).toBeEnabled();
  await expect(fill).toBeDisabled();
  await expect(fill).toHaveAttribute('title', 'Fill does not work on a layer of strokes');
  await dispatch(paint, 'tool.choose', { tool: 'fill' });
  await page.mouse.click(570, 400);
  await expect(page.getByText('holds strokes, which only brushes and erasers paint')).toBeVisible();

  // On a layer of shapes nothing is painted at all.
  await dispatch(paint, 'layer.add');
  await dispatch(paint, 'shape.configure', { kind: 'rect' });
  await page.keyboard.press('u');
  await drag(paint, [800, 300], [900, 400]);
  await expect(eraser).toBeDisabled();
  await expect(eraser).toHaveAttribute('title', 'Eraser does not work on a layer of shapes');
});

test('a stroke stays in view in every frame as the pen lifts and while it is dragged', async ({ paint }) => {
  const { page } = paint;
  const { mouse } = page;
  await paint.goto();
  await dispatch(paint, 'layer.addStrokes');
  await dispatch(paint, 'camera.navigate', { x: 0, y: 0, angle: 0, mirrored: false, zoom: 0.45 });
  await dispatch(paint, 'brush.setSize', { size: 120 });
  await paint.waitSettled();
  // A slow device, on which loading takes several frames.
  await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await mouse.move(300, 300);
  await mouse.down();
  await mouse.move(600, 300, { steps: 10 });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.evaluate(() => {
    const canvas = document.querySelector('main canvas') as HTMLCanvasElement;
    const probe = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
    const seen: number[] = [];
    Object.assign(window, { seen });
    const scale = canvas.width / canvas.clientWidth;
    const look = () => {
      probe.drawImage(canvas, 340 * scale, 304 * scale, 1, 1, 0, 0, 1, 1);
      seen.push(probe.getImageData(0, 0, 1, 1).data[0]!);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await mouse.move(800, 300, { steps: 10 });
  await mouse.up();
  await paint.waitSettled();
  // Along its course it covers the same place all the way.
  await dispatch(paint, 'shape.configure', { kind: 'select' });
  await page.keyboard.press('u');
  await mouse.click(700, 300);
  await mouse.move(700, 300);
  await mouse.down();
  for (let step = 0; step < 20; step++) {
    await mouse.move(700 - step, 300);
    await page.evaluate(() => new Promise(requestAnimationFrame));
  }

  await mouse.up();
  await paint.waitSettled();
  const seen = await page.evaluate(() => (window as unknown as { seen: number[] }).seen);
  expect(seen.length).toBeGreaterThan(30);
  // The dark paint, never the pale paper under it.
  expect(seen.filter((red) => red > 120)).toEqual([]);
});

/** A stroke, an eraser through it, and one over both. */
async function scribble(paint: PaintPage) {
  await dispatch(paint, 'tool.choose', { tool: 'brush' });
  await paint.waitSettled();
  await drag(paint, [420, 200], [700, 200]);
  await dispatch(paint, 'tool.choose', { tool: 'eraser' });
  await drag(paint, [570, 140], [570, 260]);
  await dispatch(paint, 'tool.choose', { tool: 'brush' });
  await drag(paint, [500, 160], [660, 240]);
}

async function strokes({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getState().layers.flatMap(({ shapes = [] }) => shapes));
}

/** The pixels of the active layer where the scribble is. */
async function layerPixels({ page }: PaintPage) {
  const data = await page.evaluate(async () => {
    const debug = window.__paintDebug!;
    return (await debug.readLayerPixels(debug.getState().activeId, { x: -250, y: -250, width: 360, height: 250 })).data;
  });
  return Buffer.from(data, 'base64');
}

function difference(a: Buffer, b: Buffer) {
  expect(a.length).toBe(b.length);
  expect(a.some((value) => value > 0)).toBe(true);
  return a.reduce((sum, value, index) => sum + Math.abs(value - b[index]!), 0) / a.length;
}

/** How much paint covers a point of the page, from 0 to 1. */
async function cover({ page }: PaintPage, x: number, y: number) {
  const data = await page.evaluate(async ([x, y]) => (
    await window.__paintDebug!.readComposedPixels({ x: Math.round(x! * devicePixelRatio), y: Math.round(y! * devicePixelRatio), width: 1, height: 1 })
  ).data, [x, y]);
  return Buffer.from(data, 'base64')[3]! / 255;
}

async function drag(paint: PaintPage, from: [number, number], to: [number, number]) {
  const { mouse } = paint.page;
  await mouse.move(...from);
  await mouse.down();
  await mouse.move(...to, { steps: 6 });
  await mouse.up();
  await paint.waitSettled();
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
