import { defaultCamera, worldToScreen, type Camera, type Point } from '@taperpaint/core/camera';
import type { CanvasMark } from '@taperpaint/core/canvasMarks';
import { createDocument } from '@taperpaint/core/document';
import { createPaintRenderer } from '@taperpaint/core/gpu/renderer';
import { createMarksOverlay } from '@taperpaint/core/testing/gpu/marksOverlay';
import { tgpu } from 'typegpu';

/**
 * Draws each kind of mark on the GPU and reads where it landed: on the points of the drawing the camera shows there,
 * as wide in CSS pixels as it says at any zoom, turn and density; then that a view shows them and an export does not.
 */
export async function verifyMarks(report: (message: string) => void) {
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) {
    throw new Error('WebGPU adapter unavailable');
  }

  const device = await adapter.requestDevice();
  const errors: string[] = [];
  device.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
  const root = tgpu.initFromDevice({ device });
  const overlay = createMarksOverlay(root, 'rgba8unorm');
  try {
    for (const [name, camera, density] of views) {
      const show = async (...marks: CanvasMark[]) => {
        overlay.set({ part: 'check', order: 0, marks });
        const pixels = await presented(device, overlay, camera, density);
        assert(errors.length === 0, errors.join('\n'));
        /** The coverage at a point of the drawing, or CSS pixels away from it on the screen. */
        return (point: Point, offset: Point = { x: 0, y: 0 }) => {
          const { x, y } = worldToScreen(point, camera, size);
          const at = (Math.floor((y + offset.y) * density) * size.width * density + Math.floor((x + offset.x) * density)) * 4;
          return [...pixels.subarray(at, at + 4)];
        };
      };
      /** Points of the drawing this many CSS pixels from the middle of the view, whatever it shows. */
      const shown = (x: number, y: number) => ({ x: camera.x + x / camera.zoom, y: camera.y + y / camera.zoom });
      const flat = (...points: Point[]) => points.flatMap(({ x, y }) => [x, y]);
      const across = turned(camera, { x: 0, y: 1 });
      const beside = (distance: number) => ({ x: across.x * distance, y: across.y * distance });

      const [a, b] = [shown(-40, 10), shown(40, 10)];
      let at = await show({ kind: 'line', points: flat(a, b), color: '#ff0000', width: 6 });
      for (const x of [-38, 0, 38]) {
        filled(at(shown(x, 10)), [255, 0, 0, 255], `${name}: the line at ${x}`);
        filled(at(shown(x, 10), beside(2)), [255, 0, 0, 255], `${name}: 2 px from its middle`);
        filled(at(shown(x, 10), beside(5)), [0, 0, 0, 0], `${name}: 5 px from its middle`);
      }

      at = await show({ kind: 'line', points: flat(a, b), color: '#ff0000', width: 6, dash: [20, 10] });
      filled(at(shown(-30, 10)), [255, 0, 0, 255], `${name}: the first dash`);
      filled(at(shown(-15, 10)), [0, 0, 0, 0], `${name}: the first gap`);
      filled(at(shown(0, 10)), [255, 0, 0, 255], `${name}: the second dash`);

      // A corner is as wide as the lines that meet in it, with no notch on its outside.
      at = await show({ kind: 'line', points: flat(shown(-30, -30), shown(30, -30), shown(30, 30)), closed: true, color: '#00ff0080', width: 8 });
      filled(at(shown(32, -32)), [0, 128, 0, 128], `${name}: the outside of a corner`);
      filled(at(shown(30, 0)), [0, 128, 0, 128], `${name}: a line through see-through paint`);

      const curve = [shown(-40, 30), shown(-40, -50), shown(40, -50), shown(40, 30)] as const;
      at = await show({ kind: 'curve', points: flat(...curve), color: '#0000ff', width: 4 });
      for (const t of [0.03, 0.2, 0.5, 0.71, 0.97]) {
        filled(at(onCurve(curve, t)), [0, 0, 255, 255], `${name}: the curve at ${t}`);
      }
      filled(at(shown(0, 30)), [0, 0, 0, 0], `${name}: between the ends of the curve`);

      at = await show(
        { kind: 'area', points: flat(shown(-50, -50), shown(0, -50), shown(0, 0), shown(-50, 0)), color: '#336699' },
        { kind: 'points', points: flat(shown(-25, -25), shown(25, 25)), shape: 'circle', size: 16, fill: '#ffffff', color: '#ff0000', width: 3 }
      );
      filled(at(shown(-45, -25)), [51, 102, 153, 255], `${name}: an area`);
      filled(at(shown(-25, -25)), [255, 255, 255, 255], `${name}: the later mark is over the area`);
      filled(at(shown(25, 25), { x: 6, y: 0 }), [255, 0, 0, 255], `${name}: the line of a point`);
      filled(at(shown(25, 25), { x: 11, y: 0 }), [0, 0, 0, 0], `${name}: outside of a point`);

      const away = turned(camera, { x: 0, y: -30 });
      at = await show(
        { kind: 'stem', at: [a.x, a.y], offset: [0, -30], color: '#ff0000', width: 3 },
        { kind: 'points', points: flat(a), offset: [0, -30], shape: 'square', size: 10, fill: '#00ff00' }
      );
      filled(at(a, away), [0, 255, 0, 255], `${name}: a mark beside its point`);
      filled(at(a, { x: away.x / 2, y: away.y / 2 }), [255, 0, 0, 255], `${name}: the stem to it`);

      at = await show({
        kind: 'points', points: flat(shown(5000, 0)), shape: 'square', size: 12, fill: '#00ff00',
        within: { left: 20, top: 20, width: 88, height: 88 }
      });
      const edge = worldToScreen(shown(5000, 0), camera, size);
      const kept = { x: Math.max(20, Math.min(108, edge.x)), y: Math.max(20, Math.min(108, edge.y)) };
      const middle = worldToScreen(camera, camera, size);
      filled(at(camera, { x: kept.x - middle.x, y: kept.y - middle.y }), [0, 255, 0, 255], `${name}: a point beyond the view`);

      const [corner, opposite] = [shown(-40, -40), shown(40, 40)];
      at = await show({
        kind: 'picture', width: 2, height: 2,
        rect: { left: corner.x, top: corner.y, width: opposite.x - corner.x, height: opposite.y - corner.y },
        pixels: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 128])
      });
      filled(at(shown(-20, -20)), [255, 0, 0, 255], `${name}: the first square of a picture`);
      filled(at(shown(20, -3)), [0, 255, 0, 255], `${name}: the second one, up to its edge`);
      filled(at(shown(20, 20)), [128, 128, 128, 128], `${name}: a see-through one`);

      at = await show({ kind: 'label', at: [camera.x, camera.y], text: '████', color: '#ff0000', box: '#0000ff', size: 20 });
      filled(at(camera, { x: 20, y: -7 }), [255, 0, 0, 255], `${name}: the letters of a label`);
      filled(at(camera, { x: -2, y: -7 }), [0, 0, 255, 255], `${name}: its box`);
    }

    report('PASS: lines, dashes, corners, curves, areas, points, stems, pictures and names land where the camera shows them');

    overlay.set({ part: 'lower', order: 2, marks: [{ kind: 'area', points: [-9, -9, 9, -9, 9, 9, -9, 9], color: '#ff0000' }] });
    overlay.set({ part: 'check', order: 1, marks: [{ kind: 'area', points: [-9, -9, 9, -9, 9, 9, -9, 9], color: '#00ff00' }] });
    const center = async () => {
      const pixels = await presented(device, overlay, defaultCamera(), 1);
      return [...pixels.subarray((64 * 128 + 64) * 4, (64 * 128 + 64) * 4 + 4)];
    };
    filled(await center(), [255, 0, 0, 255], 'The part with the higher order');
    overlay.set({ part: 'lower', order: 2, marks: [] });
    filled(await center(), [0, 255, 0, 255], 'What is left once a part is taken away');
    report('PASS: parts keep their order and go away without marks');
  } finally {
    overlay.destroy();
    device.destroy();
  }

  await verifyViews(report);
  report('ALL MARK CHECKS PASSED');
}

