// Covers: shapes, stroke-layers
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
  await importBrush(paint, 'diamond');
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
  await expect(page.getByText('holds strokes, which only brushes paint')).toBeVisible();

  // On a layer of shapes nothing is painted at all.
  await dispatch(paint, 'layer.add');
  await dispatch(paint, 'shape.configure', { kind: 'rect' });
  await page.keyboard.press('u');
  await drag(paint, [800, 300], [900, 400]);
  await expect(eraser).toBeDisabled();
  await expect(eraser).toHaveAttribute('title', 'Eraser does not work on a layer of shapes');
});

test('a stroke stays in view in every frame as the pen lifts, while it is dragged and once that is given up', async ({ paint }) => {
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
  await watchPixel(paint, 340, 304);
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
  // What a drag showed goes, and the stroke of the drawing is there at once.
  const [stroke] = await strokes(paint);
  const layerId = await page.evaluate(() => window.__paintDebug!.getState().activeId);
  for (let round = 1; round < 6; round++) {
    await dispatch(paint, 'shape.edit', { action: 'preview', layerId, shapes: [{ ...stroke!, matrix: [1, 0, 0, 1, stroke!.matrix[4] + round, 0] }] });
    await dispatch(paint, 'shape.edit', { action: 'cancel' });
    await page.evaluate(() => new Promise(requestAnimationFrame));
  }

  await paint.waitSettled();
  const seen = await page.evaluate(() => (window as unknown as { seen: number[] }).seen);
  expect(seen.length).toBeGreaterThan(30);
  // The dark paint, never the pale paper under it.
  expect(seen.filter((red) => red > 120)).toEqual([]);
});

test('a stroke of very many marks stays in view while it is painted as the one to keep', async ({ paint }) => {
  const { page } = paint;
  const { mouse } = page;
  await paint.goto();
  // Marks far closer than the brush is wide, as those of a pencil, take longer than a frame to paint.
  await importBrush(paint, 'dense', 0.01);
  await dispatch(paint, 'brush.setSize', { size: 24 });
  await dispatch(paint, 'layer.addStrokes');
  await paint.waitSettled();
  await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await mouse.move(300, 300);
  await mouse.down();
  for (const y of [320, 300, 320, 300, 320]) {
    await mouse.move(800, y, { steps: 6 });
    await mouse.move(300, y, { steps: 6 });
  }

  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await watchPixel(paint, 550, 310);
  await mouse.up();
  await paint.waitSettled();
  const seen = await page.evaluate(() => (window as unknown as { seen: number[] }).seen);
  expect(seen.length).toBeGreaterThan(3);
  expect(seen.filter((red) => red > 120)).toEqual([]);
});

/** Takes up a brush whose tip is an image; see `sampledBrushArchive`. */
async function importBrush({ page }: PaintPage, id: string, spacing?: number) {
  const { bytes } = await sampledBrushArchive(id, id, spacing);
  await page.evaluate(([bytes, id]) => window.__paintDebug!.dispatch('brush.importFile', {
    file: new File([new Uint8Array(bytes)], `${id}.paintbrush`, { type: 'application/zip' })
  }), [[...bytes], id] as const);
}

