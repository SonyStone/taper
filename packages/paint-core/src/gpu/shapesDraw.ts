import { d, std, tgpu, type TgpuRoot } from 'typegpu';
import { worldToScreen, type Camera, type ViewSize } from '../camera';
import type { VectorShape } from '../vectorShapes';
import type { DirtyRegion as Region } from './dirtyRegion';
import { layerSides, sideFloats, type LayerSides, type ShapeItem } from './shapeSides';

/**
 * Draws the shapes of vector layers for the view that shows them, from their curves and as sharp as its pixels are, in
 * place of the pixels a layer has of them.
 *
 * How much of each pixel a shape covers is added up from its sides: a side adds what lies to its right within its
 * height, up or down as it goes, so that inside of the shape they come to one and outside to nothing. One pass does it for
 * as many shapes as find room in a texture as large as the view; another one paints them.
 *
 * Every height is a multiple of {@link grain}, of which the half floats of that texture hold sums without rounding.
 * Otherwise what is left over of many sides would show as streaks beside them.
 */
export function createShapesDraw(root: TgpuRoot) {
  let pipelines: ReturnType<typeof createPipelines> | undefined;

  return {
    /**
     * Draws `shapes`, bottom to top and premultiplied, into `target` where the view shows them in `region`, clearing it.
     * `hard` leaves out the shades along their edges. Returns false, drawing nothing, where none of them is.
     */
    draw(
      encoder: GPUCommandEncoder, target: GPUTextureView, kept: ShapesTarget, layerId: string, shapes: readonly VectorShape[],
      hard: boolean, camera: Camera, size: ViewSize, region: Region
    ): boolean {
      const { width, height } = kept;
      const density = width / size.width;
      const layer = kept.layer(layerId, shapes, levelOf(camera.zoom * density));
      const rounds = placeItems(layer, camera, size, width, height, region, hard);
      if (!rounds.length) {
        return false;
      }

      layer.upload();
      pipelines ??= createPipelines(root);
      const { cover, paint } = pipelines;
      rounds.forEach(({ from, to, runs }, index) => {
        const pass = encoder.beginRenderPass({ colorAttachments: [{ view: kept.coverage(), loadOp: 'clear', storeOp: 'store' }] });
        for (const { first, count } of runs) {
          cover.with(pass).with(layer.group()).with(sideLayout, layer.sides()).draw(4, count, 0, first);
        }

        pass.end();
        const over = encoder.beginRenderPass({ colorAttachments: [{ view: target, loadOp: index ? 'load' : 'clear', storeOp: 'store' }] });
        paint.with(over).with(layer.group()).with(kept.group()).draw(4, to - from, 0, from);
        over.end();
      });
      return true;
    }
  };
}

export type ShapesDraw = ReturnType<typeof createShapesDraw>;

