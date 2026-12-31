// Covers: shapes, svg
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
  <image x="5" y="5" width="5" height="5" href="elsewhere.png"/>
  <script>window.top.scripted = 1</script>
</svg>`;

test('an SVG becomes a layer of shapes as a browser shows it, says what it lacks, and is written again', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await place(paint, 'Icons.svg', file);
  await expect(page.getByText('Some of this SVG looks different, since Taper has no pictures that are not in the file.')).toBeVisible();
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
  const messages = ['This file is not an SVG that Taper can read.', 'Taper cannot show anything of this SVG. It has pictures that are not in the file.'];
  paint.expectErrors(messages.map((message) => ({ message })));
  await paint.goto();
  await place(paint, 'broken.svg', '<svg xmlns="http://www.w3.org/2000/svg"><g>');
  await expect(page.getByText(messages[0]!)).toBeVisible();
  await place(paint, 'away.svg', '<svg xmlns="http://www.w3.org/2000/svg"><image href="elsewhere.png" width="9" height="9"/></svg>');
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

/** Files of 200 by 200 pixels, each with what the reader once had wrong or takes another way with. */
const looks: Record<string, string> = {
  'cut shapes and lines': `<clipPath id="c"><circle cx="100" cy="100" r="70"/></clipPath>
    <g clip-path="url(#c)"><rect width="100" height="200" fill="teal"/><path d="M0 60h200" stroke="orange" stroke-width="20"/><rect x="90" y="90" width="20" height="20"/></g>`,
  'over the edges': '<circle cx="200" cy="100" r="60" fill="teal" stroke="orange" stroke-width="20"/><rect x="-50" y="-50" width="90" height="90"/>',
  'views within the file': `<svg x="20" y="20" width="100" height="60" viewBox="0 0 10 10" preserveAspectRatio="xMidYMid slice"><circle cx="5" cy="5" r="6" fill="purple"/></svg>
    <symbol id="s" viewBox="0 0 10 10"><rect x="-5" width="10" height="10" fill="green"/></symbol><use href="#s" x="120" y="100" width="60" height="60"/>`,
  'groups that let through': '<g opacity="0.5"><circle cx="80" cy="100" r="50" fill="red"/><circle cx="120" cy="100" r="50" fill="blue"/></g>',
  'groups that blend apart': `<rect width="200" height="100" fill="gold"/><g style="isolation:isolate"><rect x="20" y="20" width="100" height="160" fill="cyan"/>
    <rect x="60" y="40" width="120" height="120" fill="#f8a" style="mix-blend-mode:multiply"/></g>`,
  masks: `<linearGradient id="g"><stop stop-color="white"/><stop offset="1" stop-color="black"/></linearGradient><mask id="m"><rect width="200" height="200" fill="url(#g)"/></mask>
    <mask id="o" style="mask-type:alpha"><path d="M20 110h60v60h-60z"/></mask>
    <rect y="20" width="200" height="60" fill="navy" mask="url(#m)"/><rect y="100" width="200" height="90" fill="green" mask="url(#o)"/>`,
  'clips and masks at once': `<linearGradient id="g"><stop stop-color="white"/><stop offset="1" stop-color="black"/></linearGradient><mask id="m"><rect width="200" height="200" fill="url(#g)"/></mask>
    <rect width="200" height="200" fill="navy" mask="url(#m)" style="clip-path:polygon(0 0, 100% 0, 50% 100%)"/>`,
  'shadows and blurs': `<filter id="f" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="8" dy="8" stdDeviation="5" flood-color="black"/></filter>
    <filter id="b" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="6"/></filter>
    <rect x="20" y="20" width="60" height="60" fill="tomato" filter="url(#f)"/><circle cx="140" cy="140" r="30" fill="green" filter="url(#b)"/>`,
  'soft edges': `<filter id="b" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="4"/></filter>
    <g transform="translate(20 20) rotate(20) scale(1.5)"><rect x="20" width="50" height="40" fill="tomato" stroke="navy" stroke-width="8" filter="url(#b)" opacity="0.8"/></g>
    <path d="M20 130h80v50h-80z" fill="seagreen" style="filter:blur(6px)"/><filter id="cut"><feGaussianBlur stdDeviation="9"/></filter><rect x="130" y="130" width="50" height="50" filter="url(#cut)"/>`,
  patterns: `<pattern id="p" width="20" height="20" patternUnits="userSpaceOnUse"><rect width="10" height="10" fill="red"/></pattern><circle cx="100" cy="100" r="80" fill="url(#p)"/><rect width="20" height="20" fill="navy"/>`,
  'gradients that go on': `<linearGradient id="l" gradientUnits="userSpaceOnUse" x1="60" x2="100" spreadMethod="reflect"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>
    <radialGradient id="r" r="0.2" spreadMethod="repeat"><stop stop-color="white"/><stop offset="1" stop-color="black"/></radialGradient>
    <rect width="200" height="90" fill="url(#l)"/><rect y="100" width="200" height="100" fill="url(#r)"/>`,
  marks: `<marker id="a" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="context-stroke"/></marker>
    <path d="M40 40L160 60L100 160" fill="none" stroke="crimson" stroke-width="5" marker-start="url(#a)" marker-mid="url(#a)" marker-end="url(#a)"/>`,
  'measures in styles': `<style>circle { cx: 25%; cy: 50px; r: 30px } rect { rx: 20px; fill: oklch(0.7 0.15 150) } path { d: path("M10 150h180v30h-180z") }</style><circle/><rect x="110" y="20" width="80" height="60"/><path/>`,
  'stretched lines': '<g transform="scale(1 4)"><circle cx="100" cy="25" r="18" fill="none" stroke="black" stroke-width="6"/></g><path d="M20 180h40" transform="scale(3 1)" vector-effect="non-scaling-stroke" stroke="red" stroke-width="8"/>',
  'dots and order': '<path d="M40 40h0" stroke="black" stroke-width="40" stroke-linecap="round"/><rect x="100" y="60" width="60" height="60" fill="gold" stroke="black" stroke-width="20" paint-order="stroke"/>',
  'unknown parts': '<rec width="200" height="200"/><foo:bar xmlns:foo="urn:foo"/><switch><rect systemLanguage="xx" width="200" height="200" fill="red"/><rect width="50" height="50" fill="green"/><rect width="99" height="99"/></switch><path d="M80 80h60v60h-60z"/>'
};

test('files look as the browser shows them, and so do those written again', async ({ paint }) => {
  const { page } = paint;
  test.setTimeout(180_000);
  await paint.goto();
  // As the browser mixes colors.
  await dispatch(paint, 'layer.setLinearBlending', { linear: false });
  const wrong: Record<string, number> = {};
  for (const [name, content] of Object.entries(looks)) {
    const file = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200">${content}</svg>`;
    await place(paint, `${name}.svg`, file);
    const saving = page.waitForEvent('download');
    await dispatch(paint, 'file.exportSvg');
    const written = await readFile((await (await saving).path())!, 'utf8');
    const [shown, again] = await page.evaluate(async ([file, written]) => {
      const { width, height } = document.querySelector('main canvas')!.getBoundingClientRect();
      const { camera } = window.__paintDebug!.getState();
      /** What a file shows where the first one lies, its colors times the alpha. */
      const painted = async (text: string, left: number, top: number) => {
        const image = new Image();
        image.src = `data:image/svg+xml,${encodeURIComponent(text)}`;
        await image.decode();
        const context = new OffscreenCanvas(200, 200).getContext('2d')!;
        context.drawImage(image, left, top);
        const { data } = context.getImageData(0, 0, 200, 200);
        return data.map((value, index) => (index % 4 === 3 ? value : Math.round((value * data[index | 3]!) / 255)));
      };
      const wanted = await painted(file!, 0, 0);
      const rect = { x: Math.round(width / 2) - 100, y: Math.round(height / 2) - 100, width: 200, height: 200 };
      const own = Uint8Array.from(atob((await window.__paintDebug!.readComposedPixels(rect)).data), (letter) => letter.charCodeAt(0));
      const [left, top] = /viewBox="(\S+) (\S+)/.exec(written!)!.slice(1).map(Number) as [number, number];
      const near = (a: ArrayLike<number>, b: ArrayLike<number>, x: number, y: number) => [0, 1, 2, 3].every((channel) => {
        let [least, most] = [255, 0];
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const value = b[((Math.min(199, Math.max(0, y + dy))) * 200 + Math.min(199, Math.max(0, x + dx))) * 4 + channel]!;
            [least, most] = [Math.min(least, value), Math.max(most, value)];
          }
        }

        const value = a[(y * 200 + x) * 4 + channel]!;
        return value >= least - 40 && value <= most + 40;
      });
      return [own, await painted(written!, left - Math.round(camera.x - 100), top - Math.round(camera.y - 100))].map((pixels) => {
        let off = 0;
        for (let y = 0; y < 200; y++) {
          for (let x = 0; x < 200; x++) {
            off += Number(!near(pixels, wanted, x, y) || !near(wanted, pixels, x, y));
          }
        }

        return off / 40_000;
      });
    }, [file, written]) as [number, number];
    if (shown > 0.001) {
      wrong[name] = shown;
    }

    if (again > 0.001) {
      wrong[`${name}, written`] = again;
    }

    // Whatever it became goes with one step.
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await layers(paint)).length, name).toBe(1);
  }

  expect(wrong).toEqual({});
});