/** Notes in `window.seen` how much red a point of the page has in every frame from now on. */
async function watchPixel({ page }: PaintPage, x: number, y: number) {
  await page.evaluate(([x, y]) => {
    const canvas = document.querySelector('main canvas') as HTMLCanvasElement;
    const probe = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
    const seen: number[] = [];
    Object.assign(window, { seen });
    const scale = canvas.width / canvas.clientWidth;
    const look = () => {
      probe.drawImage(canvas, x! * scale, y! * scale, 1, 1, 0, 0, 1, 1);
      seen.push(probe.getImageData(0, 0, 1, 1).data[0]!);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, [x, y]);
}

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
async function layerPixels({ page }: PaintPage, y = -250) {
  const data = await page.evaluate(async (y) => {
    const debug = window.__paintDebug!;
    return (await debug.readLayerPixels(debug.getState().activeId, { x: -250, y, width: 360, height: 250 })).data;
  }, y);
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

for (const [name, id] of [['Smudge', 'builtin:smudge'], ['Blur', 'builtin:blur'], ['Sharpen', 'builtin:sharpen'], ['the Mixer Brush', 'builtin:mixer']] as const) {
  test(`${name} changes the strokes under it as pixels, and again once those are changed`, async ({ paint }) => {
    const { page } = paint;
    await paint.goto();
    await twoColors(paint, id);
    const pixels = await layerPixels(paint);
    await dispatch(paint, 'layer.setVisibility', { id: 'layer-1', visible: false });
    await dispatch(paint, 'layer.addStrokes');
    await twoColors(paint, id);
    const drawn = await layerPixels(paint);
    expect(difference(drawn, pixels)).toBeLessThan(0.05);
    const plain = (await strokes(paint)).slice(0, 2);
    expect(await strokes(paint)).toHaveLength(3);

    // The lower stroke goes away and comes back, and what goes over it is painted anew each time.
    const layerId = await page.evaluate(() => window.__paintDebug!.getState().activeId);
    const [red] = plain;
    await dispatch(paint, 'shape.edit', { action: 'put', layerId, shapes: [{ ...red!, matrix: [1, 0, 0, 1, 0, 120] }] });
    await paint.waitSettled();
    const moved = await layerPixels(paint);
    expect(difference(moved, drawn)).toBeGreaterThan(1);
    await dispatch(paint, 'shape.edit', { action: 'put', layerId, shapes: [red] });
    await paint.waitSettled();
    expect(difference(await layerPixels(paint), drawn)).toBe(0);
    // The same after the drawing was opened again, which starts from nothing it remembers.
    await page.reload();
    await paint.waitSettled();
    await dispatch(paint, 'shape.edit', { action: 'put', layerId, shapes: [{ ...red!, matrix: [1, 0, 0, 1, 0, 120] }] });
    await paint.waitSettled();
    expect(difference(await layerPixels(paint), moved)).toBe(0);
    await dispatch(paint, 'shape.edit', { action: 'remove', layerId, ids: [(await strokes(paint)).at(-1)!.id] });
    await dispatch(paint, 'shape.edit', { action: 'put', layerId, shapes: [red] });
    await paint.waitSettled();
    expect(difference(await layerPixels(paint), drawn)).toBeGreaterThan(0.01);
  });
}

test('a stroke shows under those over it while it is dragged, much as it will be once it is put down', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'layer.addStrokes');
  // Red, blue over it, and a green one that an eraser goes across.
  await twoColors(paint, 'builtin:soft-round');
  await dispatch(paint, 'tool.choose', { tool: 'eraser' });
  await drag(paint, [600, 120], [600, 270]);
  const drawn = await layerPixels(paint);
  const [red] = await strokes(paint);
  const layerId = await page.evaluate(() => window.__paintDebug!.getState().activeId);
  const shown = async () => {
    const data = await page.evaluate(async () => (
      await window.__paintDebug!.readComposedPixels({ x: 380, y: 120, width: 360, height: 200 })
    ).data);
    return Buffer.from(data, 'base64');
  };
  const before = await shown();
  for (const y of [10, 25, 40]) {
    await dispatch(paint, 'shape.edit', { action: 'preview', layerId, shapes: [{ ...red!, matrix: [1, 0, 0, 1, 0, y] }] });
  }
  const dragged = await shown();
  await dispatch(paint, 'shape.edit', { action: 'put', layerId, shapes: [{ ...red!, matrix: [1, 0, 0, 1, 0, 40] }] });
  await paint.waitSettled();
  const put = await shown();
  expect(difference(put, before)).toBeGreaterThan(5);
  expect(difference(put, dragged)).toBeLessThan(0.5);
  // What the drawing keeps is painted in full, not what the drag showed.
  await dispatch(paint, 'shape.edit', { action: 'put', layerId, shapes: [red] });
  await paint.waitSettled();
  expect(difference(await layerPixels(paint), drawn)).toBe(0);
});

test('a change of strokes under others is kept at once, taken back at once, and painted in full after the drawing was opened again', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'layer.addStrokes');
  await twoColors(paint, 'builtin:mixer');
  const drawn = await layerPixels(paint);
  const [red] = await strokes(paint);
  const layerId = await page.evaluate(() => window.__paintDebug!.getState().activeId);
  const moved = { ...red!, matrix: [1, 0, 0, 1, 0, 60] };
  // Taken back while it is being painted, if it still is.
  await dispatch(paint, 'shape.edit', { action: 'put', layerId, shapes: [moved] });
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect(difference(await layerPixels(paint), drawn)).toBe(0);
  await dispatch(paint, 'history.redo');
  await paint.waitSettled();
  const exact = await layerPixels(paint);
  expect(difference(exact, drawn)).toBeGreaterThan(1);

  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  await dispatch(paint, 'shape.edit', { action: 'put', layerId, shapes: [moved] });
  // Saved as it is then, whether it was painted in full by that time or not.
  await page.waitForFunction(() => window.__paintDebug!.getState().saveState === 'saved');
  await page.reload();
  await paint.waitSettled();
  expect((await strokes(paint))[0]!.matrix).toEqual([1, 0, 0, 1, 0, 60]);
  expect(difference(await layerPixels(paint), exact)).toBe(0);
});