/** What drawing shapes keeps for one view: how much of its pixels they cover, and the sides of each layer. */
export function createShapesTarget(root: TgpuRoot, width: number, height: number) {
  const { device } = root;
  let covered: ReturnType<typeof createCovered> | undefined;
  const layers = new Map<string, ReturnType<typeof createLayer>>();
  const place = root.createBuffer(d.vec2f, d.vec2f(width, height)).$usage('uniform');

  return {
    width,
    height,
    coverage: () => (covered ??= createCovered()).view,
    group: () => (covered ??= createCovered()).group,

    /** The sides of a layer for views of `level`, made anew when that or its shapes changed. */
    layer(id: string, shapes: readonly VectorShape[], level: number) {
      let own = layers.get(id);
      if (!own) {
        own = createLayer();
        layers.set(id, own);
      }

      own.update(shapes, level);
      return own;
    },

    /** Forgets the layers that are not among `ids`. Commands that read them must be submitted. */
    keep(ids: ReadonlySet<string>) {
      for (const [id, layer] of layers) {
        if (!ids.has(id)) {
          layer.destroy();
          layers.delete(id);
        }
      }
    },

    bytes: () => (covered ? width * height * 4 : 0) + [...layers.values()].reduce((sum, layer) => sum + layer.bytes(), 0),

    destroy() {
      layers.forEach((layer) => layer.destroy());
      layers.clear();
      covered?.texture.destroy();
      covered = undefined;
      place.destroy();
    }
  };

  function createCovered() {
    const texture = root.createTexture({ size: [width, height], format: 'rg16float' }).$usage('sampled', 'render');
    return { texture, view: root.unwrap(texture).createView(), group: root.createBindGroup(coverageLayout, { coverage: texture }) };
  }

  function createLayer() {
    let shown: { shapes: readonly VectorShape[]; level: number } | undefined;
    let made: LayerSides = { data: new Float32Array(), items: [] };
    let sides: ReturnType<typeof createSides> | undefined;
    let table: ReturnType<typeof createTable> | undefined;
    /** The items as the shader reads them, those out of view without a size. */
    let items = new Float32Array();

    return {
      items: () => made.items,
      /** Where the place, the size and the paint of each item go before {@link upload}. */
      table: () => items,
      sides: () => sides!,
      group: () => table!.group,

      update(shapes: readonly VectorShape[], level: number) {
        if (shown?.shapes === shapes && shown.level === level) {
          return;
        }

        shown = { shapes, level };
        made = layerSides(shapes, level);
        items = new Float32Array(made.items.length * itemFloats);
        if (!made.data.length) {
          return;
        }

        // Whatever read the buffers is submitted: a view draws a layer once a frame.
        if (!sides || sides.dataType.elementCount * sideFloats < made.data.length) {
          sides?.destroy();
          sides = createSides(Math.ceil((made.data.length / sideFloats) * 1.5));
        }

        device.queue.writeBuffer(root.unwrap(sides), 0, made.data as Float32Array<ArrayBuffer>);
      },

      upload() {
        if (!table || table.capacity < made.items.length) {
          table?.buffer.destroy();
          table = createTable(Math.ceil(made.items.length * 1.5));
        }

        device.queue.writeBuffer(root.unwrap(table.buffer), 0, items as Float32Array<ArrayBuffer>);
      },

      bytes: () => (sides ? sides.dataType.elementCount * sideFloats * 4 : 0) + (table ? table.capacity * itemFloats * 4 : 0),

      destroy() {
        sides?.destroy();
        table?.buffer.destroy();
        sides = undefined;
        table = undefined;
      }
    };
  }

  function createSides(count: number) {
    return root.createBuffer(sideLayout.schemaForCount(count)).$usage('vertex');
  }

  function createTable(capacity: number) {
    const buffer = root.createBuffer(d.arrayOf(ItemData, capacity)).$usage('storage');
    return { capacity, buffer, group: root.createBindGroup(itemsLayout, { items: buffer, size: place }) };
  }
}

export type ShapesTarget = ReturnType<typeof createShapesTarget>;

/** Items painted together, `from` up to `to`, and the sides of those that are in view, which follow each other in `runs`. */
type Round = { from: number; to: number; runs: { first: number; count: number }[] };

/** Finds room for every item in view, in as many rounds as that takes, and writes down where it is and what it looks like. */
function placeItems(
  layer: { items: () => readonly ShapeItem[]; table: () => Float32Array }, camera: Camera, size: ViewSize, width: number, height: number, region: Region, hard: boolean
): Round[] {
  const [scaleX, scaleY] = [width / size.width, height / size.height];
  const mirror = camera.mirrored ? -1 : 1;
  const [cos, sin] = [Math.cos(camera.angle) * camera.zoom, Math.sin(camera.angle) * camera.zoom];
  const axes = [mirror * cos * scaleX, mirror * sin * scaleY, -sin * scaleX, cos * scaleY] as const;
  const table = layer.table();
  const rounds: Round[] = [];
  let round: Round | undefined;
  let shelf = { x: 0, y: 0, height: 0 };
  layer.items().forEach((item, index) => {
    const at = index * itemFloats;
    const { left, top, right, bottom } = item.bounds;
    const corners = [[left, top], [right, top], [left, bottom], [right, bottom]].map(([x, y]) => worldToScreen({ x: x!, y: y! }, camera, size));
    // A pixel around it, since its bounds are rounded.
    const x = Math.max(region.x, Math.floor(Math.min(...corners.map(({ x }) => x)) * scaleX) - 1);
    const y = Math.max(region.y, Math.floor(Math.min(...corners.map(({ y }) => y)) * scaleY) - 1);
    const wide = Math.min(region.x + region.width, Math.ceil(Math.max(...corners.map(({ x }) => x)) * scaleX) + 1) - x;
    const high = Math.min(region.y + region.height, Math.ceil(Math.max(...corners.map(({ y }) => y)) * scaleY) + 1) - y;
    if (!(wide > 0) || !(high > 0)) {
      table.fill(0, at, at + itemFloats);
      return;
    }

    if (shelf.x + wide > width) {
      shelf = { x: 0, y: shelf.y + shelf.height, height: 0 };
    }

    if (!round || shelf.y + high > height) {
      shelf = { x: 0, y: 0, height: 0 };
      round = { from: index, to: index, runs: [] };
      rounds.push(round);
    }

    round.to = index + 1;
    const last = round.runs.at(-1);
    if (last && last.first + last.count === item.first) {
      last.count += item.count;
    } else {
      round.runs.push({ first: item.first, count: item.count });
    }

    const origin = corners[0]!;
    table.set([
      ...axes, origin.x * scaleX, origin.y * scaleY, shelf.x, shelf.y, x, y, wide, high, ...item.fill, ...item.line, item.opacity, hard ? 1 : 0, 0, 0
    ], at);
    shelf = { ...shelf, x: shelf.x + wide, height: Math.max(shelf.height, high) };
  });
  return rounds;
}

