import { curvePoint, isStraightCurve, type Curve } from '@taperpaint/core/bezier';
import { screenToWorld, worldToScreen, type Camera } from '@taperpaint/core/camera';
import { createDocument, type TileChange } from '@taperpaint/core/document';
import { createPaintRenderer } from '@taperpaint/core/gpu/renderer';
import { createShapesDraw, createShapesTarget } from '@taperpaint/core/testing/gpu/shapesDraw';
import { unpackTile } from '@taperpaint/core/tilePixels';
import { isGradient, type Paint } from '@taperpaint/core/vectorPaint';
import { miterLimit, placedOutline, type Curves, type VectorShape } from '@taperpaint/core/vectorShapes';
import { createVectorPainter, outlineData, pathData } from '@taperpaint/core/vectorTiles';
import { tgpu } from 'typegpu';
import { addMask } from './layerMaskVerification';

/**
 * Draws shapes from their curves and compares every pixel with a 2D canvas that draws the same paths under the same
 * camera: fills with holes, lines of each cap and join, see-through shapes, more of them than one round has room for and
 * edges without shades, gradients, at several zooms, turned and mirrored, and while the zoom changes. Then that a view shows a layer of them as an export shows
 * the pixels it has of them, with a mask and a layer clipped to it, also in the part of a frame that alone is drawn anew.
 */
export async function verifyShapes(report: (message: string) => void) {
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) {
    throw new Error('WebGPU adapter unavailable');
  }

  const device = await adapter.requestDevice();
  const errors: string[] = [];
  device.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
  const root = tgpu.initFromDevice({ device });
  try {
    for (const [name, camera, density] of views) {
      for (const [what, shapes] of Object.entries(scenes)) {
        const covers = coversOf(shapes, camera, density);
        const smooth = compared(await drawn(root, shapes, false, camera, density), painted(covers));
        const hard = compared(
          await drawn(root, shapes, true, camera, density),
          painted(covers.map((cover) => ({ ...cover, covered: { fill: rounded(cover.covered.fill), line: rounded(cover.covered.line) } }))),
          // A pixel that is covered by half may go either way.
          (index) => covers.some(({ covered: { fill, line } }) => [fill, line].some((cover) => Math.abs(cover[index]! - 0.5) < 0.12))
        );
        assert(errors.length === 0, errors.join('\n'));
        report(
          `${name}, ${what}: largest difference ${smooth.largest.toFixed(1)}, mean ${smooth.mean.toFixed(3)}; ` +
            `${hard.far} other pixels with hard edges`
        );
        // Where a line covers itself on the inner side of a corner, the two parts of a pixel add up.
        const corners = what === 'ends and corners' ? shapes.length : 0;
        assert(smooth.far <= corners && smooth.largest < 40, `${name}, ${what}: ${smooth.far} pixels are not covered as they should be`);
        assert(!hard.far, `${name}, ${what}: ${hard.far} pixels with hard edges are not as they should be`);
        if (what === 'gradients') {
          const inside = compared(await drawn(root, shapes, false, camera, density), painted(covers), (index) => onEdge(covers, index), 3);
          assert(!inside.far, `${name}: ${inside.far} pixels of gradients have another color`);
        }
      }
    }

    await verifySoftEdges(root, report);
    await verifyZoomSteps(root, report);
    await verifyGradientPixels(root, report);
    await verifyTogether(root, report);
    // Every one of the sides to its left adds to a pixel, and nothing of that may stay where they are over.
    for (const [what, shape] of Object.entries(streaky)) {
      const wide = 2048;
      const shown = await drawn(root, [shape], false, { x: wide / 2, y: 64, zoom: 1, angle: 0, mirrored: false }, 1, { width: wide, height: 128 });
      let beside = 0;
      for (let index = 0; index < 120 * wide; index++) {
        beside += Number(index % wide > 104 && shown[index * 4 + 3] !== 0);
      }

      report(`Beside ${what} ${beside} pixels are not empty`);
      assert(!beside, `${beside} pixels to the right of ${what} are not empty`);
    }
  } finally {
    device.destroy();
  }

  report('PASS: shapes cover what a canvas fills and strokes');
  await verifyLayers(report);
  report('ALL SHAPE CHECKS PASSED');
}

