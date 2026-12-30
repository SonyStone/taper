import { decodePremultiplied, encodePremultiplied, retouchColor } from '@taperpaint/abr-brush/effects';
import { common, d, std, tgpu, type TgpuRoot } from 'typegpu';
import type { createCanvasPickup } from './canvasPickup';
import { commandBatch } from './commandBatch';

/** Full-resolution one-pixel retouch filter. Leased outputs let adjacent tiles finish reading
 * their original halos before any result is applied. Strength/blend/brush coverage are applied
 * by the ABR compositor, independently of this kernel. Native PSD/ABR kernel parity is unverified.
 */
export function createCanvasFilter(root: TgpuRoot) {
  const settings = root.createBuffer(d.vec4u).$usage('uniform');
  const pipeline = root.createRenderPipeline({
    vertex: common.fullScreenTriangle,
    fragment: filter,
    targets: { format: 'rgba8unorm' }
  });
  const free = new Map<string, ReturnType<typeof texture>[]>();
  const all: { texture: ReturnType<typeof texture>; bytes: number }[] = [];
  let written = '';
  return {
    /**
     * Filters all of an exact capture but its outermost pixels, which only their neighbours read. Encodes into
     * `commands` or submits at once. Encode every consumer into the same batch, or submit it, before releasing.
     */
    render(
      patch: Awaited<ReturnType<ReturnType<typeof createCanvasPickup>['capture']>>,
      sharpen: boolean,
      protect: boolean,
      linear = false,
      commands?: ReturnType<typeof commandBatch>
    ) {
      if (patch.width !== patch.region.width || patch.height !== patch.region.height) throw new Error('Retouch requires a full-resolution capture.');
      const [width, height] = [patch.width - 2, patch.height - 2];
      const size = `${width}x${height}`;
      let spare = free.get(size);
      if (!spare) {
        free.set(size, spare = []);
      }

      let output = spare.pop();
      if (!output) {
        output = texture(root, width, height);
        all.push({ texture: output, bytes: width * height * 4 });
      }

      const wanted = `${sharpen} ${protect} ${linear}`;
      if (written !== wanted) {
        // Passes that are waiting in the batch read the settings as they are.
        commands?.flush();
        settings.write(d.vec4u(Number(sharpen), Number(protect), Number(linear), 0));
        written = wanted;
      }

      const own = commands ?? commandBatch(root.device);
      const pass = own.encoder().beginRenderPass({
        colorAttachments: [
          {
            view: root.unwrap(output).createView(),
            loadOp: 'clear',
            storeOp: 'store'
          }
        ]
      });
      pipeline
        .with(pass)
        .with(root.createBindGroup(layout, { image: patch.texture, settings }))
        .draw(3);
      pass.end();
      if (!commands) {
        own.flush();
      }

      let released = false;
      return {
        texture: output,
        width,
        height,
        region: { x: patch.region.x + 1, y: patch.region.y + 1, width, height },
        release() {
          if (!released) {
            released = true;
            spare.push(output!);
          }
        }
      };
    },
    bytes: () => all.reduce((sum, { bytes }) => sum + bytes, 0),
    destroy() {
      for (const { texture } of all) texture.destroy();
      settings.destroy();
    }
  };
}
function texture(root: TgpuRoot, width: number, height: number) {
  return root.createTexture({ size: [width, height], format: 'rgba8unorm' }).$usage('render', 'sampled');
}
const layout = tgpu.bindGroupLayout({ image: { texture: d.texture2d() }, settings: { uniform: d.vec4u } });
const filter = tgpu.fragmentFn({ in: { position: d.builtin.position }, out: d.vec4f })((input) => {
  'use gpu';
  const xy = std.add(d.vec2i(input.position.xy), d.vec2i(1));
  const center = filterPixel(xy);
  let blurred = d.vec4f(0);
  let low = d.vec3f(1);
  let high = d.vec3f(0);
  for (const y of tgpu.unroll([-1, 0, 1])) {
    for (const x of tgpu.unroll([-1, 0, 1])) {
      const pixel = filterPixel(std.add(xy, d.vec2i(x, y)));
      const weight = (std.select(1, 2, x === 0) * std.select(1, 2, y === 0)) / 16;
      blurred = std.add(blurred, std.mul(pixel, weight));
      const rgb = std.div(pixel.rgb, std.max(0.00001, pixel.a));
      low = std.min(low, rgb);
      high = std.max(high, rgb);
    }
  }
  const result = retouchColor(center, blurred, low, high, layout.$.settings.x > 0, layout.$.settings.y > 0);
  if (layout.$.settings.z > 0) return encodePremultiplied(result);
  return result;
});

function filterPixel(xy: d.v2i) {
  'use gpu';
  const pixel = std.textureLoad(layout.$.image, xy, 0);
  if (layout.$.settings.z > 0) return decodePremultiplied(pixel);
  return pixel;
}
