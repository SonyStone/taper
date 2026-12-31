import type { Camera } from '@taperpaint/core/camera';
import { createDocument, TILE_BYTES } from '@taperpaint/core/document';
import { createPaintRenderer } from '@taperpaint/core/gpu/renderer';

/**
 * Moves the view over a drawing of blended, clipped and masked layers and a folder that spans many tiles: a frame of a
 * moving view takes over what the one before it drew, so it must have the pixels of the same view drawn afresh and
 * blend only what came into view. What changes between two frames must show in the next one.
 */
export async function verifyPanReuse(report: (message: string) => void) {
  const failures: string[] = [];
  for (const base of [
    { zoom: 1, angle: 0, mirrored: false },
    { zoom: 1.7, angle: 0, mirrored: false },
    { zoom: 0.4, angle: Math.PI / 6, mirrored: true }
  ]) {
    const { doc, ids } = drawing();
    const moving = await open();
    const fresh = await open();
    /** The camera that shows the drawing `x` and `y` pixels further than the one before. */
    const by = (camera: Camera, x: number, y: number): Camera => {
      const [cos, sin] = [Math.cos(camera.angle), Math.sin(camera.angle)];
      return {
        ...camera,
        x: camera.x - ((x * cos + y * sin) / camera.zoom) * (camera.mirrored ? -1 : 1),
        y: camera.y - (-x * sin + y * cos) / camera.zoom
      };
    };
    try {
      let camera: Camera = { x: 300, y: 260, ...base };
      await moving.settle(doc.layers, camera);
      const label = `zoom ${base.zoom}${base.mirrored ? ', turned' : ''}`;
      const compare = async (what: string) => {
        const shown = moving.presented();
        await fresh.settle(doc.layers, camera);
        const difference = largest(shown, fresh.presented());
        report(`${label}, ${what}: ${difference} from the same view drawn afresh`);
        // The place of a pixel on the drawing is not the same number to the last bit in both.
        if (difference > 1) {
          failures.push(`${label}, ${what}: ${difference} levels`);
        }
      };

      await moving.render(doc.layers, { ...camera, zoom: camera.zoom * 1.01 });
      await moving.settle(doc.layers, camera);
      const whole = moving.blended();
      let blended = 0;
      const steps = [[7, 0], [0, -9], [-12, 5], [3, 11], [-6, -8]] as const;
      for (const [x, y] of steps) {
        camera = by(camera, x, y);
        await moving.render(doc.layers, camera);
        blended += moving.blended();
      }

      const share = blended / steps.length / whole;
      report(`${label}: a step blends ${(share * 100).toFixed(1)}% of the pixels of a whole view`);
      if (!(share < 0.15)) {
        failures.push(`${label}: a step blends ${(share * 100).toFixed(1)}% of the pixels of a whole view`);
      }

      await compare('after five steps');

      doc.changeLayer({ type: 'update', id: ids.Wash!, patch: { opacity: 0.4 } });
      camera = by(camera, 4, 4);
      await moving.render(doc.layers, camera);
      await compare('a layer faded with a step');

      const changes = paint(doc, ids.Paper!, [40, 200, 90], (x, y) => 200 - Math.floor((x + y) / 4), ['0,0', '1,1']);
      for (const view of [moving, fresh]) {
        view.restore(changes, doc.layers);
      }

      camera = by(camera, -5, 2);
      await moving.settle(doc.layers, camera);
      await compare('paint under the layers with a step');

      camera = by(camera, 200, 150);
      await moving.settle(doc.layers, camera);
      await compare('a long step');
    } finally {
      moving.destroy();
      fresh.destroy();
    }
  }

  if (failures.length) {
    throw new Error(failures.join('\n'));
  }
}

/**
 * Opens the same drawing cold, so that its pages come in while the view rests: a frame draws anew only where they lie,
 * and once all are there the view must look as one drawn whole does. The same goes for one that came closer or turned,
 * which an earlier view covers until then: where that hides what comes in, no frame is drawn for it.
 */