/**
 * Soft edges at every zoom and angle are what a Gaussian leaves of a box, which is known exactly, under a line and in a
 * gradient, and the pixels a layer has of them are those a view shows at their size.
 */
async function verifySoftEdges(root: ReturnType<typeof tgpu.initFromDevice>, report: (message: string) => void) {
  const [left, top, width, height] = [60, 80, 120, 70];
  for (const soft of [2, 9, 30]) {
    const whole: VectorShape = { id: 'soft', matrix: at(left, top), geometry: { kind: 'rect', width, height }, fill: '#ff0000', soft, opacity: 0.8 };
    // The same box, all of it red and its lower half in another red over that, as a drawing along a line.
    const drawing: VectorShape = { id: 'drawing', ...halves(left, top, width, height), soft, opacity: 0.8 };
    const looks = [...views, ['Very close', { x: left, y: 110, zoom: 40, angle: 0.4, mirrored: false }, 1] as const];
    for (const [what, shape, [name, camera, density]] of looks.flatMap((look) => [['', whole, look] as const, [' of a drawing', drawing, look] as const])) {
      const shown = await drawn(root, [shape], false, camera, density);
      const wide = size.width * density;
      let largest = 0;
      for (let index = 0; index < shown.length / 4; index++) {
        const place = { x: ((index % wide) + 0.5) / density, y: (Math.floor(index / wide) + 0.5) / density };
        const { x, y } = screenToWorld(place, camera, size);
        const wanted = 255 * 0.8 * (normal((x - left) / soft) - normal((x - left - width) / soft)) * (normal((y - top) / soft) - normal((y - top - height) / soft));
        largest = Math.max(largest, Math.abs(shown[index * 4]! - wanted), Math.abs(shown[index * 4 + 3]! - wanted));
      }

      report(`${name}, edges${what} soft over ${soft}: largest difference ${largest.toFixed(1)}`);
      // Each part of the drawing is rounded by itself, and where both end together that is a hundredth off.
      assert(largest <= (shape === drawing ? 3 : 2), `${name}: edges${what} soft over ${soft} are off by ${largest}`);
    }
  }

  const camera: Camera = { x: 64, y: 64, zoom: 1, angle: 0, mirrored: false };
  const drawing = { id: 'drawing', opacity: 0.6, ...halves(20, 60, 90, 40) } as VectorShape;
  const shapes = [scenes['fills and lines']!, [drawing], scenes.gradients!].flatMap((all) => all.map((shape, index) => ({ ...shape, soft: 1.5 + index * 3 })));
  const shown = await drawn(root, shapes, false, camera, 1);
  const tile = unpackTile(createVectorPainter().tile(shapes, '0,0')!);
  const { far, largest } = compared(shown, shown.map((_, index) => tile[Math.floor(index / 512) * 1024 + (index % 512)]!), () => false, 6);
  assert(!far, `${far} pixels of shapes with soft edges are not as the view shows them, by up to ${largest}`);
  report(`PASS: soft edges run out as a Gaussian does at every zoom, and their pixels are as a view shows them, but for ${largest.toFixed(1)}`);
}

/** A box as a contour of `LineArt`. */
function boxContour(left: number, top: number, right: number, bottom: number): number[] {
  return [
    left, top, left, top, right, top, right, top, right, top, right, bottom, right, bottom, right, bottom, left, bottom, left, bottom, left, bottom, left, top, left, top
  ];
}

/** A straight line whose drawing fills a box, in two parts of which the one lies over half of the other. */
function halves(left: number, top: number, width: number, height: number): Pick<VectorShape, 'geometry' | 'matrix' | 'stroke'> {
  const half = (y: number) => boxContour(0, y, width / height, 0.5);
  return {
    matrix: at(0, 0), geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: left, y: top + height / 2 }, { x: left + width, y: top + height / 2 }] }] },
    stroke: { color: '#000000', width: height, art: { length: width / height, parts: [{ color: '#ff0000', contours: [half(-0.5)] }, { color: '#ff0040', contours: [half(0)] }] } }
  };
}

