import { readFile } from 'node:fs/promises';
import { expect, test, type PaintPage } from './support/fixtures';

const file = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 50" width="200" onload="window.top.scripted = 1">
  <style>.blue { fill: #0000ff; stroke: none }</style>
  <defs><rect id="tile" width="10" height="10" class="blue"/><linearGradient id="fade"><stop stop-color="#00ff00"/><stop offset="1" stop-opacity="0.5"/></linearGradient><linearGradient id="down" href="#fade" x2="0%" y2="100%"/>
    <radialGradient id="glow" gradientUnits="userSpaceOnUse" cx="80" cy="40" r="10" fx="85" gradientTransform="translate(0 2)"><stop offset="20%" style="stop-color: white"/><stop offset="1" stop-color="blue"/></radialGradient></defs>
  <g fill="red" transform="translate(10 0)">
    <rect x="0" y="10" width="20" height="20" rx="5"/>
    <use xlink:href="#tile" x="30" y="10"/>
  </g>
  <path fill-rule="evenodd" fill-opacity="0.5" d="M60 10h20v20h-20zM65 15h10v10h-10z"/>
  <circle cx="90" cy="20" r="5" fill="url(#fade)" stroke="url(#down)" stroke-width="1"/>
  <rect x="70" y="35" width="20" height="10" fill="url(#glow)"/>
  <path d="M10 45h30" fill="none" stroke="black" stroke-width="2"/>
  <text x="5" y="5">Hi</text>
  <script>window.top.scripted = 1</script>
</svg>`;

test('an SVG becomes a layer of shapes as a browser shows it, says what it lacks, and is written again', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await place(paint, 'Icons.svg', file);
  await expect(page.getByText('Some of this SVG looks different, since shapes have no text.')).toBeVisible();
  const [layer] = (await layers(paint)).filter(({ shapes }) => shapes);
  const [first] = layer!.shapes!;
  const corner = { x: first!.matrix[4] - 20, y: first!.matrix[5] - 20 };
  const fade = [{ at: 0, color: '#00ff00' }, { at: 1, color: '#000000', alpha: 0.5 }];
  expect(layer).toMatchObject({ name: 'Icons', shapes: [
    // Twice as large as its view says, as its width does.
    { fill: '#ff0000', geometry: { kind: 'rect', width: 40, height: 40, radius: 10 } },
    { fill: '#0000ff', geometry: { kind: 'rect', width: 20, height: 20 } },
    { fill: '#000000', opacity: 0.5, geometry: { kind: 'path', subpaths: [{ closed: true }, { closed: true }] } },
    // A gradient over the box of what it paints lies on the drawing, one that takes its colors from another as well.
    {
      geometry: { kind: 'ellipse' }, fill: { kind: 'linear', matrix: [20, 0, expect.closeTo(0), 20, corner.x + 170, corner.y + 30], stops: fade },
      stroke: { width: 2, color: { kind: 'linear', matrix: [expect.closeTo(0), 20, -20, expect.closeTo(0), corner.x + 170, corner.y + 30], stops: fade } }
    },
    {
      geometry: { kind: 'rect' },
      fill: { kind: 'radial', matrix: [20, 0, 0, 20, corner.x + 160, corner.y + 84], focus: { x: 0.5, y: 0 }, stops: [{ at: 0.2, color: '#ffffff' }, { at: 1, color: '#0000ff' }] }
    },
    { stroke: { color: '#000000', width: 4, cap: 'butt', join: 'miter' } }
  ] });
  expect(await page.evaluate(() => (window as { scripted?: number }).scripted)).toBeUndefined();

  // The hole of the even-odd path is one, 40 px left and 10 px over the middle of its right half.
  const { width, height } = await page.evaluate(() => document.querySelector('main canvas')!.getBoundingClientRect().toJSON() as { width: number; height: number });
  const at = (x: number, y: number) => inkAt(paint, width / 2 - 100 + x * 2, height / 2 - 50 + y * 2);
  expect([await at(20, 20), await at(62, 20), await at(70, 20), await at(45, 15), await at(50, 25)]).toEqual([255, 128, 0, 255, 0]);

  const saving = page.waitForEvent('download');
  await dispatch(paint, 'file.exportSvg');
  const saved = await saving;
  const written = await readFile((await saved.path())!, 'utf8');
  expect(written).toContain('<g id="Icons">');
  await dispatch(paint, 'layer.delete', { id: layer!.id });
  await paint.waitSettled();
  await place(paint, 'Again.svg', written);
  const again = (await layers(paint)).find(({ name }) => name === 'Again')!;
  expect(again.shapes!.map(({ geometry }) => geometry.kind)).toEqual(['rect', 'rect', 'path', 'ellipse', 'rect', 'path']);
  // Every shape lies where it did from the first one; the file shows what they cover, and so has another middle.
  const places = (shapes: NonNullable<typeof layer>['shapes']) => shapes!.map(({ matrix }) =>
    [matrix[4] - shapes![0]!.matrix[4], matrix[5] - shapes![0]!.matrix[5]]);
  places(again.shapes!.slice(0, 2)).flat().forEach((value, index) => {
    expect(value).toBeCloseTo(places(layer!.shapes!.slice(0, 2)).flat()[index]!, 2);
  });
  /** The paints with their gradients seen from the first shape, in whole pixels. */
  const paints = (shapes: NonNullable<typeof layer>['shapes']) => shapes!.map(({ fill, stroke, opacity }) => [fill, stroke, opacity]).map((paint) => (
    JSON.parse(JSON.stringify(paint), (key, value: unknown) => (
      key === 'matrix' ? (value as number[]).map((number, index) => Math.round(number - (index > 3 ? shapes![0]!.matrix[index]! : 0)) + 0) : value
    )) as unknown
  ));
  expect(paints(again.shapes)).toEqual(paints(layer!.shapes));
});

test('a file that is no SVG or shows nothing says so and changes nothing', async ({ paint }) => {
  const { page } = paint;
  const messages = ['This file is not an SVG that Taper can read.', 'Taper cannot show anything of this SVG. It has text.'];
  paint.expectErrors(messages.map((message) => ({ message })));
  await paint.goto();
  await place(paint, 'broken.svg', '<svg xmlns="http://www.w3.org/2000/svg"><g>');
  await expect(page.getByText(messages[0]!)).toBeVisible();
  await place(paint, 'words.svg', '<svg xmlns="http://www.w3.org/2000/svg"><text>Hi</text></svg>');
  await expect(page.getByText(messages[1]!)).toBeVisible();
  expect((await layers(paint)).filter(({ shapes }) => shapes)).toEqual([]);
});

test('dashes of an SVG show as a browser has them, are written again, and change in the bar', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  // Two views of a pixel each, so shares are of 100: ten and five long; and a ring whose length counts as 100, a quarter of it painted.
  await place(paint, 'Dashes.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="200" height="200" stroke="black" fill="none">
    <path d="M0 10h100" stroke-width="4" stroke-dasharray="10% 5" stroke-dashoffset="-2"/>
    <circle cx="50" cy="60" r="30" pathLength="100" stroke-width="6" stroke-dasharray="25 75"/>
    <path d="M0 98h100" stroke-width="2" stroke-dasharray="7"/>
    <path d="M0 94h100" stroke-width="2" stroke-dasharray="7 0"/>
  </svg>`);
  await expect(page.getByText('looks different')).toHaveCount(0);
  const dashes = async () => (await layers(paint)).flatMap(({ shapes = [] }) => shapes.map(({ stroke }) => stroke?.dash));
  const [first, ring, odd, solid] = await dashes();
  expect([first, odd, solid]).toEqual([{ pattern: [2.5, 1.25], offset: -0.5 }, { pattern: [3.5, 3.5] }, undefined]);
  expect(ring!.pattern.map((length) => length * 6)).toEqual([expect.closeTo(Math.PI * 15, 1), expect.closeTo(Math.PI * 45, 1)]);

  const { width, height } = await page.evaluate(() => document.querySelector('main canvas')!.getBoundingClientRect().toJSON() as { width: number; height: number });
  const at = (x: number, y: number) => inkAt(paint, width / 2 - 100 + x * 2, height / 2 - 100 + y * 2);
  // The line has a gap up to 2 and dashes of 10 every 15 from there. The ring is painted from the right to the bottom.
  expect([await at(1, 10), await at(7, 10), await at(14.5, 10), await at(20, 10)]).toEqual([0, 255, 0, 255]);
  expect([await at(50 + 21.2, 60 + 21.2), await at(50 - 21.2, 60 + 21.2), await at(50, 30)]).toEqual([255, 0, 0]);

  const saving = page.waitForEvent('download');
  await dispatch(paint, 'file.exportSvg');
  const written = await readFile((await (await saving).path())!, 'utf8');
  expect(written).toContain('stroke-dasharray="20 10" stroke-dashoffset="-4"');

  // The bar gives a line others, which go with its width.
  await page.keyboard.press('u');
  await dispatch(paint, 'shape.configure', { kind: 'select' });
  await page.mouse.click(...(await page.evaluate(({ x, y }) => {
    const { left, top } = document.querySelector('main canvas')!.getBoundingClientRect();
    return [left + x, top + y] as [number, number];
  }, { x: width / 2, y: height / 2 - 100 + 20 })));
  const bar = page.getByRole('toolbar', { name: 'Shapes' });
  await bar.getByRole('button', { name: 'Line style' }).click();
  await bar.getByRole('menuitemradio', { name: 'Dots' }).click();
  await expect.poll(async () => (await dashes())[0]).toEqual({ pattern: [0, 2], fits: true });
  await expect(bar.getByRole('menuitemradio', { name: 'Flat ends' })).toBeDisabled();
  await bar.getByRole('menuitemradio', { name: 'Dashes' }).click();
  await bar.getByRole('spinbutton', { name: 'Gap length' }).click();
  await page.keyboard.type('1.5');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await dashes())[0]).toEqual({ pattern: [3, 1.5], fits: true });
  await bar.getByRole('menuitemradio', { name: 'Solid line' }).click();
  await expect.poll(async () => (await dashes())[0]).toBeUndefined();
});

async function place(paint: PaintPage, name: string, text: string) {
  await paint.page.evaluate(async ([name, text]) => {
    await window.__paintDebug!.dispatch('file.placeImage', { file: new File([text!], name!, { type: 'image/svg+xml' }) }).catch(() => undefined);
  }, [name, text]);
  await paint.waitSettled();
}

async function layers({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getState().layers);
}

/** How opaque the paint is at a point of the canvas. */
async function inkAt({ page }: PaintPage, x: number, y: number) {
  const data = await page.evaluate(async ([x, y]) => {
    const rect = { x: Math.round(x! * devicePixelRatio), y: Math.round(y! * devicePixelRatio), width: 1, height: 1 };
    return (await window.__paintDebug!.readComposedPixels(rect)).data;
  }, [x, y]);
  return Buffer.from(data, 'base64')[3]!;
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