export async function verifyPageLoading(report: (message: string) => void) {
  for (const zoom of [1, 0.4]) {
    const { doc } = drawing();
    const view = await open();
    try {
      const camera: Camera = { x: 300, y: 260, zoom, angle: 0, mirrored: false };
      const updates: { full: boolean; pixels: number }[] = [];
      await view.watch(doc.layers, camera, () => updates.push(view.update()));
      const shown = view.presented();
      // Look elsewhere and back: that draws all of the view.
      await view.render(doc.layers, { ...camera, zoom: zoom * 1.01 });
      await view.settle(doc.layers, camera);
      const difference = largest(shown, view.presented());
      const partial = updates.filter(({ full, pixels }) => !full && pixels);
      const share = partial.reduce((sum, { pixels }) => sum + pixels, 0) / Math.max(1, partial.length) / side ** 2;
      const message = `zoom ${zoom}: ${updates.length} frames, ${updates.filter(({ full }) => full).length} of them whole, the others ${(share * 100).toFixed(1)}% of the view; ${difference} from the view drawn whole`;
      report(message);
      if (difference > 1 || updates.filter(({ full }) => full).length > 1 || !partial.length) {
        throw new Error(message);
      }
    } finally {
      view.destroy();
    }
  }

  for (const [what, change] of [['closer', { zoom: 1 }], ['turned', { zoom: 0.25, angle: 0.6 }]] as const) {
    const { doc } = drawing();
    const view = await open();
    try {
      const from: Camera = { x: 300, y: 260, zoom: 0.3, angle: 0, mirrored: false };
      await view.settle(doc.layers, from);
      const camera = { ...from, ...change };
      const updates: { full: boolean; pixels: number }[] = [];
      await view.watch(doc.layers, camera, () => updates.push(view.update()));
      const shown = view.presented();
      await view.render(doc.layers, { ...camera, zoom: camera.zoom * 1.01 });
      await view.settle(doc.layers, camera);
      const difference = largest(shown, view.presented());
      const views = updates.reduce((sum, { pixels }) => sum + pixels, 0) / side ** 2;
      const message = `${what}: ${updates.length} frames that drew ${views.toFixed(1)} views; ${difference} from the view drawn whole`;
      report(message);
      if (difference > 1 || updates.length < 2 || updates.filter(({ full }) => full).length > 2 || (what === 'closer' && updates.length > 2)) {
        throw new Error(message);
      }
    } finally {
      view.destroy();
    }
  }
}

/**
 * Zooms and turns a view whose whole frames take too long: an earlier picture of it stands in, without blending any
 * layer, and a wide and coarse one shows where that ends. Paint shows at once, and a view that rests is as if it had
 * never moved.
 */