/** The share of a Gaussian of deviation 1 that lies before `x`. */
function normal(x: number): number {
  if (Math.abs(x) > 6) {
    return x > 0 ? 1 : 0;
  }

  let [sum, term] = [x, x];
  for (let index = 1; index < 100; index++) {
    term *= (-x * x) / (2 * index);
    sum += term / (2 * index + 1);
  }

  return 0.5 + sum / Math.sqrt(2 * Math.PI);
}

/** The pixels a layer has of gradients are those a view shows at their size. */
async function verifyGradientPixels(root: ReturnType<typeof tgpu.initFromDevice>, report: (message: string) => void) {
  const shapes = scenes.gradients!;
  const camera: Camera = { x: 64, y: 64, zoom: 1, angle: 0, mirrored: false };
  const covers = coversOf(shapes, camera, 1);
  for (const hard of [false, true]) {
    const shown = await drawn(root, shapes, hard, camera, 1);
    const tile = unpackTile(createVectorPainter().tile(shapes, '0,0', hard)!);
    const part = shown.map((_, index) => tile[Math.floor(index / 512) * 1024 + (index % 512)]!);
    const { far, largest } = compared(shown, part, (index) => onEdge(covers, index), 3);
    assert(!far, `${far} pixels of gradients are not as the view shows them, by up to ${largest}${hard ? ', with hard edges' : ''}`);
  }

  report('PASS: the pixels of gradients are as a view shows them');
}

/** A see-through shape whose parts lie over each other lets through as one, in the pixels of its layer and under any camera. */
async function verifyTogether(root: ReturnType<typeof tgpu.initFromDevice>, report: (message: string) => void) {
  const line: VectorShape = {
    id: 'drawing', matrix: at(20, 60), geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 40 }, { x: 200, y: 40 }] }] }, fill: '#20a040',
    stroke: { color: '#000000', width: 80, art: { length: 1, repeats: { gap: 0 }, parts: [{ color: '#d02020', contours: [boxContour(0, -0.5, 1, 0.5)] }, { color: '#2040d0', contours: [boxContour(0.2, -0.2, 0.7, 0.3)] }] } }
  };
  const under: VectorShape = { id: 'under', matrix: at(50, 20), geometry: { kind: 'rect', width: 60, height: 200 }, fill: '#f0d020' };
  const over: VectorShape = { id: 'over', matrix: at(150, 80), geometry: { kind: 'ellipse', width: 70, height: 90 }, fill: '#102030', opacity: 0.6 };
  const scene = [under, { ...line, opacity: 0.5 }, over];
  const upright: Camera = { x: 128, y: 128, zoom: 1, angle: 0, mirrored: false };
  const tile = unpackTile(createVectorPainter().tile(scene, '0,0')!);
  const edges = edgesOf(tile);
  const { far } = compared(await drawn(root, scene, false, upright, 1, { width: 256, height: 256 }), tile, (index) => edges.has(index), 3);
  assert(!far, `${far} pixels of a see-through drawing are not as a view shows them`);

  for (const camera of [upright, { ...upright, zoom: 1.7, angle: 0.4 }, { x: 120, y: 100, zoom: 0.8, angle: -1.1, mirrored: true }]) {
    const wanted = [under, line, over].reduce<Promise<Float64Array>>(async (before, shape) => {
      const below = await before;
      const own = await drawn(root, [shape], false, camera, 1);
      const share = shape === line ? 0.5 : 1;
      return below.map((value, index) => own[index]! * share + value * (1 - (own[index | 3]! * share) / 255));
    }, Promise.resolve(new Float64Array(size.width * size.height * 4)));
    const { largest } = compared(await drawn(root, scene, false, camera, 1), await wanted);
    assert(largest < 3, `A see-through drawing is off by ${largest} at zoom ${camera.zoom}`);
  }

  report('PASS: a see-through shape of several parts lets through as one');
}

/** Whether an edge of a shape is in a pixel or in one beside it. */
function onEdge(covers: readonly Cover[], index: number) {
  return covers.some(({ covered: { fill, line } }) => [fill, line].some((cover) => {
    const across = Math.sqrt(cover.length);
    const around = [-across, 0, across].flatMap((row) => [index + row - 1, index + row, index + row + 1]);
    return around.some((beside) => cover[beside] !== undefined && cover[beside] !== cover[index]) || (cover[index]! > 0 && cover[index]! < 1);
  }));
}