test('several strokes are moved, scaled and turned together as a picture, and painted in full where they are put', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'layer.addStrokes');
  await twoColors(paint, 'builtin:mixer');
  const drawn = await layerPixels(paint);
  const before = await strokes(paint);
  const layerId = await page.evaluate(() => window.__paintDebug!.getState().activeId);
  const shown = async () => Buffer.from(await page.evaluate(async () => (
    await window.__paintDebug!.readComposedPixels({ x: 380, y: 100, width: 400, height: 260 })
  ).data), 'base64');
  const start = await shown();
  const [cos, sin] = [Math.cos(0.1), Math.sin(0.1)];
  const all = before.map(({ id }) => id);
  await dispatch(paint, 'shape.configure', { kind: 'select' });
  for (const [ids, matrix] of [
    [all, [cos, sin, -sin, cos, 10, 0]], [all, [1.2, 0, 0, 1.2, 0, 0]], [all.slice(0, 2), [1, 0, 0, 1, 12, 20]], [all.slice(1), [cos, sin, -sin, cos, 0, 10]]
  ] as const) {
    // Selected strokes are made ready for a drag while nothing else is under way.
    await page.keyboard.press('u');
    await dispatch(paint, 'shape.select', undefined);
    for (const id of ids) {
      await dispatch(paint, 'shape.select', { layerId, id, adds: true });
    }

    await paint.waitSettled();
    for (const share of [0.3, 0.7, 1]) {
      const part = matrix.map((value, index) => (index === 0 || index === 3 ? 1 : 0) * (1 - share) + value * share);
      await dispatch(paint, 'shape.edit', { action: 'show-placed', layerId, ids, matrix: part });
    }

    const dragged = await shown();
    expect(difference(dragged, start)).toBeGreaterThan(2);
    await dispatch(paint, 'shape.edit', { action: 'place', layerId, ids, matrix });
    await paint.waitSettled();
    const put = await shown();
    const colors = await layerPixels(paint);
    // Nearly there while it is dragged; where a mixer goes over what moved, its colors come after.
    expect(difference(dragged, put)).toBeLessThan(difference(put, start) / 2);

    // As painted from the start, which a drawing that is opened again does for all that is changed in it.
    await page.waitForFunction(() => window.__paintDebug!.getState().saveState === 'saved');
    await page.reload();
    await paint.waitSettled();
    expect(difference(await layerPixels(paint), colors)).toBe(0);
    const [first] = await strokes(paint);
    await dispatch(paint, 'shape.edit', { action: 'put', layerId, shapes: [{ ...first!, matrix: [...first!.matrix.slice(0, 5), first!.matrix[5] + 300] }] });
    await dispatch(paint, 'shape.edit', { action: 'put', layerId, shapes: [first] });
    await paint.waitSettled();
    expect(difference(await layerPixels(paint), colors)).toBeLessThan(0.02);
    await dispatch(paint, 'history.undo');
    await dispatch(paint, 'history.undo');
    await dispatch(paint, 'shape.edit', { action: 'replace', layerId, ids: all, shapes: before });
    await paint.waitSettled();
    expect(difference(await layerPixels(paint), drawn)).toBeLessThan(0.02);
  }

  // The same by hand, with all of them selected.
  await dispatch(paint, 'shape.select', undefined);
  for (const id of all) {
    await dispatch(paint, 'shape.select', { layerId, id, adds: true });
  }

  await paint.waitSettled();
  await drag(paint, [440, 200], [440, 260]);
  await paint.waitSettled();
  const from = before.map(({ matrix }) => matrix[5]!);
  const moved = (await strokes(paint)).map(({ matrix }, index) => matrix[5]! - from[index]!);
  expect(moved[0]).toBeGreaterThan(50);
  expect(new Set(moved.map((by) => by.toFixed(3))).size).toBe(1);
  await dispatch(paint, 'history.undo');
  await paint.waitSettled();
  expect(difference(await layerPixels(paint), drawn)).toBeLessThan(0.02);
});