export async function verifyStandIn(report: (message: string) => void) {
  const { doc, ids } = drawing();
  const view = await open();
  const fresh = await open();
  const expect = (holds: boolean, what: string) => {
    if (!holds) {
      throw new Error(what);
    }
  };
  try {
    let camera: Camera = { x: 300, y: 260, zoom: 1, angle: 0, mirrored: false };
    await view.settle(doc.layers, camera);
    await view.render(doc.layers, { ...camera, zoom: 1.01 });
    const entire = view.blended();
    await view.settle(doc.layers, camera);
    const step = async (change: Partial<Camera>) => {
      camera = { ...camera, ...change };
      return { ...(await view.render(doc.layers, camera, false, 'hurry')), blended: view.blended(), wide: view.stats().widePixels };
    };
    for (const change of [{ zoom: 1.1 }, { zoom: 1.3, x: 306 }, { zoom: 1.2, angle: 0.1 }, { zoom: 0.95, angle: 0 }]) {
      const drawn = await step(change);
      expect(!drawn.blended && !drawn.whole && !drawn.settled, `${JSON.stringify(change)} blended ${drawn.blended} pixels of layers.`);
    }

    const compare = async (what: string, most = 5) => {
      // The same places show, at another size or turned and so somewhat blurred.
      const picture = view.presented();
      await fresh.settle(doc.layers, camera);
      const sharp = fresh.presented();
      let [apart, values] = [0, 0];
      for (let y = 0; y < side; y++) {
        for (let index = y * side * 4; index < (y + 1) * side * 4; index++) {
          apart += Math.abs(picture[index]! - sharp[index]!);
          values++;
        }
      }

      const mean = apart / values;
      report(`The picture that stands in ${what} is ${mean.toFixed(1)} levels from the view on average`);
      expect(mean < most, `The picture that stands in ${what} is ${mean.toFixed(1)} levels from the view on average.`);
    };
    await compare('at another size');
    await step({ angle: 0.25 });
    await compare('turned');
    await step({ angle: 0 });

    expect(!!(await step({ zoom: 2.4 })).blended, 'A picture magnified more than twice stood in for the view.');
    await view.settle(doc.layers, camera);
    expect(!!(await step({ zoom: 0.6 })).blended, 'A picture that covers a small part stood in for the view.');
    await view.settle(doc.layers, camera);
    expect(!(await step({ zoom: 0.65 })).blended, 'The latest whole view did not stand in.');
    let [whole, wide] = [0, 0];
    for (let zoom = 0.6; zoom > 0.1; zoom *= 0.94) {
      const drawn = await step({ zoom });
      whole += Number(drawn.whole);
      wide += Number(drawn.wide > 0);
    }

    report(`Zooming out six times in 30 steps drew ${whole} whole views and ${wide} wide ones`);
    expect(!whole && wide <= 4, `Zooming out six times drew ${whole} whole views and ${wide} wide ones.`);
    await compare('six times smaller');

    // Paint where only the wide picture shows it is in that at once.
    camera = { x: 300, y: 260, zoom: 1.4, angle: 0, mirrored: false };
    await view.settle(doc.layers, camera);
    const around = (await step({ zoom: 1.2 })).wide;
    await step({ zoom: 0.8 });
    const off = paint(doc, ids.Top!, [220, 30, 30], () => 255, ['0,0']);
    view.restore(off, doc.layers);
    fresh.restore(off, doc.layers);
    await view.settle(doc.layers, { ...camera, zoom: 1.4 });
    await step({ zoom: 1.2 });
    await step({ zoom: 0.8 });
    // Fine lines blur into even color there. Paint that is missing would come to far more.
    await compare('after paint beside it', 10);
    const again = (await step({ zoom: 0.78 })).wide;
    report(`The wide picture blends ${(around / entire * 100).toFixed(0)}% of a whole view, and ${again} pixels for the next step`);
    expect(around > 0 && around <= entire * 0.3 && !again, `The wide picture blended ${around} pixels of ${entire}, and ${again} for the next step.`);
    // Pages that come in for the latest whole frame are no change of the drawing.
    const late = await open();
    try {
      const near = { ...camera, zoom: 1.6 };
      await late.settle(doc.layers, { ...camera, zoom: 0.1 });
      await late.render(doc.layers, near, false, 'hurry');
      const missing = late.stats().virtual!.pending;
      await late.loaded();
      const next = await late.render(doc.layers, { ...near, zoom: 1.65 }, false, 'hurry');
      report(`${missing} pages came in after a whole frame, and the next step ${next.whole ? 'drew the view again' : 'took its picture'}`);
      expect(missing > 0 && !next.whole, `The next step drew the whole view again as ${missing} pages came in.`);
    } finally {
      late.destroy();
    }

    await step({ zoom: 0.65 });
    await view.settle(doc.layers, camera);
    const changes = paint(doc, ids.Paper!, [40, 200, 90], () => 255, ['1,1']);
    view.restore(changes, doc.layers);
    fresh.restore(changes, doc.layers);
    expect(!!(await step({ zoom: 0.66 })).blended, 'A picture from before a change stood in for the view.');

    await step({ zoom: 0.7 });
    await view.settle(doc.layers, camera);
    await fresh.settle(doc.layers, camera);
    const difference = largest(view.presented(), fresh.presented());
    report(`Once it rests, the view is ${difference} from one that never moved`);
    expect(difference <= 1, `Once it rests, the view is ${difference} from one that never moved.`);
  } finally {
    view.destroy();
    fresh.destroy();
  }
}

/**
 * Moves the view over a frame whose background is all that it shows in most places. The background has to be there in every
 * frame that the moving view presents, also where it has just come into view and where an earlier picture stands in.
 */