/** After a change of zoom a view without time to spare shows its shapes at once, and one of them anew with every frame. */
async function verifyZoomSteps(root: ReturnType<typeof tgpu.initFromDevice>, report: (message: string) => void) {
  const { device } = root;
  const shapes = Object.values(scenes).flat().map((shape, index) => ({ ...shape, id: `${index}` }));
  const [width, height] = [size.width, size.height];
  const kept = createShapesTarget(root, width, height, 0);
  const draw = createShapesDraw(root);
  const texture = device.createTexture({
    size: [width, height], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC
  });
  const frame = async (camera: Camera) => {
    const encoder = device.createCommandEncoder();
    draw.draw(encoder, texture.createView(), kept, 'layer', shapes, false, camera, size, { x: 0, y: 0, width, height });
    const pixels = await readBack(device, encoder, texture);
    return pixels;
  };
  try {
    const camera: Camera = { x: 128, y: 128, zoom: 0.5, angle: 0, mirrored: false };
    await frame(camera);
    assert(!kept.unfinished(), 'Shapes that are new to a view wait for a later frame');
    const closer = { ...camera, zoom: 1.5 };
    const wanted = await drawn(root, shapes.map((shape) => ({ ...shape })), false, closer, 1);
    let frames = 0;
    let shown: Uint8Array;
    do {
      shown = await frame(closer);
      const { far } = compared(shown, wanted);
      assert(far < 60, `${far} pixels are far off while shapes are made anew`);
      frames++;
    } while (kept.unfinished() && frames < 100);

    assert(frames > 3 && frames <= shapes.length, `Shapes were made anew in ${frames} frames`);
    assert(compared(shown, wanted).largest === 0, 'Shapes made anew step by step look different');
    report(`PASS: ${shapes.length} shapes were made anew for another zoom in ${frames} frames, and showed in each`);
  } finally {
    kept.destroy();
    texture.destroy();
  }
}

/** A layer of shapes among others, as a view and as an export show it. */
async function verifyLayers(report: (message: string) => void) {
  const document = createDocument();
  const painter = createVectorPainter();
  const shapes = scenes['fills and lines']!;
  document.commit(tilesOf(shapes, document.activeId), undefined, { layerId: document.activeId, shapes });
  const base = document.activeId;
  addMask(document, base, (x) => Math.min(255, x * 2));
  document.changeLayer({ type: 'add' });
  const over = document.activeId;
  document.commit([{ layerId: over, key: '0,0', before: undefined, after: solid([200, 60, 20, 255]) }]);
  document.changeLayer({ type: 'update', id: over, patch: { clipping: true, opacity: 0.5 } });

  const canvas = new OffscreenCanvas(256, 256);
  const errors: string[] = [];
  const renderer = await createPaintRenderer(canvas, (message) => errors.push(message));
  const camera: Camera = { x: 128, y: 128, zoom: 1, angle: 0, mirrored: false };
  const picture = async (exact: boolean) => {
    await renderer.render(document.layers, camera, { width: 256, height: 256 }, 1, exact);
    const copy = new OffscreenCanvas(256, 256).getContext('2d')!;
    copy.drawImage(canvas, 0, 0);
    assert(errors.length === 0, errors.join('\n'));
    return copy.getImageData(0, 0, 256, 256).data;
  };
  const same = async (what: string) => {
    const [view, pixels] = [await picture(false), await picture(true)];
    // Canvases shade edges more coarsely; everywhere else both are the same but for rounding.
    const edges = edgesOf(unpackTile(document.layers.find(({ id }) => id === base)!.tiles.get('0,0')!));
    const { far } = compared(view, pixels, (index) => edges.has(index), 2);
    report(`${what}: ${far} pixels away from its edges differ from its pixels, which has ${edges.size} on them`);
    assert(!far, `${what}: ${far} pixels differ from those of the layer`);
    return view;
  };

  try {
    const before = await same('A masked layer of shapes with another clipped to it');
    // Moved shapes: only where they were and are is drawn anew.
    const moved = shapes.map((shape, index) => (index ? shape : { ...shape, matrix: [1, 0, 0, 1, 70, 90] as VectorShape['matrix'] }));
    const changes = tilesOf(moved, base).map((change) => ({ ...change, before: document.layers[0]!.tiles.get(change.key) }));
    document.commit(changes, undefined, { layerId: base, shapes: moved });
    renderer.restore(changes, document.layers);
    renderer.redraw(changes.map(({ key }) => key));
    const after = await same('The same layer after one of its shapes moved');
    assert(before.some((value, index) => Math.abs(value - after[index]!) > 60), 'The moved shape is where it was');
    report('PASS: a view shows shapes as their pixels, under masks and clipped layers');
  } finally {
    renderer.destroy();
  }

  function tilesOf(shapes: readonly VectorShape[], layerId: string): TileChange[] {
    return [{ layerId, key: '0,0', before: undefined, after: painter.tile(shapes, '0,0') }];
  }
}