/** The level of sides for a view that shows a document pixel with `pixels` of its own. */
function levelOf(pixels: number) {
  return Math.max(-8, Math.min(12, Math.ceil(Math.log2(pixels))));
}

function createPipelines(root: TgpuRoot) {
  const add = { srcFactor: 'one', dstFactor: 'one' } as const;
  const over = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } as const;
  return {
    cover: root.createRenderPipeline({
      attribs: sideLayout.attrib, vertex: sideVertex, fragment: sideFragment, primitive: { topology: 'triangle-strip' },
      targets: { format: 'rg16float', blend: { color: add, alpha: add } }
    }),
    paint: root.createRenderPipeline({
      vertex: itemVertex, fragment: itemFragment, primitive: { topology: 'triangle-strip' },
      targets: { format: 'rgba8unorm', blend: { color: over, alpha: over } }
    })
  };
}

const ItemData = d.struct({
  /** Where a step to the right and one down on the drawing go in the view, in its pixels. */
  axes: d.vec4f,
  /** Where the origin of its sides is in the view, and where its corner is in the coverage. */
  place: d.vec4f,
  /** The corner and the size of what of it is in view, in pixels of the view. */
  rect: d.vec4f,
  fill: d.vec4f,
  line: d.vec4f,
  /** Its opacity, and whether its edges have no shades. */
  look: d.vec4f
});
const itemFloats = 24;
const itemsLayout = tgpu.bindGroupLayout({ items: { storage: d.arrayOf(ItemData), access: 'readonly' }, size: { uniform: d.vec2f } });
const coverageLayout = tgpu.bindGroupLayout({ coverage: { texture: d.texture2d(d.f32) } });

const SideData = d.unstruct({ ends: d.float32x4, item: d.float32 });
const sideLayout = tgpu.vertexLayout(d.disarrayOf(SideData), 'instance');

/** The step of what sides add: a half float holds every multiple of it up to eight times all of a pixel. */
const grain = 1 / 256;

/** The rectangle a side adds to: all to the right of it, within its height. */
export const sideVertex = tgpu.vertexFn({
  in: { index: d.builtin.vertexIndex, ends: d.vec4f, item: d.f32 },
  out: {
    position: d.builtin.position,
    /** The ends of the side in the coverage texture. */
    ends: d.interpolate('flat', d.vec4f),
    isLine: d.interpolate('flat', d.f32)
  }
})((input) => {
  'use gpu';
  const owner = d.u32(input.item);
  const item = itemsLayout.$.items[owner >> 1]!;
  const shift = std.sub(item.place.zw, item.rect.xy);
  const from = std.add(std.add(std.mul(item.axes.xy, input.ends.x), std.mul(item.axes.zw, input.ends.y)), std.add(item.place.xy, shift));
  const to = std.add(std.add(std.mul(item.axes.xy, input.ends.z), std.mul(item.axes.zw, input.ends.w)), std.add(item.place.xy, shift));
  const least = item.place.zw;
  const most = std.add(least, item.rect.zw);
  const left = std.clamp(std.floor(std.min(from.x, to.x)), least.x, most.x);
  // Sides that meet do so at the same height of the grid.
  const y0 = std.floor(from.y / grain + 0.5) * grain;
  const y1 = std.floor(to.y / grain + 0.5) * grain;
  const top = std.clamp(std.floor(std.min(y0, y1)), least.y, most.y);
  const bottom = std.clamp(std.ceil(std.max(y0, y1)), least.y, most.y);
  const x = std.select(left, most.x, (input.index & 1) === 1);
  const y = std.select(top, bottom, (input.index >> 1) === 1);
  const size = itemsLayout.$.size;
  return {
    position: d.vec4f((x / size.x) * 2 - 1, 1 - (y / size.y) * 2, 0, 1),
    ends: d.vec4f(from.x, y0, to.x, y1),
    isLine: d.f32(owner & 1)
  };
});