/** The views that ask for marks show them; other views and exact ones do not. */
async function verifyViews(report: (message: string) => void) {
  const canvas = new OffscreenCanvas(64, 64);
  const errors: string[] = [];
  const renderer = await createPaintRenderer(canvas, (message) => errors.push(message));
  try {
    const document = createDocument();
    renderer.setMarks({ part: 'check', order: 0, marks: [{ kind: 'area', points: [-90, -90, 90, -90, 90, 90, -90, 90], color: '#ff0000' }] });
    const color = async (exact: boolean, marks: boolean) => {
      await renderer.render(document.layers, defaultCamera(), { width: 64, height: 64 }, 1, exact, canvas, marks);
      const copy = new OffscreenCanvas(64, 64);
      const context = copy.getContext('2d')!;
      context.drawImage(canvas, 0, 0);
      return [...context.getImageData(32, 32, 1, 1).data].slice(0, 3);
    };
    const paper = await color(false, false);
    assert(paper[1]! > 200, `A view without marks shows ${paper}`);
    assert(String(await color(false, true)) === '255,0,0', 'The view does not show the marks');
    assert(String(await color(true, true)) === String(paper), 'An exact view shows the marks');
    assert(String(await color(false, false)) === String(paper), 'The marks stay in the picture of the drawing');
    assert(errors.length === 0, errors.join('\n'));
    report('PASS: marks show over the editing view alone');
  } finally {
    renderer.destroy();
  }
}