const size = { width: 128, height: 128 };

const views: readonly [name: string, camera: Camera, density: number][] = [
  ['Plain', { x: 128, y: 128, zoom: 0.5, angle: 0, mirrored: false }, 1],
  ['Close', { x: 100.3, y: 81.7, zoom: 3.3, angle: 0, mirrored: false }, 2],
  ['Turned', { x: 128, y: 120, zoom: 0.73, angle: 0.9, mirrored: false }, 2],
  ['Mirrored', { x: 90, y: 90, zoom: 1.9, angle: -2.2, mirrored: true }, 1],
  ['Quarter turned', { x: 128, y: 128, zoom: 1, angle: Math.PI / 2, mirrored: false }, 1]
];

const at = (x: number, y: number): VectorShape['matrix'] => [1, 0, 0, 1, x, y];
const bent = { closed: false, nodes: [{ x: 0, y: 60 }, { x: 40, y: 0 }, { x: 60, y: 70, in: { x: 30, y: 60 }, out: { x: 90, y: 80 } }, { x: 120, y: 10 }] };

const scenes: Record<string, readonly VectorShape[]> = {
  'fills and lines': [
    { id: 'ellipse', matrix: at(20, 30), geometry: { kind: 'ellipse', width: 130, height: 90 }, fill: '#d04020', stroke: { color: '#102030', width: 5 } },
    { id: 'turned', matrix: [0.8, 0.6, -0.6, 0.8, 150, 20], geometry: { kind: 'rect', width: 80, height: 50 }, fill: '#2060c0', stroke: { color: '#f0d020', width: 9, join: 'miter' } },
    {
      id: 'hole', matrix: at(60, 120), fill: '#30a050',
      geometry: { kind: 'path', subpaths: [
        { closed: true, nodes: [{ x: 0, y: 0 }, { x: 110, y: 10 }, { x: 100, y: 100 }, { x: 5, y: 90 }] },
        { closed: true, nodes: [{ x: 30, y: 30 }, { x: 35, y: 65 }, { x: 70, y: 70 }, { x: 75, y: 35 }] }
      ] }
    }
  ],
  'ends and corners': ([undefined, 'butt', 'square'] as const).flatMap((cap, row) => ([undefined, 'miter', 'bevel'] as const).map((join, column): VectorShape => ({
    id: `${cap} ${join}`, matrix: [0.55, 0, 0, 0.55, 20 + column * 78, 20 + row * 78], geometry: { kind: 'path', subpaths: [bent] }, stroke: { color: '#303848', width: 11, ...(cap && { cap }), ...(join && { join }) }
  }))),
  // A canvas has dashes too, but does not make them fit.
  dashes: [
    { id: 'round', matrix: at(20, 20), geometry: { kind: 'ellipse', width: 100, height: 70 }, fill: '#f0e0c0', stroke: { color: '#a03020', width: 6, dash: { pattern: [2, 2.5], offset: 1.2 } } },
    { id: 'flat', matrix: [0.8, 0.6, -0.6, 0.8, 190, 20], geometry: { kind: 'rect', width: 80, height: 60, radius: 18 }, stroke: { color: '#204080', width: 8, cap: 'butt', join: 'miter', dash: { pattern: [3, 1, 0.5, 1] } } },
    { id: 'dots', matrix: [0.9, 0, 0, 0.9, 30, 130], geometry: { kind: 'path', subpaths: [bent] }, stroke: { color: '#207040', width: 7, dash: { pattern: [0, 1.8] } } }
  ],
  // Each as large as the view and more, so that every one takes a round of its own.
  'large see-through shapes': ['#ff0000', '#00c000', '#0000ff'].map((fill, index): VectorShape => ({
    id: fill, matrix: at(index * 20, index * 30), geometry: { kind: 'ellipse', width: 230, height: 220 }, fill, opacity: 0.4, stroke: { color: '#000000', width: 6 }
  })),
  gradients: [
    {
      id: 'across', matrix: at(10, 10), geometry: { kind: 'rect', width: 100, height: 60 }, stroke: { color: '#203040', width: 4 },
      // Slanted, with a hard edge between two of its colors, and colors that end before the shape does.
      fill: { kind: 'linear', matrix: [60, 20, -10, 40, 30, 20], stops: [{ at: 0, color: '#ff0000' }, { at: 0.4, color: '#ffff00' }, { at: 0.4, color: '#0040ff' }, { at: 1, color: '#00c060' }] }
    },
    {
      id: 'around', matrix: [0.8, 0.6, -0.6, 0.8, 90, 60], geometry: { kind: 'ellipse', width: 110, height: 90 }, opacity: 0.7,
      fill: { kind: 'radial', matrix: [50, 30, -20, 35, 110, 130], focus: { x: 0.5, y: -0.3 }, stops: [{ at: 0.1, color: '#ffffff' }, { at: 0.6, color: '#c02080', alpha: 0.6 }, { at: 1, color: '#101040' }] }
    },
    {
      id: 'along', matrix: at(20, 130), geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 0, y: 60, out: { x: 40, y: 0 } }, { x: 120, y: 40, in: { x: 60, y: 90 } }] }] },
      stroke: { width: 14, color: { kind: 'linear', matrix: [120, 0, 0, 120, 20, 130], stops: [{ at: 0, color: '#00a0ff' }, { at: 1, color: '#ff6000', alpha: 0.2 }] } }
    },
    // Without length there is only the end.
    { id: 'flat', matrix: at(150, 10), geometry: { kind: 'rect', width: 60, height: 40 }, fill: { kind: 'linear', matrix: [0, 0, 0, 0, 170, 20], stops: [{ at: 0, color: '#ff0000' }, { at: 1, color: '#208040' }] } }
  ]
};