/** What a value that runs evenly from less than nothing over one adds up to when it is kept between the two. */
const kept = tgpu.fn([d.f32], d.f32)((value) => {
  'use gpu';
  const within = std.clamp(value, 0, 1);
  return within * within * 0.5 + std.max(value - 1, 0);
});

/** The part of a pixel to the right of a side, within its height; less than nothing for a side that goes up. */
export const sideFragment = tgpu.fragmentFn({
  in: { position: d.builtin.position, ends: d.interpolate('flat', d.vec4f), isLine: d.interpolate('flat', d.f32) },
  out: d.vec4f
})((input) => {
  'use gpu';
  const pixel = std.floor(input.position.xy);
  const y0 = std.clamp(input.ends.y, pixel.y, pixel.y + 1);
  const y1 = std.clamp(input.ends.w, pixel.y, pixel.y + 1);
  const high = input.ends.w - input.ends.y;
  const slope = (input.ends.z - input.ends.x) / std.select(high, d.f32(1), high === 0);
  // How far the side is from the right edge of the pixel where it enters and leaves its row.
  const a = pixel.x + 1 - (input.ends.x + (y0 - input.ends.y) * slope);
  const b = pixel.x + 1 - (input.ends.x + (y1 - input.ends.y) * slope);
  const run = b - a;
  const level = std.abs(run) < 0.001;
  const crossed = std.select((kept(b) - kept(a)) / std.select(run, d.f32(1), level), std.clamp((a + b) * 0.5, 0, 1), level);
  // A side that is all to the left leaves nothing out. Far from it the difference above is lost to rounding.
  const mean = std.select(std.clamp(crossed, 0, 1), d.f32(1), std.min(a, b) >= 1);
  const area = std.floor(((y1 - y0) * mean) / grain + 0.5) * grain;
  return d.vec4f(area * (1 - input.isLine), area * input.isLine, 0, 0);
});

export const itemVertex = tgpu.vertexFn({
  in: { index: d.builtin.vertexIndex, instance: d.builtin.instanceIndex },
  out: { position: d.builtin.position, item: d.interpolate('flat', d.u32) }
})((input) => {
  'use gpu';
  const rect = itemsLayout.$.items[input.instance]!.rect;
  const x = rect.x + rect.z * d.f32(input.index & 1);
  const y = rect.y + rect.w * d.f32(input.index >> 1);
  const size = itemsLayout.$.size;
  return { position: d.vec4f((x / size.x) * 2 - 1, 1 - (y / size.y) * 2, 0, 1), item: input.instance };
});

/** The fill of an item under its line, each as far as it covers the pixel. */
export const itemFragment = tgpu.fragmentFn({
  in: { position: d.builtin.position, item: d.interpolate('flat', d.u32) }, out: d.vec4f
})((input) => {
  'use gpu';
  const item = itemsLayout.$.items[input.item]!;
  const at = std.add(std.sub(std.floor(input.position.xy), item.rect.xy), item.place.zw);
  const summed = std.textureLoad(coverageLayout.$.coverage, d.vec2i(at), 0);
  // Sides that go around twice cover no more than once.
  const soft = std.min(std.abs(summed.xy), d.vec2f(1));
  const covered = std.select(soft, std.step(d.vec2f(0.5), soft), item.look.y > 0.5);
  const line = std.mul(item.line, covered.y);
  const fill = std.mul(item.fill, covered.x * (1 - line.w));
  return std.mul(std.add(line, fill), item.look.x);
});