const size = { width: 128, height: 128 };

const views: readonly [name: string, camera: Camera, density: number][] = [
  ['Plain', defaultCamera(), 1],
  ['Turned', { x: 300, y: -200, zoom: 0.37, angle: 0.9, mirrored: false }, 2],
  ['Mirrored', { x: -1200.5, y: 4000.25, zoom: 7.5, angle: -2.2, mirrored: true }, 1]
];

/** A length along the axes of the drawing as the screen shows it. */
function turned(camera: Camera, { x, y }: Point): Point {
  const from = worldToScreen(camera, camera, size);
  const to = worldToScreen({ x: camera.x + x / camera.zoom, y: camera.y + y / camera.zoom }, camera, size);
  return { x: to.x - from.x, y: to.y - from.y };
}

function onCurve([a, b, c, d]: readonly [Point, Point, Point, Point], t: number): Point {
  const u = 1 - t;
  const along = (axis: 'x' | 'y') =>
    u ** 3 * a[axis] + 3 * u * u * t * b[axis] + 3 * u * t * t * c[axis] + t ** 3 * d[axis];
  return { x: along('x'), y: along('y') };
}

async function presented(device: GPUDevice, overlay: ReturnType<typeof createMarksOverlay>, camera: Camera, density: number) {
  const [width, height] = [size.width * density, size.height * density];
  const texture = device.createTexture({
    size: [width, height], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC
  });
  const buffer = device.createBuffer({ size: width * height * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  try {
    const encoder = device.createCommandEncoder();
    const view = texture.createView();
    encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }] }).end();
    overlay.render(encoder, view, camera, size, width, height);
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: width * 4 }, [width, height]);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    return new Uint8Array(buffer.getMappedRange()).slice();
  } finally {
    buffer.destroy();
    texture.destroy();
  }
}

function filled(actual: number[], expected: readonly number[], what: string) {
  assert(actual.every((value, index) => Math.abs(value - expected[index]!) <= 2), `${what} is ${actual} instead of ${expected}`);
}

function assert(value: boolean, message: string): asserts value {
  if (!value) {
    throw new Error(message);
  }
}