/** Shapes on the left of the view with a hair far to the right, so that their bounds go there. */
const streaky: Record<string, VectorShape> = {
  'many leaning teeth': {
    id: 'teeth', matrix: at(0, 0), fill: '#000000', geometry: { kind: 'path', subpaths: [
      { closed: true, nodes: Array.from({ length: 1200 }, (_, index) => ({ x: 4 + index * 0.08, y: index % 2 ? 122.3 + Math.sin(index) * 3 : 5.7 + Math.cos(index) * 3 })) },
      { closed: true, nodes: [{ x: 100, y: 126 }, { x: 2048, y: 126.5 }, { x: 2048, y: 127 }] }
    ] }
  },
  'sides that are almost upright': {
    id: 'upright', matrix: at(0, 0), fill: '#000000', geometry: { kind: 'path', subpaths: [
      { closed: true, nodes: Array.from({ length: 200 }, (_, index) => ({ x: 4 + (index >> 1) + (index % 2) * 0.2, y: index % 2 === (index >> 1) % 2 ? 122.3 : 5.7 })) },
      { closed: true, nodes: [{ x: 100, y: 126 }, { x: 2048, y: 126.5 }, { x: 2048, y: 127 }] }
    ] }
  }
};

/** What the view shows of `shapes`, premultiplied. */
export async function drawn(
  root: ReturnType<typeof tgpu.initFromDevice>, shapes: readonly VectorShape[], hard: boolean, camera: Camera, density: number, view = size
) {
  const { device } = root;
  const [width, height] = [view.width * density, view.height * density];
  const texture = device.createTexture({
    size: [width, height], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC
  });
  const kept = createShapesTarget(root, width, height);
  try {
    const encoder = device.createCommandEncoder();
    const target = texture.createView();
    assert(
      createShapesDraw(root).draw(encoder, target, kept, 'layer', shapes, hard, camera, view, { x: 0, y: 0, width, height }), 'No shape is in view'
    );
    return await readBack(device, encoder, texture);
  } finally {
    kept.destroy();
    texture.destroy();
  }
}

