import { d, std, tgpu, type TgpuRoot } from 'typegpu';
import { screenToWorld, worldToScreen, type Camera, type ViewSize } from '../camera';
import { fullscreenVertex, paperColor } from './shaders';

/**
 * A picture of the drawing around the open contents of a smart object, which a view shows under them wherever its
 * camera goes. It is taken once, a part larger than the view, and again where the view leaves it or comes much closer.
 */
export function createSurround(root: TgpuRoot, format: GPUTextureFormat) {
  const settings = root.createBuffer(layout.entries.view.uniform).$usage('uniform');
  const sampler = root.createSampler({ minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear' });
  const pipeline = root.createRenderPipeline({ vertex: fullscreenVertex, fragment, targets: { format } });
  let taken: { image: ReturnType<typeof makeImage>; camera: Camera; size: ViewSize } | undefined;
  let shade = shaded;

  return {
    /** Whether there is a picture to show. */
    get shown() {
      return !!taken;
    },
    /** Takes `source`, which shows the drawing around as `camera` of the contents and `size` would. */
    take(source: GPUTexture, camera: Camera, size: ViewSize) {
      const image = makeImage(root, source.width, source.height);
      const encoder = root.device.createCommandEncoder();
      encoder.copyTextureToTexture({ texture: source }, { texture: root.unwrap(image) }, [source.width, source.height]);
      root.device.queue.submit([encoder.finish()]);
      image.generateMipmaps();
      this.clear();
      taken = { image, camera: { ...camera }, size: { ...size } };
    },
    /** Whether the picture has all that a view shows, about as sharp as the view is. */
    covers(camera: Camera, size: ViewSize) {
      if (!taken || camera.zoom > taken.camera.zoom * 1.6) {
        return false;
      }

      const own = taken;
      return [[0, 0], [size.width, 0], [0, size.height], [size.width, size.height]].every(([x, y]) => {
        const at = worldToScreen(screenToWorld({ x: x!, y: y! }, camera, size), own.camera, own.size);
        return at.x >= -1 && at.y >= -1 && at.x <= own.size.width + 1 && at.y <= own.size.height + 1;
      });
    },
    /** Whether the drawing around steps back behind the contents, as it does at first, or shows in full. */
    setShaded(on: boolean) {
      shade = on ? shaded : 0;
    },
    /** Fills `target` with paper and the picture where it is known, for the contents to be drawn over. */
    draw(encoder: GPUCommandEncoder, target: GPUTextureView, camera: Camera, size: ViewSize, width: number, height: number) {
      const { image, camera: from, size: own } = taken!;
      const project = (x: number, y: number) => {
        const point = worldToScreen(screenToWorld({ x, y }, camera, size), from, own);
        return d.vec2f(point.x / own.width, point.y / own.height);
      };
      const origin = project(0, 0);
      const right = project(size.width, 0);
      const down = project(0, size.height);
      settings.write({
        origin,
        axisX: d.vec2f(right.x - origin.x, right.y - origin.y),
        axisY: d.vec2f(down.x - origin.x, down.y - origin.y),
        targetSize: d.vec2f(width, height),
        lod: Math.max(0, Math.log2(((from.zoom / camera.zoom) * image.props.size[0]) / own.width / (width / size.width))),
        shade
      });
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store' }] });
      pipeline.with(pass).with(root.createBindGroup(layout, { image, sampler, view: settings })).draw(3);
      pass.end();
    },
    clear() {
      taken?.image.destroy();
      taken = undefined;
    },
    bytes: () => (taken ? (taken.image.props.size[0] * taken.image.props.size[1] * 4 * 4) / 3 : 0),
    destroy() {
      this.clear();
      settings.destroy();
    }
  };
}

/** How far the drawing around fades towards the paper. */
const shaded = 0.6;

const layout = tgpu.bindGroupLayout({
  image: { texture: d.texture2d() },
  sampler: { sampler: 'filtering' },
  view: {
    uniform: d.struct({ origin: d.vec2f, axisX: d.vec2f, axisY: d.vec2f, targetSize: d.vec2f, lod: d.f32, shade: d.f32 })
  }
});
const fragment = tgpu.fragmentFn({ in: { position: d.builtin.position }, out: d.vec4f })((input) => {
  'use gpu';
  const view = layout.$.view;
  const p = std.div(input.position.xy, view.targetSize);
  const uv = std.add(view.origin, std.add(std.mul(view.axisX, p.x), std.mul(view.axisY, p.y)));
  const color = std.textureSampleLevel(layout.$.image, layout.$.sampler, uv, view.lod);
  const paper = d.vec3f(paperColor[0], paperColor[1], paperColor[2]);
  let shown = d.vec3f(paper);
  if (uv.x >= 0 && uv.y >= 0 && uv.x <= 1 && uv.y <= 1) {
    shown = std.add(color.rgb, std.mul(paper, 1 - color.a));
  }

  return d.vec4f(std.mix(shown, paper, view.shade), 1);
});

function makeImage(root: TgpuRoot, width: number, height: number) {
  return root
    .createTexture({ size: [width, height], format: 'rgba8unorm', mipLevelCount: Math.floor(Math.log2(Math.max(width, height))) + 1 })
    .$usage('sampled', 'render');
}
