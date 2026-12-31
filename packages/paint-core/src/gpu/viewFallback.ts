import { d, std, tgpu, type TgpuRoot } from 'typegpu';
import { screenToWorld, worldToScreen, type Camera, type ViewSize } from '../camera';
import type { DirtyRegion, DrawingArea } from './dirtyRegion';
import { fullscreenVertex } from './shaders';
import type { ViewTextures } from './targetView';
import { coversView } from './viewShift';

/** Reprojects the last complete viewport during cold page loading, without reading pixels back.
 * Capture only when a transition needs it; normal navigation does not copy or mipmap the viewport.
 */
export function createViewFallback(root: TgpuRoot) {
  const settings = root.createBuffer(layout.entries.transform.uniform).$usage('uniform');
  const sampler = root.createSampler({ minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear' });
  const pipeline = root.createRenderPipeline({
    vertex: fullscreenVertex,
    fragment: fallbackFragment,
    targets: { format: 'rgba8unorm' }
  });
  const targets = new WeakMap<GPUTexture, GPUTextureView>();
  let saved: (Picture & { image: ReturnType<typeof makeImage> }) | undefined;
  let below: Picture | undefined;
  const clear = () => {
    saved?.image.destroy();
    saved = undefined;
  };
  return {
    /** Whether `draw` would put an earlier view over the target. */
    active: () => !!saved,
    /** Whether `draw` puts it over all that a view shows of a part of the drawing, so that nothing drawn there shows. */
    hides: ({ minX, minY, maxX, maxY }: DrawingArea, camera: Camera, size: ViewSize) => !!saved && (
      coversView(saved.camera, saved.size, camera, size) ||
      [[minX, minY], [maxX, minY], [minX, maxY], [maxX, maxY]].every(([x, y]) => {
        const at = worldToScreen({ x: x!, y: y! }, saved!.camera, saved!.size);
        return at.x >= 0 && at.y >= 0 && at.x <= saved!.size.width && at.y <= saved!.size.height;
      })
    ),
    /** The source must contain a complete, current document view, never a previous reprojection. */
    capture(source: GPUTexture, camera: Camera, size: ViewSize) {
      clear();
      const image = makeImage(root, source.width, source.height);
      const encoder = root.device.createCommandEncoder();
      encoder.copyTextureToTexture({ texture: source }, { texture: root.unwrap(image) }, [source.width, source.height]);
      root.device.queue.submit([encoder.finish()]);
      image.generateMipmaps();
      saved = {
        image,
        group: groupOf(image),
        camera: { ...camera },
        size: { ...size }
      };
    },
    /** Replaces pixels within the saved viewport, preserving newly visible pixels outside it. */
    draw(target: GPUTexture, camera: Camera, size: ViewSize) {
      if (saved) {
        put(saved, target, camera, size);
      }
    },
    /** Does the same with `image`, which shows a view of `shown` at `from`, in `region` or everywhere, and does not keep it. */
    drawImage(image: Image, from: Camera, shown: ViewSize, target: GPUTexture, camera: Camera, size: ViewSize, region?: DirtyRegion) {
      below = { image, group: below?.image === image ? below.group : groupOf(image), camera: from, size: shown };
      put(below, target, camera, size, region);
    },
    clear,
    bytes: () => (saved ? (saved.image.props.size[0] * saved.image.props.size[1] * 4 * 4) / 3 : 0),
    destroy() {
      clear();
      settings.destroy();
    }
  };

  function groupOf(image: Image) {
    return root.createBindGroup(layout, { image, sampler, transform: settings });
  }

  /** Submits a pass of its own. */
  function put(picture: Picture, target: GPUTexture, camera: Camera, size: ViewSize, region?: DirtyRegion) {
    const project = (x: number, y: number) => {
      const point = worldToScreen(screenToWorld({ x, y }, camera, size), picture.camera, picture.size);
      return d.vec2f(point.x / picture.size.width, point.y / picture.size.height);
    };
    const origin = project(0, 0);
    const right = project(size.width, 0);
    const bottom = project(0, size.height);
    const texels = root.unwrap(picture.image).width / picture.size.width;
    settings.write({
      origin,
      axisX: d.vec2f(right.x - origin.x, right.y - origin.y),
      axisY: d.vec2f(bottom.x - origin.x, bottom.y - origin.y),
      targetSize: d.vec2f(target.width, target.height),
      lod: Math.max(0, Math.log2(((picture.camera.zoom / camera.zoom) * texels) / (target.width / size.width))),
      padding: 0
    });
    let view = targets.get(target);
    if (!view) {
      view = target.createView();
      targets.set(target, view);
    }
    const encoder = root.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }] });
    if (region) {
      pass.setScissorRect(region.x, region.y, region.width, region.height);
    }

    pipeline.with(pass).with(picture.group).draw(3);
    pass.end();
    root.device.queue.submit([encoder.finish()]);
  }

  type Picture = { image: Image; group: ReturnType<typeof groupOf>; camera: Camera; size: ViewSize };
}

/** A picture of a view, with smaller copies of itself or without. */
type Image = ReturnType<typeof makeImage> | ViewTextures['composed'];

const layout = tgpu.bindGroupLayout({
  image: { texture: d.texture2d() },
  sampler: { sampler: 'filtering' },
  transform: {
    uniform: d.struct({
      origin: d.vec2f,
      axisX: d.vec2f,
      axisY: d.vec2f,
      targetSize: d.vec2f,
      lod: d.f32,
      padding: d.f32
    })
  }
});
/** Samples the saved image only inside its original bounds; premultiplied alpha is overwritten, not blended. */
export const fallbackFragment = tgpu.fragmentFn({ in: { position: d.builtin.position }, out: d.vec4f })((input) => {
  'use gpu';
  const p = std.div(input.position.xy, layout.$.transform.targetSize);
  const uv = std.add(
    layout.$.transform.origin,
    std.add(std.mul(layout.$.transform.axisX, p.x), std.mul(layout.$.transform.axisY, p.y))
  );
  if (uv.x < 0 || uv.y < 0 || uv.x > 1 || uv.y > 1) std.discard();
  return std.textureSampleLevel(layout.$.image, layout.$.sampler, uv, layout.$.transform.lod);
});
function makeImage(root: TgpuRoot, width: number, height: number) {
  return root
    .createTexture({
      size: [width, height],
      format: 'rgba8unorm',
      mipLevelCount: Math.floor(Math.log2(Math.max(width, height))) + 1
    })
    .$usage('sampled', 'render');
}