/** Submits `encoder` and reads what `texture` shows then. */
async function readBack(device: GPUDevice, encoder: GPUCommandEncoder, texture: GPUTexture) {
  const { width, height } = texture;
  const buffer = device.createBuffer({ size: width * height * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  try {
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: width * 4 }, [width, height]);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    return new Uint8Array(buffer.getMappedRange()).slice();
  } finally {
    buffer.destroy();
  }
}

/** What a shape paints with and how much of each pixel that covers. */
type Cover = {
  opacity: number | undefined; covered: { fill: Float32Array; line: Float32Array };
  /** The color there, with straight alpha. */
  colors: { fill: ArrayLike<number>; line: ArrayLike<number> };
};

/** `outline` in very short straight sides, along which a canvas puts dashes exactly; of a curve it only guesses the length. */
function inStraightSides({ start, curves, closed }: Curves): Curves {
  let from = start;
  return {
    start, closed, curves: curves.flatMap(([out, into, to]) => {
      const curve: Curve = [from, out, into, to];
      from = to;
      const sides = isStraightCurve(curve) ? 1 : 500;
      return Array.from({ length: sides }, (_, index): Curves['curves'][number] => {
        const [a, b] = [curvePoint(curve, index / sides), curvePoint(curve, (index + 1) / sides)];
        return [a, b, b];
      });
    })
  };
}

/** How much of each pixel shapes cover by a 2D canvas, whose own shades are coarse, so it draws much larger and is averaged. */
function coversOf(shapes: readonly VectorShape[], camera: Camera, density: number): Cover[] {
  const [width, height] = [size.width * density, size.height * density];
  const [wide, high] = [width * finer, height * finer];
  const context = new OffscreenCanvas(wide, high).getContext('2d', { willReadFrequently: true })!;
  const origin = worldToScreen({ x: 0, y: 0 }, camera, size);
  const [right, down] = [worldToScreen({ x: 1, y: 0 }, camera, size), worldToScreen({ x: 0, y: 1 }, camera, size)];
  const placed = new DOMMatrix(
    [right.x - origin.x, right.y - origin.y, down.x - origin.x, down.y - origin.y, origin.x, origin.y].map((value) => value * density * finer)
  );
  // What is averaged for a pixel is a square of its size that stands upright on the drawing, however the view is turned.
  const steps = Array.from({ length: finer * 2 }, (_, index) => index - finer / 2);
  const [cos, sin] = [Math.cos(camera.angle), Math.sin(camera.angle)];
  const square = steps.flatMap((y) => steps.map((x) => [x, y] as const)).filter(([x, y]) => {
    const [across, down] = [x + 0.5 - finer / 2, y + 0.5 - finer / 2];
    return Math.max(Math.abs(across * cos + down * sin), Math.abs(down * cos - across * sin)) < finer / 2;
  });
  return shapes.map((shape) => {
    const { fill, stroke, opacity } = shape;
    const path = new Path2D(pathData(shape));
    return {
      opacity, colors: { fill: colorsOf(fill), line: colorsOf(stroke?.color) },
      covered: {
        fill: covered(() => fill && context.fill(path)),
        line: covered(() => {
          if (stroke) {
            context.miterLimit = miterLimit;
            context.lineWidth = stroke.width;
            context.lineCap = stroke.cap ?? 'round';
            context.lineJoin = stroke.join ?? 'round';
            context.setLineDash(stroke.dash?.pattern.map((length) => length * stroke.width) ?? []);
            context.lineDashOffset = (stroke.dash?.offset ?? 0) * stroke.width;
            context.stroke(stroke.dash ? new Path2D(outlineData(placedOutline(shape).map(inStraightSides))) : path);
          }
        })
      }
    };
  });

  /** The colors a canvas of the size of the view has when it is all painted with `paint`. */
  function colorsOf(paint: Paint | undefined): ArrayLike<number> {
    const context = new OffscreenCanvas(width, height).getContext('2d')!;
    context.beginPath();
    context.rect(0, 0, width, height);
    if (isGradient(paint)) {
      const { x, y } = paint.focus ?? { x: 0, y: 0 };
      const flat = !paint.matrix[0];
      const style = paint.kind === 'linear' ? context.createLinearGradient(0, 0, 1, 0) : context.createRadialGradient(x, y, 0, 0, 0, 1);
      paint.stops.forEach(({ at, color, alpha = 1 }) => style.addColorStop(at, color + Math.round(alpha * 255).toString(16).padStart(2, '0')));
      if (!flat) {
        // The outline is where it was made, and the gradient goes where the transform puts it.
        context.setTransform(new DOMMatrix().scale(1 / finer).multiply(placed));
        context.transform(...paint.matrix);
      }

      context.fillStyle = flat ? paint.stops.at(-1)!.color : style;
    } else {
      context.fillStyle = paint ?? 'transparent';
    }

    context.fill();
    return context.getImageData(0, 0, width, height).data;
  }

  /** How much of each pixel `draw` paints. */
  function covered(draw: () => void): Float32Array {
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, wide, high);
    context.setTransform(placed);
    draw();
    const { data } = context.getImageData(0, 0, wide, high);
    return new Float32Array(width * height).map((_, index) => {
      const [left, top] = [(index % width) * finer, Math.floor(index / width) * finer];
      let sum = 0;
      for (const [x, y] of square) {
        const [column, row] = [left + x, top + y];
        // What of the square lies beyond the canvas is taken to be as its edge is.
        sum += data[(Math.max(0, Math.min(high - 1, row)) * wide + Math.max(0, Math.min(wide - 1, column))) * 4 + 3]!;
      }

      return sum / (255 * square.length);
    });
  }
}