test('strokes that are painted in full while the canvas moves show as they are in the end', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'layer.addStrokes');
  await twoColors(paint, 'builtin:mixer');
  await page.waitForFunction(() => window.__paintDebug!.getState().saveState === 'saved');
  // A drawing that was just opened knows no paint of its strokes, which have to be painted one by one.
  await page.reload();
  await paint.waitSettled();
  const layerId = await page.evaluate(() => window.__paintDebug!.getState().activeId);
  const ids = (await strokes(paint)).map(({ id }) => id);
  const matrix = [Math.cos(0.1), Math.sin(0.1), -Math.sin(0.1), Math.cos(0.1), 10, 0];
  const during = await page.evaluate(async (place) => {
    const debug = window.__paintDebug!;
    const { camera } = debug.getState();
    void debug.dispatch('shape.edit', place);
    let [steps, during] = [0, 0];
    while (debug.getState().refining || steps < 60) {
      steps++;
      during += Number(!!debug.getState().refining);
      await debug.dispatch('camera.navigate', { ...camera, x: camera.x + (steps % 5) * 9, y: camera.y - (steps % 3) * 7 });
      await new Promise(requestAnimationFrame);
    }

    await debug.dispatch('camera.navigate', { ...camera, x: camera.x + 9, y: camera.y });
    return during;
  }, { action: 'place', layerId, ids, matrix });
  expect(during).toBeGreaterThan(0);
  await paint.waitSettled();
  const shown = async () => Buffer.from(await page.evaluate(async () => (
    await window.__paintDebug!.readComposedPixels({ x: 330, y: 80, width: 500, height: 300 })
  ).data), 'base64');
  const moved = await shown();
  // Hidden and shown again the layer is drawn from the start.
  await dispatch(paint, 'layer.setVisibility', { id: layerId, visible: false });
  await paint.waitSettled();
  expect(difference(moved, await shown())).toBeGreaterThan(2);
  await dispatch(paint, 'layer.setVisibility', { id: layerId, visible: true });
  await paint.waitSettled();
  expect(difference(moved, await shown())).toBeLessThan(0.02);
});