test('what a file has becomes shapes, folders and pictures, and text stays text', async ({ paint }) => {
  const { page } = paint;
  // On a page it waits for time in which nothing else is to be done, which a tablet took 13 seconds to have.
  await page.addInitScript(() => {
    OffscreenCanvas.prototype.convertToBlob = () => Promise.reject(new Error('The page is not to wait for this.'));
  });
  await paint.goto();
  await place(paint, 'Card.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" font-family="monospace" font-size="20">
    <filter id="b"><feGaussianBlur stdDeviation="3"/></filter>
    <rect width="200" height="100" fill="#ffeeaa"/>
    <g id="Badge" opacity="0.5"><circle cx="40" cy="50" r="20" fill="red"/><circle cx="60" cy="50" r="20" fill="blue"/></g>
    <circle cx="150" cy="50" r="10" filter="url(#b)"/>
    <text x="190" y="30" text-anchor="end" fill="#112233">First <tspan font-weight="bold" fill="red">bold</tspan><tspan x="190" dy="25">second</tspan></text>
    <path d="M150 90h100" stroke="black" stroke-width="4"/>
  </svg>`);
  await expect(page.getByText('Pixels show what shapes cannot: filters.')).toBeVisible();
  const nodes = await page.evaluate(() => window.__paintDebug!.getState().layers.map(({ name, kind, opacity, shapes, frame }) => ({ name, kind, opacity, frame, shapes })));
  // The line goes over the edge, which a frame hides.
  expect(nodes.map(({ name, kind, opacity }) => [name, kind, opacity])).toEqual([
    ['Layer 1', 'raster', 1], ['Card', 'raster', 1], ['Badge', 'raster', 0.5], ['Card', 'raster', 1], ['Card', 'raster', 1], ['Card', 'group', 1]
  ]);
  expect(nodes.at(-1)!.frame).toMatchObject({ width: 200, height: 100, clips: true });
  expect(nodes[3]!.shapes).toBeUndefined();
  const [text, line] = nodes[4]!.shapes!;
  expect(text).toMatchObject({ fill: '#112233', geometry: { kind: 'text', font: 'mono', size: 20, text: 'First bold\nsecond', align: 'right', lineHeight: 1.25, spans: [{ start: 6, end: 10, weight: 700, fill: '#ff0000' }] } });
  expect(line).toMatchObject({ stroke: { width: 4 }, geometry: { kind: 'path' } });

  // Written again it has all of that, the blurred part as a picture.
  const saving = page.waitForEvent('download');
  await dispatch(paint, 'file.exportSvg');
  const written = await readFile((await (await saving).path())!, 'utf8');
  expect(written.match(/<image /g)).toHaveLength(1);
  expect(written).toContain('<g id="Badge" opacity="0.5">');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await layers(paint)).length).toBe(1);
  await place(paint, 'Again.svg', written);
  const again = await layers(paint);
  expect(again.filter(({ kind }) => kind === 'raster').map(({ shapes }) => shapes?.length)).toEqual([undefined, 1, 2, undefined, 3]);
});

test('a file brought while the contents of a smart object are open becomes a part of them', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(300, 300);
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, 300, 300);
    await window.__paintDebug!.dispatch('file.placeImage', { file: new File([await canvas.convertToBlob()], 'Sheet.png', { type: 'image/png' }) });
  });
  await paint.waitSettled();
  const around = await layers(paint);
  const [sheet] = around.filter(({ kind, name }) => kind === 'raster' && name === 'Sheet');
  await dispatch(paint, 'smartObject.openContents');
  await paint.waitSettled();
  const own = await layers(paint);
  await place(paint, 'Card.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><filter id="b"><feGaussianBlur stdDeviation="3"/></filter>
    <g opacity="0.5"><rect width="60" height="100" fill="red"/><rect x="30" width="60" height="100" fill="red"/></g><rect x="110" y="10" width="80" height="80" filter="url(#b)"/></svg>`);
  const contents = () => page.evaluate(() => window.__paintDebug!.getState().contents);
  expect(await contents()).toMatchObject({ name: 'Sheet' });
  expect((await layers(paint)).length).toBe(own.length + 3);

  // One step takes it out of the contents again, which stay open.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await layers(paint)).length).toBe(own.length);
  expect(await contents()).toBeDefined();
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(async () => (await layers(paint)).length).toBe(own.length + 3);

  await dispatch(paint, 'smartObject.closeContents');
  await paint.waitSettled();
  // The drawing around has no layer more, and its smart object shows the file.
  const after = await layers(paint);
  expect(after.map(({ id }) => id)).toEqual(around.map(({ id }) => id));
  expect(after.find(({ id }) => id === sheet!.id)!.smartObject!.file).not.toBe(sheet!.smartObject!.file);
  const { width, height } = await page.evaluate(() => document.querySelector('main canvas')!.getBoundingClientRect().toJSON() as { width: number; height: number });
  const [red, dark] = [await colorAt(paint, width / 2 - 60, height / 2), await colorAt(paint, width / 2 + 50, height / 2)];
  expect(red[0]! - red[1]!).toBeGreaterThan(40);
  expect(dark[0]).toBeLessThan(10);

  await dispatch(paint, 'smartObject.openContents');
  await paint.waitSettled();
  expect((await layers(paint)).filter(({ kind }) => kind === 'raster').map(({ shapes, smartObject }) => [shapes?.length, !!smartObject]).slice(-2)).toEqual([[2, false], [undefined, true]]);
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
async function inkAt(paint: PaintPage, x: number, y: number) {
  return (await colorAt(paint, x, y))[3]!;
}

async function colorAt({ page }: PaintPage, x: number, y: number) {
  const data = await page.evaluate(async ([x, y]) => {
    const rect = { x: Math.round(x! * devicePixelRatio), y: Math.round(y! * devicePixelRatio), width: 1, height: 1 };
    return (await window.__paintDebug!.readComposedPixels(rect)).data;
  }, [x, y]);
  return [...Buffer.from(data, 'base64')];
}

function dispatch({ page }: PaintPage, id: string, params?: unknown) {
  return page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
}