export async function verifyMovingBackground(report: (message: string) => void) {
  const { doc } = drawing();
  const color = [20, 120, 220] as const;
  const frame = { left: 220, top: 200, width: 400, height: 140 };
  doc.changeLayer({ type: 'add-frame', frame: { ...frame, clips: true, background: [...color] } });
  const view = await open();
  try {
    let camera: Camera = { x: 300, y: 260, zoom: 1, angle: 0, mirrored: false };
    // Where a page is not in yet its overview stands in, which has one pixel for 16 and so a blurred edge.
    const inside = 32;
    /** Compares the background at places all over the frame, as far as these are in view. */
    const look = (what: string) => {
      const picture = view.presented();
      let seen = 0;
      for (let y = frame.top + inside; y < frame.top + frame.height - inside; y += 10) {
        for (let x = frame.left + inside; x < frame.left + frame.width - inside; x += 10) {
          const [column, row] = [Math.round((x - camera.x) * camera.zoom + side / 2), Math.round((y - camera.y) * camera.zoom + side / 2)];
          if (Math.min(column, row) < 0 || Math.max(column, row) >= side) {
            continue;
          }

          seen++;
          const found = [...picture.subarray((row * side + column) * 4, (row * side + column) * 4 + 3)];
          if (found.some((value, channel) => Math.abs(value - color[channel]!) > 1)) {
            throw new Error(`${what}: the background is ${found.join()} at ${x}, ${y}.`);
          }
        }
      }

      report(`${what}: the background shows at ${seen} places in view`);
      if (!seen) {
        throw new Error(`${what}: the frame is not in view.`);
      }
    };

    await view.settle(doc.layers, camera);
    look('at rest');
    for (const x of [320, 360, 420]) {
      camera = { ...camera, x };
      await view.render(doc.layers, camera, false, 'moving');
      look(`moved to ${x}`);
    }

    await view.settle(doc.layers, camera);
    for (const zoom of [1.1, 1.3]) {
      camera = { ...camera, zoom };
      await view.render(doc.layers, camera, false, 'hurry');
      if (view.blended()) {
        throw new Error(`At ${zoom} no earlier picture stood in for the view.`);
      }

      look(`an earlier picture at zoom ${zoom}`);
    }
  } finally {
    view.destroy();
  }
}

/**
 * Carries the pixels of a layer over a drawing whose frames take too long: while they go on, where they come and leave is
 * drawn coarsely for a quarter of the work and the rest stays sharp. Once they rest all is as if they had been put there
 * at once.
 */
export async function verifyCarriedLayer(report: (message: string) => void) {
  const { doc, ids } = drawing();
  const view = await open();
  const fresh = await open();
  const camera: Camera = { x: 300, y: 260, zoom: 1, angle: 0, mirrored: false };
  // A plain block, which tells where it is, among fine lines that blur into even color.
  const block = paint(doc, ids.Top!, [200, 20, 20], (x, y) => (x > 60 && x < 200 && y > 60 && y < 200 ? 255 : 0), ['1,1']);
  const own = doc.layers.find(({ id }) => id === ids.Top)!;
  const tiles = new Map(block.map(({ key, after }) => [key, after]));
  const at = (x: number, y: number) => [1, 0, x, 0, 1, y, 0, 0, 1] as const;
  const floating = (x: number, y: number) => ({
    layerId: own.id, bounds: { left: 256, top: 256, right: 512, bottom: 512 }, matrix: at(x, y), interpolation: 'smooth' as const, tiles
  });
  try {
    await view.settle(doc.layers, camera);
    view.renderer.setFloating(floating(0, 0));
    await view.settle(doc.layers, camera);
    let [sharp, coarse] = [0, 0];
    for (const step of [1, 2, 3, 4]) {
      view.renderer.moveFloating(at(step * 9, step * -7), 'smooth');
      const drawn = await view.render(doc.layers, camera, false, 'moving');
      sharp += view.blended();
      if (!drawn.settled) {
        throw new Error('A step that is not in a hurry was drawn coarsely.');
      }
    }

    for (const step of [5, 6, 7, 8]) {
      view.renderer.moveFloating(at(step * 9, step * -7), 'smooth');
      const drawn = await view.render(doc.layers, camera, false, 'hurry');
      coarse += view.stats().widePixels;
      if (drawn.settled || view.blended()) {
        throw new Error(`A step in a hurry blended ${view.blended()} pixels of layers in full.`);
      }
    }

    fresh.renderer.setFloating(floating(36, -28));
    await fresh.settle(doc.layers, camera);
    const before = apart(view.presented(), fresh.presented());
    fresh.renderer.moveFloating(at(72, -56), 'smooth');
    await fresh.settle(doc.layers, camera);
    const moving = apart(view.presented(), fresh.presented());
    await view.settle(doc.layers, camera);
    const rest = largest(view.presented(), fresh.presented());
    const message = `A coarse step blends ${((coarse / sharp) * 100).toFixed(0)}% of a sharp one and is ${moving.toFixed(1)} levels from it on average, ${before.toFixed(1)} from where it was four steps before; ${rest} once it rests`;
    report(message);
    if (coarse > sharp * 0.5 || !coarse || moving > before / 2 || rest > 1) {
      throw new Error(message);
    }
  } finally {
    view.destroy();
    fresh.destroy();
  }
}

/**
 * Shows more layers than the atlas has room to keep sharp ahead of time. All of them must come from the atlas, not from
 * their tiles read anew for each frame, and look as an exact render does as long as each has room for its few pages.
 */