test('points of several strokes move together as lines, and are painted once the pen rests and where they are put', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await dispatch(paint, 'layer.addStrokes');
  await twoColors(paint, 'builtin:mixer');
  const drawn = await layerPixels(paint);
  const before = await strokes(paint);
  const layerId = await page.evaluate(() => window.__paintDebug!.getState().activeId);
  const shown = async () => Buffer.from(await page.evaluate(async () => (
    await window.__paintDebug!.readComposedPixels({ x: 380, y: 100, width: 400, height: 260 })
  ).data), 'base64');
  const start = await shown();
  // As in a drawing that was just opened, nothing says that their brushes would keep up.
  await page.waitForFunction(() => window.__paintDebug!.getState().saveState === 'saved');
  await page.reload();
  await paint.waitSettled();
  await dispatch(paint, 'shape.configure', { kind: 'pen' });
  await page.keyboard.press('u');
  for (const { id } of before) {
    await dispatch(paint, 'shape.select', { layerId, id, adds: true });
  }

  await paint.waitSettled();
  // The right ends of the red and the blue stroke, in a box from beside them, and then dragged by one of them.
  await drag(paint, [760, 100], [680, 250]);
  const { mouse } = page;
  await mouse.move(700, 170);
  await mouse.down();
  await mouse.move(700, 200, { steps: 6 });
  await expect.poll(async () => difference(await shown(), start)).toBeGreaterThan(2);
  await mouse.up();
  await paint.waitSettled();
  const changed = (await strokes(paint)).map(({ geometry }, index) => JSON.stringify(geometry) !== JSON.stringify(before[index]!.geometry));
  expect(changed).toEqual([true, true, false]);

  // As painted from the start.
  const colors = await layerPixels(paint);
  const [first] = await strokes(paint);
  await dispatch(paint, 'shape.edit', { action: 'put', layerId, shapes: [{ ...first!, matrix: [...first!.matrix.slice(0, 5), first!.matrix[5] + 300] }] });
  await dispatch(paint, 'shape.edit', { action: 'put', layerId, shapes: [first] });
  await paint.waitSettled();
  expect(difference(await layerPixels(paint), colors)).toBeLessThan(0.02);
  for (let step = 0; step < 3; step++) {
    await dispatch(paint, 'history.undo');
  }

  await paint.waitSettled();
  expect(difference(await layerPixels(paint), drawn)).toBeLessThan(0.02);
});

test('a stroke of the Mixer Brush keeps the paint that was on the brush, picked up from the drawing', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await twoColors(paint, 'builtin:mixer');
  // Red and blue at once, which no color stands for.
  await dispatch(paint, 'mixer.pick');
  await page.mouse.click(445, 192);
  await paint.waitSettled();
  await dispatch(paint, 'layer.addStrokes');
  await paint.waitSettled();
  await drag(paint, [420, 320], [560, 320]);
  const drawn = await layerPixels(paint, -120);
  const both = Array.from({ length: drawn.length / 4 }, (_, index) => index * 4).filter((at) => drawn[at]! > 100 && drawn[at + 2]! > 50);
  expect(both.length).toBeGreaterThan(500);
  const [stroke] = await strokes(paint);
  expect(stroke!.stroke!.brush).toMatchObject({ mixer: { wells: expect.stringMatching(/^wells:/) }, images: expect.arrayContaining([expect.stringMatching(/^wells:/)]) });

  // Painted again after the drawing was opened anew and the brush holds other paint, it is the same.
  await page.reload();
  await paint.waitSettled();
  const layerId = await page.evaluate(() => window.__paintDebug!.getState().activeId);
  await dispatch(paint, 'shape.edit', { action: 'put', layerId, shapes: [{ ...stroke!, matrix: [1, 0, 0, 1, 40, 0] }] });
  await dispatch(paint, 'shape.edit', { action: 'put', layerId, shapes: [stroke] });
  await paint.waitSettled();
  expect(difference(await layerPixels(paint, -120), drawn)).toBe(0);
});

/** A red and a blue stroke, and one of the preset `id` across both. */
async function twoColors(paint: PaintPage, id: string) {
  await dispatch(paint, 'brush.choosePreset', { id: 'builtin:soft-round' });
  await dispatch(paint, 'brush.setSize', { size: 60 });
  for (const [color, y] of [['#ff0000', 170], ['#0000ff', 220]] as const) {
    await dispatch(paint, 'color.set', { color });
    await paint.waitSettled();
    await drag(paint, [420, y], [700, y]);
  }

  await dispatch(paint, 'brush.choosePreset', { id });
  await paint.waitSettled();
  await drag(paint, [470, 130], [640, 260]);
}