/** Those paints one over another, premultiplied. */
function painted(covers: readonly Cover[]): Float32Array {
  const out = new Float32Array(covers[0]!.covered.fill.length * 4);
  for (const { opacity = 1, covered, colors } of covers) {
    for (let index = 0; index < out.length; index++) {
      const alphas = [colors.line, colors.fill].map((color) => color[index | 3]! / 255) as [number, number];
      const lined = covered.line[index >> 2]! * alphas[0];
      const filled = covered.fill[index >> 2]! * alphas[1] * (1 - lined);
      const channel = (color: ArrayLike<number>) => (index % 4 === 3 ? 255 : color[index]!);
      const own = (channel(colors.line) * lined + channel(colors.fill) * filled) * opacity;
      out[index] = own + out[index]! * (1 - (lined + filled) * opacity);
    }
  }

  return out;
}

/** Pixels of the large canvas along a side of one of the view. */
const finer = 8;

function rounded(cover: Float32Array) {
  return cover.map((value) => Math.round(value));
}

/** How far the pixels of two pictures are from each other, and how many of those not to `skip` are further than allowed. */
export function compared(actual: ArrayLike<number>, expected: ArrayLike<number>, skip: (index: number) => boolean = () => false, tolerance = edgeTolerance) {
  let [largest, far, sum] = [0, 0, 0];
  for (let index = 0; index < actual.length; index += 4) {
    let difference = 0;
    for (let channel = 0; channel < 4; channel++) {
      difference = Math.max(difference, Math.abs(actual[index + channel]! - expected[index + channel]!));
    }

    sum += difference;
    largest = Math.max(largest, difference);
    far += Number(difference > tolerance && !skip(index / 4));
  }

  return { largest, far, mean: sum / (actual.length / 4) };
}

/** Levels by which an edge may differ: straight sides stand for curves, a tenth of a pixel off at most. */
const edgeTolerance = 25.5;

/** The pixels of a tile that some pixel around them differs from, and those along its sides. */
function edgesOf(tile: Uint8Array): Set<number> {
  const color = (x: number, y: number) => tile.subarray((y * 256 + x) * 4, (y * 256 + x) * 4 + 4).join();
  const steps = [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((x) => [x, y] as const));
  const edges = new Set<number>();
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      if (x % 255 === 0 || y % 255 === 0 || steps.some(([right, down]) => color(x + right, y + down) !== color(x, y))) {
        edges.add(y * 256 + x);
      }
    }
  }

  return edges;
}

function solid(color: readonly [number, number, number, number]) {
  return new Uint8Array(256 * 256 * 4).map((_, index) => color[index % 4]!);
}

export function assert(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}