export async function verifyManyLayers(report: (message: string) => void) {
  await showLayers(400, 1, report);
  // Four pages of every level meet at the origin.
  await showLayers(300, -1, report);
  await crowd(report);
}

/**
 * Moves over more layers than there is room for at the sharpness of the screen, so that how sharp each is changes from
 * step to step. No step may draw the whole view for it, and once the view rests all of it must be as sharp as if it had
 * never moved.
 */
async function crowd(report: (message: string) => void) {
  const doc = createDocument();
  for (let index = 0; index < 700; index++) {
    if (index) {
      doc.changeLayer({ type: 'add' });
    }

    const [x, y] = [index % 5, Math.floor(index / 5) % 4];
    paint(doc, doc.activeId, [index % 256, (index * 7) % 256, 90], (x, y) => ((x >> 3) + (y >> 3) + index) % 11 ? 0 : 90, [`${x},${y}`, `${x + 1},${y}`, `${x},${y + 1}`, `${x + 1},${y + 1}`]);
  }

  const view = await open();
  const fresh = await open();
  try {
    let camera: Camera = { x: 500, y: 500, zoom: 0.5, angle: 0, mirrored: false };
    await view.settle(doc.layers, camera);
    let whole = 0;
    for (let step = 0; step < 12; step++) {
      camera = { ...camera, x: camera.x + 34, y: camera.y + 10 };
      await view.render(doc.layers, camera, false, 'moving');
      whole += Number(view.update().full);
    }

    await view.settle(doc.layers, camera);
    await fresh.settle(doc.layers, camera);
    const difference = largest(view.presented(), fresh.presented());
    const message = `700 layers in little room: ${whole} of 12 steps drew the whole view, ${difference} from the view that never moved`;
    report(message);
    if (whole || difference > 1) {
      throw new Error(message);
    }
  } finally {
    view.destroy();
    fresh.destroy();
  }
}

/** `count` layers, each on the tiles from `corner` on. */
async function showLayers(count: number, corner: 1 | -1, report: (message: string) => void) {
  const doc = createDocument();
  for (let index = 0; index < count; index++) {
    if (index) {
      doc.changeLayer({ type: 'add' });
    }

    paint(doc, doc.activeId, [index % 256, (index * 7) % 256, 90], (x, y) => ((x >> 5) + (y >> 5) + index) % 9 ? 0 : 120, corner > 0 ? [`${1 + (index % 3)},${1 + (index % 2)}`] : ['-1,-1', '0,-1', '-1,0', '0,0']);
  }

  const view = await open();
  try {
    let camera: Camera = { x: corner > 0 ? 520 : 8, y: corner > 0 ? 500 : -12, zoom: 1, angle: 0, mirrored: false };
    await view.settle(doc.layers, camera);
    camera = { ...camera, x: camera.x + 6 };
    await view.render(doc.layers, camera);
    const step = view.update().pixels / side ** 2;
    // Look elsewhere and back at pixels that lie on those of the screen, where hundreds of layers add up no rounding.
    await view.render(doc.layers, { ...camera, zoom: 1.01 });
    await view.settle(doc.layers, camera);
    const { sourceTileDraws, previewTileDraws } = view.stats();
    const shown = view.presented();
    await view.render(doc.layers, camera, true);
    const difference = largest(shown, view.presented());
    const message = `${count} layers${corner > 0 ? '' : ' around the origin'}: ${sourceTileDraws} tiles drawn of their own, a step to the side draws ${(step * 100).toFixed(1)}% of the view, ${difference} from an exact render`;
    report(message);
    if (sourceTileDraws || previewTileDraws || step > 0.1 || difference > 1) {
      throw new Error(message);
    }
  } finally {
    view.destroy();
  }
}

export const side = 256;
const span = [-1, 0, 1, 2, 3];
const everywhere = span.flatMap((x) => span.map((y) => `${x},${y}`));

/** Paper, a wash, Ink (Multiply) with Shade clipped to it, a Screen folder of two layers, and Top. */
function drawing() {
  const doc = createDocument();
  const ids: Record<string, string> = { Paper: doc.activeId };
  const add = (name: string, color: [number, number, number], alpha: (x: number, y: number) => number, parentId: string | null = null) => {
    doc.changeLayer({ type: 'add', place: { parentId, side: 'above' } });
    ids[name] = doc.activeId;
    paint(doc, doc.activeId, color, alpha, everywhere);
  };

  paint(doc, doc.activeId, [250, 240, 220], (x) => 255 - Math.floor(x / 2), everywhere);
  add('Wash', [30, 120, 200], (x, y) => (x * 3 + y) % 256);
  add('Ink', [20, 60, 160], (x, y) => (x + y) % 256);
  doc.changeLayer({ type: 'update', id: ids.Ink!, patch: { blend: 'multiply' } });
  add('Shade', [200, 200, 40], (_x, y) => y);
  doc.changeLayer({ type: 'update', id: ids.Shade!, patch: { clipping: true } });
  doc.changeLayer({ type: 'add-group' });
  const folder = doc.activeId;
  doc.changeLayer({ type: 'update', id: folder, patch: { blend: 'screen' } });
  add('Inside', [90, 90, 30], (x) => x, folder);
  add('Inside above', [10, 160, 30], (_x, y) => 255 - y, folder);
  add('Top', [255, 255, 255], (x, y) => (x * y) % 200);
  return { doc, ids };
}

/** Fills the tiles `keys` of layer `layerId` with `color` at the alpha `alpha(x, y)`. Returns the changes. */
export function paint(
  doc: ReturnType<typeof createDocument>, layerId: string, color: [number, number, number],
  alpha: (x: number, y: number) => number, keys: readonly string[]
) {
  const pixels = new Uint8Array(TILE_BYTES);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const a = alpha(x, y);
      pixels.set([...color.map((channel) => Math.round((channel * a) / 255)), a], (y * 256 + x) * 4);
    }
  }

  const { tiles } = doc.layers.find((layer) => layer.id === layerId)!;
  const changes = keys.map((key) => ({ layerId, key, before: tiles.get(key), after: pixels.slice() }));
  doc.commit(changes);
  return changes;
}

export async function open() {
  const errors: string[] = [];
  const canvas = new OffscreenCanvas(side, side);
  let refined = 0;
  const screen = new OffscreenCanvas(side, side).getContext('2d', { willReadFrequently: true })!;
  let onScreen = false;
  const renderer = await createPaintRenderer(canvas, (message) => errors.push(message), {
    virtualTexture: true, onRefine: () => refined++,
    onPresent(shown) {
      screen.drawImage(shown, 0, 0);
      onScreen = true;
    }
  });
  type Layers = Parameters<typeof renderer.render>[0];
  const render = async (layers: Layers, camera: Camera, exact = false, pace?: 'moving' | 'hurry') => {
    onScreen = false;
    const drawn = await renderer.render(layers, camera, { width: side, height: side }, 1, exact, undefined, false, pace);
    await renderer.submitted();
    if (errors.length) {
      throw new Error(errors.join('\n'));
    }

    return drawn;
  };

  return {
    renderer,
    render,
    destroy: () => renderer.destroy(),
    restore: renderer.restore,
    blended: () => renderer.stats().blendedPixels,
    stats: () => renderer.stats(),
    /** Resolves once the pages that the latest frame asked for are in. */
    loaded: () => renderer.whenOverviewIdle?.(),
    /** What the latest frame drew anew. */
    update: () => renderer.stats().viewportUpdate,
    /** Draws a frame for the pages that came in since the last one, as the editor does, until all are there. */
    async watch(layers: Layers, camera: Camera, drawn: () => void) {
      for (let seen = -1; seen !== refined || renderer.stats().virtual!.pending;) {
        if (seen !== refined) {
          seen = refined;
          await render(layers, camera);
          drawn();
        }

        await new Promise((resolve) => setTimeout(resolve));
      }
    },
    /** Draws until every page is on the screen. */
    async settle(layers: Layers, camera: Camera) {
      let seen: number;
      do {
        seen = refined;
        await render(layers, camera);
        await renderer.whenOverviewIdle?.();
      } while (seen !== refined);
    },
    /** What the latest frame put on the canvas. Throws for one that left there what an earlier frame did. */
    presented() {
      if (!onScreen) {
        throw new Error('The frame did not reach the canvas.');
      }

      return screen.getImageData(0, 0, side, side).data;
    }
  };
}

/** The average difference between two images. */
export function apart(a: ArrayLike<number>, b: ArrayLike<number>) {
  let sum = 0;
  for (let index = 0; index < a.length; index++) {
    sum += Math.abs(a[index]! - b[index]!);
  }

  return sum / a.length;
}

/** The largest difference between two images in any channel. */
export function largest(a: ArrayLike<number>, b: ArrayLike<number>) {
  let most = 0;
  for (let index = 0; index < a.length; index++) {
    most = Math.max(most, Math.abs(a[index]! - b[index]!));
  }

  return most;
}
