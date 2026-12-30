import { d, std, tgpu, type TgpuRoot } from 'typegpu';
import { worldToScreen, type Camera, type ViewSize } from '../camera';
import { channels, type Gradient } from '../vectorPaint';
import { invertMatrix, multiplyMatrix, shapeBounds, type VectorShape } from '../vectorShapes';
import { blockSide, cellSamples } from '../vectorSoft';
import type { DirtyRegion as Region } from './dirtyRegion';
import { cellInts, keptCells, shapeCells, type ItemPaint, type ShapeItem } from './shapeCells';

/**
 * Draws the shapes of vector layers for the view that shows them, from their curves and as sharp as its pixels are, in
 * place of the pixels a layer has of them.
 *
 * One pass paints all shapes of a layer one over another, as the cells of `shapeCells`. The inside of a shape is plain
 * paint. A pixel near an edge adds up what the few sides of its cell cover of it: each covers what lies to its right
 * within its height, up or down as it goes, so that this comes to one inside of the shape and to nothing outside.
 *
 * A shape with soft edges has the blurred picture of what it covers in place of sides, as samples between which each
 * pixel finds its own; see `softParts`.
 *
 * In a turned view the edges of cells lie between pixels, and the GPU would leave out some or paint them twice where a
 * long run of cells meets several short ones. There runs reach out by a pixel, and each pixel finds its own cell.
 *
 * A see-through shape of several paints that lie over each other is put together on a texture of its own first, and laid
 * down as one.
 *
 * The cells of a shape stand still on the drawing. They serve every view of about their zoom, so that moving the camera
 * only draws them again. For another one they are made anew, a few shapes a frame, while the old ones show.
 */
export function createShapesDraw(root: TgpuRoot) {
  let pipeline: ReturnType<typeof createPipeline> | undefined;
  /** The same for what adds up, as the parts of a shape with soft edges do. */
  let adding: ReturnType<typeof createPipeline> | undefined;
  let laying: ReturnType<typeof createLaying> | undefined;

  return {
    /**
     * Draws `shapes`, bottom to top and premultiplied, into `target` where the view shows them in `region`, clearing it
     * there, or with `over` on top of what it holds. `hard` leaves out the shades along their edges. Returns false,
     * drawing nothing, where none of them is.
     */
    draw(
      encoder: GPUCommandEncoder, target: GPUTextureView, kept: ShapesTarget, layerId: string, shapes: readonly VectorShape[],
      hard: boolean, camera: Camera, size: ViewSize, region: Region, over = false
    ): boolean {
      const { width, height } = kept;
      const view = viewOf(camera, size, width, height, region);
      const layer = kept.layer(layerId, shapes, levelOf((camera.zoom * width) / size.width), (shape) => {
        const { left, top, right, bottom } = shapeBounds(shape);
        return view.shows(left, top, right - left, bottom - top);
      });
      const runs = placeItems(layer, view, hard);
      if (!runs.length) {
        return false;
      }

      layer.upload();
      const cells = (pipeline ??= createPipeline(root)).with(layer.group()).with(cellLayout, layer.cells());
      const added = runs.some(({ together }) => together?.adds) && (adding ??= createPipeline(root, true)).with(layer.group()).with(cellLayout, layer.cells());
      const paint = (onto: GPUTextureView, clears: boolean, box: Region, draw: (pass: GPURenderPassEncoder) => void) => {
        const pass = encoder.beginRenderPass({ colorAttachments: [{ view: onto, loadOp: clears ? 'clear' : 'load', storeOp: 'store' }] });
        pass.setScissorRect(box.x, box.y, box.width, box.height);
        draw(pass);
        pass.end();
      };
      for (let [from, clears] = [0, !over]; from < runs.length; clears = false) {
        const { together } = runs[from]!;
        const end = runs.findIndex((run, index) => index > from && run.together !== together);
        const own = runs.slice(from, end < 0 ? undefined : end);
        from += own.length;
        const draw = (pass: GPURenderPassEncoder) => own.forEach(({ first, count }) => (together?.adds && added ? added : cells).with(pass).draw(4, count, 0, first));
        if (!together) {
          paint(target, clears, region, draw);
          continue;
        }

        const box = within(region, own.map((run) => run.box));
        const { texture, view: whole } = kept.whole();
        paint(whole, true, box, draw);
        paint(target, clears, region, (pass) => (laying ??= createLaying(root)).lay(pass, texture, box, together.opacity));
      }

      return true;
    }
  };
}

/** The part of `region` that holds all of `boxes`; a pixel of it where they are outside. */
function within({ x, y, width, height }: Region, boxes: readonly Box[]): Region {
  const [left, top] = [Math.min(...boxes.map((box) => box.left)), Math.min(...boxes.map((box) => box.top))].map(Math.floor) as [number, number];
  const [right, bottom] = [Math.max(...boxes.map((box) => box.right)), Math.max(...boxes.map((box) => box.bottom))].map(Math.ceil) as [number, number];
  const [x0, y0] = [Math.min(x + width - 1, Math.max(x, left)), Math.min(y + height - 1, Math.max(y, top))];
  return { x: x0, y: y0, width: Math.max(1, Math.min(x + width, right) - x0), height: Math.max(1, Math.min(y + height, bottom) - y0) };
}

/** Lays what a texture holds over what is there, as see-through as it is told. */
function createLaying(root: TgpuRoot) {
  const over = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } as const;
  const pipeline = root.createRenderPipeline({
    vertex: wholeVertex, fragment: wholeFragment, targets: { format: 'rgba8unorm', blend: { color: over, alpha: over } }
  });
  return {
    lay(pass: GPURenderPassEncoder, texture: WholeTexture, box: Region, opacity: number) {
      pass.setScissorRect(box.x, box.y, box.width, box.height);
      // The number of the instance says how much lets through, so that nothing has to be written between two of them.
      pipeline.with(pass).with(root.createBindGroup(wholeLayout, { whole: texture })).draw(3, 1, 0, Math.round(opacity * opacitySteps));
    }
  };
}

export type ShapesDraw = ReturnType<typeof createShapesDraw>;

/**
 * What drawing shapes keeps for one view: the cells of each layer. `budget` is how many milliseconds of a frame go to
 * making those for another zoom.
 */
export function createShapesTarget(root: TgpuRoot, width: number, height: number, budget = Infinity) {
  const { device } = root;
  const layers = new Map<string, ReturnType<typeof createLayer>>();
  let whole: { texture: WholeTexture; view: GPUTextureView } | undefined;

  return {
    width,
    height,

    /** Where a shape is put together that lets through as one. */
    whole() {
      if (!whole) {
        const texture = wholeTexture(root, width, height);
        whole = { texture, view: root.unwrap(texture).createView() };
      }

      return whole;
    },

    /** The cells of the shapes of a layer that are `visible`, for views of `level`. */
    layer(id: string, shapes: readonly VectorShape[], level: number, visible: (shape: VectorShape) => boolean) {
      let own = layers.get(id);
      if (!own) {
        own = createLayer();
        layers.set(id, own);
      }

      own.update(shapes, level, visible);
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

    /** Whether some shapes are still drawn as made for another zoom, which the next frames change. */
    unfinished: () => [...layers.values()].some((layer) => layer.unfinished()),

    bytes: () => [...layers.values()].reduce((sum, layer) => sum + layer.bytes(), whole ? width * height * 4 : 0),

    destroy() {
      layers.forEach((layer) => layer.destroy());
      layers.clear();
      whole?.texture.destroy();
      whole = undefined;
    }
  };

  function createLayer() {
    let items: PlacedItem[] = [];
    let complete = true;
    /** Where the buffers have the items they were given since they were last filled anew, and how far those go. */
    let places = new Map<ShapeItem, PlacedItem>();
    let used: Room = { cells: 0, sides: 0, shades: 0 };
    /** The items as the shader reads them, and the same numbers as whole ones. */
    let table = new Float32Array();
    let counts = new Uint32Array();
    let buffers: { cells: ReturnType<typeof createCells>; sides: ReturnType<typeof createSides>; shades: ReturnType<typeof createShades>; table: ReturnType<typeof createTable> } | undefined;
    let group: ReturnType<typeof createGroup> | undefined;

    return {
      items: () => items,
      /** Where the place, the size and the paint of each item go before {@link upload}. */
      table: () => ({ table, counts }),
      cells: () => buffers!.cells,
      group: () => (group ??= createGroup()),
      unfinished: () => !complete,

      update(shapes: readonly VectorShape[], level: number, visible: (shape: VectorShape) => boolean) {
        let until: number | undefined;
        complete = true;
        const next = shapes.filter(visible).flatMap((shape) => {
          const own = keptCells(shape, level);
          // The time runs from the first shape on, so that every frame makes the cells of one at least.
          if (own && own.level !== level && until !== undefined && performance.now() > until) {
            complete = false;
            return own.items;
          }

          if (own?.level !== level) {
            until ??= performance.now() + budget;
          }

          return shapeCells(shape, level);
        });
        put(next);
      },

      upload() {
        device.queue.writeBuffer(root.unwrap(buffers!.table), 0, table as Float32Array<ArrayBuffer>);
      },

      bytes: () => (buffers ? Object.values(buffers).reduce((sum, buffer) => sum + root.unwrap(buffer).size, 0) : 0),
      destroy: release
    };

    /**
     * Makes `next` the items to draw. Those the buffers lack go after the ones they have, and once there is no room the
     * buffers are filled anew. Whatever read them is submitted: a view draws a layer once a frame.
     */
    function put(next: readonly ShapeItem[]) {
      const added = next.filter((item) => !places.has(item));
      const room = needed(added);
      if (
        !buffers || places.size + added.length > buffers.table.dataType.elementCount ||
        used.cells + room.cells > buffers.cells.dataType.elementCount || used.sides + room.sides > buffers.sides.dataType.elementCount ||
        used.shades + room.shades > buffers.shades.dataType.elementCount
      ) {
        release();
        const all = needed(next);
        if (!all.cells) {
          items = [];
          return;
        }

        const more = (count: number) => Math.ceil(count * 1.5) + 64;
        buffers = { cells: createCells(more(all.cells)), sides: createSides(more(all.sides)), shades: createShades(more(all.shades)), table: createTable(more(next.length)) };
        table = new Float32Array(more(next.length) * itemFloats);
        counts = new Uint32Array(table.buffer);
        write(next, all);
      } else if (added.length) {
        write(added, room);
      }

      items = next.map((item) => places.get(item)!);
    }

    function needed(items: readonly ShapeItem[]) {
      return {
        cells: items.reduce((sum, { cells }) => sum + cells.length / cellInts, 0), sides: items.reduce((sum, { sides }) => sum + sides.length / 2, 0),
        shades: items.reduce((sum, { fill, line }) => sum + shadesOf(fill) + shadesOf(line), 0)
      };
    }

    /** Writes `added`, which have `room` cells, sides and shades, behind the items the buffers have. */
    function write(added: readonly ShapeItem[], room: Room) {
      const [cells, sides] = [new Uint32Array(room.cells * cellInts), new Uint32Array(room.sides * 2)];
      const shades: number[] = [];
      let [cell, side] = [0, 0];
      for (const item of added) {
        const count = item.cells.length / cellInts;
        cells.set(item.cells, cell * cellInts);
        sides.set(item.sides, side * 2);
        for (let at = cell; at < cell + count; at++) {
          cells[at * cellInts + 2] = places.size;
        }

        const [fillShade, lineShade] = [item.fill, item.line].map((paint) => {
          if (!('stops' in paint)) {
            return 0;
          }

          const first = used.shades + shades.length / 4;
          shades.push(...shadeNumbers(paint, item));
          return first + 1;
        }) as [number, number];
        places.set(item, { item, index: places.size, first: used.cells + cell, count, firstSide: used.sides + side, fillShade, lineShade });
        cell += count;
        side += item.sides.length / 2;
      }

      device.queue.writeBuffer(root.unwrap(buffers!.cells), used.cells * cellInts * 4, cells);
      device.queue.writeBuffer(root.unwrap(buffers!.sides), used.sides * 8, sides);
      device.queue.writeBuffer(root.unwrap(buffers!.shades), used.shades * 16, new Float32Array(shades));
      used = { cells: used.cells + room.cells, sides: used.sides + room.sides, shades: used.shades + room.shades };
    }

    function release() {
      if (buffers) {
        Object.values(buffers).forEach((buffer) => buffer.destroy());
      }

      [buffers, group] = [undefined, undefined];
      places = new Map();
      used = { cells: 0, sides: 0, shades: 0 };
    }

    function createGroup() {
      return root.createBindGroup(itemsLayout, { items: buffers!.table, sides: buffers!.sides, shades: buffers!.shades });
    }
  }

  function createCells(count: number) {
    return root.createBuffer(cellLayout.schemaForCount(count)).$usage('vertex');
  }

  function createSides(count: number) {
    return root.createBuffer(d.arrayOf(d.vec2u, count)).$usage('storage');
  }

  function createShades(count: number) {
    return root.createBuffer(d.arrayOf(d.vec4f, count)).$usage('storage');
  }

  function createTable(count: number) {
    return root.createBuffer(d.arrayOf(ItemData, count)).$usage('storage');
  }
}

export type ShapesTarget = ReturnType<typeof createShapesTarget>;

/** How many cells, sides and quadruples of numbers of gradients the buffers of a layer have. */
type Room = { cells: number; sides: number; shades: number };

/**
 * Where the buffers of a layer have an item: its place in the table, its cells and its sides, and one more than where
 * the gradients of its fill and its line begin, or 0 for a color.
 */
type PlacedItem = { item: ShapeItem; index: number; first: number; count: number; firstSide: number; fillShade: number; lineShade: number };

/** How many quadruples {@link shadeNumbers} makes of `paint`. */
function shadesOf(paint: ItemPaint) {
  return 'stops' in paint ? 3 + 2 * paint.stops.length : 0;
}

/** A gradient on the grid of an item as `shadeAt` reads it: where it lies, its shape, and its stops. */
function shadeNumbers({ kind, stops, matrix, focus = { x: 0, y: 0 } }: Gradient, { left, top, cell }: ShapeItem): number[] {
  const back = invertMatrix(matrix);
  // One without length has only its end.
  const [a, b, c, e, x, y] = back ? multiplyMatrix(back, [cell, 0, 0, cell, left, top]) : [0, 0, 0, 0, 1, 0];
  return [
    a, b, c, e, x, y, focus.x, focus.y, stops.length, kind === 'radial' ? 1 : 0, 0, 0,
    ...stops.flatMap(({ at, color, alpha = 1 }) => [...channels(color).map((channel) => channel / 255), alpha, at, 0, 0, 0])
  ];
}

/** What placing shapes needs to know of a view that draws `region` of its `width` x `height` pixels. */
function viewOf(camera: Camera, size: ViewSize, width: number, height: number, region: Region) {
  const [scaleX, scaleY] = [width / size.width, height / size.height];
  const mirror = camera.mirrored ? -1 : 1;
  const [cos, sin] = [Math.cos(camera.angle) * camera.zoom, Math.sin(camera.angle) * camera.zoom];
  /** Where a document pixel to the right and one down go. */
  const axes = [mirror * cos * scaleX, mirror * sin * scaleY, -sin * scaleX, cos * scaleY] as const;
  const place = (x: number, y: number) => {
    const at = worldToScreen({ x, y }, camera, size);
    return { x: at.x * scaleX, y: at.y * scaleY };
  };
  return {
    width,
    height,
    axes,
    place,
    /** How many of its pixels show a document pixel. */
    scale: camera.zoom * scaleX,
    /** Whether the sides of a pixel are not those of the drawing. */
    turned: Math.abs(cos * sin) > 1e-9 * camera.zoom ** 2,
    /** Whether any of a rectangle of the drawing, or half a pixel around it, is in the region. */
    shows(left: number, top: number, wide: number, high: number) {
      const { x, y } = place(left, top);
      const reach = (a: number, b: number) => [Math.min(0, a) + Math.min(0, b) - 1, Math.max(0, a) + Math.max(0, b) + 1] as const;
      const [[x0, x1], [y0, y1]] = [reach(axes[0] * wide, axes[2] * high), reach(axes[1] * wide, axes[3] * high)];
      return x + x1 > region.x && x + x0 < region.x + region.width && y + y1 > region.y && y + y0 < region.y + region.height;
    }
  };
}

/** The cells to draw, those that follow each other and are not put together apart as one run; writes down where each item is and what it looks like. */
function placeItems(
  layer: { items: () => readonly PlacedItem[]; table: () => { table: Float32Array; counts: Uint32Array } }, view: ReturnType<typeof viewOf>, hard: boolean
): Run[] {
  const { axes, scale } = view;
  const { table, counts } = layer.table();
  const runs: Run[] = [];
  for (const { item, index, first, count, firstSide, fillShade, lineShade } of layer.items()) {
    const { left, top, cell, margin, together } = item;
    const { x, y } = view.place(left, top);
    const last = runs.at(-1);
    if (last && last.first + last.count === first && last.together === together) {
      last.count += count;
      last.box = joined(last.box, boxAt(x, y, item, axes));
    } else if (count) {
      runs.push({ first, count, together, box: boxAt(x, y, item, axes) });
    }

    const [a, b, c, e] = axes;
    const area = (a * e - b * c) * cell;
    // Half a pixel in the squares that the ends of the sides are given in, never more than those reach beyond their cells.
    const square = cell + 2 * margin;
    const half = Math.min(margin, 0.5 / scale) / square;
    const at = index * itemFloats;
    table.set([
      ...axes.map((axis) => axis * cell), e / area, -b / area, -c / area, a / area, x, y, 2 / view.width, 2 / view.height,
      cell / square, margin / square, half, 0, ...colorOf(item.fill), ...colorOf(item.line), item.opacity, hard ? 1 : 0, view.turned ? 1 : 0, item.soft ? 1 : 0
    ], at);
    counts[at + 15] = firstSide;
    counts.set([fillShade, lineShade], at + 28);
  }

  return runs;
}

/** Cells to draw in one go, what they are put together for, and the box around them in the pixels of the view. */
type Run = { first: number; count: number; together: ShapeItem['together']; box: Box };
type Box = { left: number; top: number; right: number; bottom: number };

/** The box around the grid of `item`, which begins at (x, y), with a pixel around it. */
function boxAt(x: number, y: number, { width, height }: ShapeItem, [a, b, c, e]: readonly [number, number, number, number]): Box {
  const [xs, ys] = [[0, a * width, c * height, a * width + c * height], [0, b * width, e * height, b * width + e * height]];
  return { left: x + Math.min(...xs) - 1, top: y + Math.min(...ys) - 1, right: x + Math.max(...xs) + 1, bottom: y + Math.max(...ys) + 1 };
}

function joined(a: Box, b: Box): Box {
  return { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) };
}

/** What a gradient has in place of its color is not used. */
function colorOf(paint: ItemPaint) {
  return 'stops' in paint ? [0, 0, 0, 0] : paint;
}

/** The level of cells for a view that shows a document pixel with `pixels` of its own. */
function levelOf(pixels: number) {
  return Math.max(-8, Math.min(12, 2 * Math.ceil(Math.log2(pixels) / 2)));
}

function createPipeline(root: TgpuRoot, adds = false) {
  const over = { srcFactor: 'one', dstFactor: adds ? 'one' : 'one-minus-src-alpha' } as const;
  return root.createRenderPipeline({
    attribs: cellLayout.attrib, vertex: cellVertex, fragment: cellFragment, primitive: { topology: 'triangle-strip' },
    targets: { format: 'rgba8unorm', blend: { color: over, alpha: over } }
  });
}

function wholeTexture(root: TgpuRoot, width: number, height: number) {
  return root.createTexture({ size: [width, height], format: 'rgba8unorm' }).$usage('sampled', 'render');
}
type WholeTexture = ReturnType<typeof wholeTexture>;

const wholeLayout = tgpu.bindGroupLayout({ whole: { texture: d.texture2d() } });
/** How finely the number of an instance says an opacity. */
const opacitySteps = 65_535;
const wholeVertex = tgpu.vertexFn({
  in: { index: d.builtin.vertexIndex, instance: d.builtin.instanceIndex },
  out: { position: d.builtin.position, opacity: d.interpolate('flat', d.f32) }
})(({ index, instance }) => {
  'use gpu';
  return { position: d.vec4f(d.f32((index << 1) & 2) * 2 - 1, d.f32(index & 2) * 2 - 1, 0, 1), opacity: d.f32(instance) / opacitySteps };
});
const wholeFragment = tgpu.fragmentFn({ in: { position: d.builtin.position, opacity: d.interpolate('flat', d.f32) }, out: d.vec4f })(({ position, opacity }) => {
  'use gpu';
  return std.mul(std.textureLoad(wholeLayout.$.whole, d.vec2i(position.xy), 0), opacity);
});

const ItemData = d.struct({
  /** Where a cell to the right and one down go in the view, in its pixels. */
  axes: d.vec4f,
  /** Where a pixel to the right and one down go on the grid, in cells. */
  back: d.vec4f,
  /** Where the grid begins in the view, and what a pixel of that is of the target. */
  place: d.vec4f,
  /** The size of a cell, its margin and half a pixel, all in the squares that sides are given in. */
  square: d.vec3f,
  firstSide: d.u32,
  fill: d.vec4f,
  line: d.vec4f,
  /** Its opacity, whether its edges have no shades, whether the view is turned, and whether its edges are soft. */
  look: d.vec4f,
  /** One more than where the gradients of its fill and its line begin, or 0 for a color. */
  shades: d.vec2u
});
const itemFloats = 32;
const itemsLayout = tgpu.bindGroupLayout({
  items: { storage: d.arrayOf(ItemData), access: 'readonly' }, sides: { storage: d.arrayOf(d.vec2u), access: 'readonly' },
  shades: { storage: d.arrayOf(d.vec4f), access: 'readonly' }
});

/** A run of cells; the numbers `packed` of `shapeCells` writes. */
const CellData = d.unstruct({
  /** Its column and row, and how many cells it goes on. */
  place: d.uint16x2,
  length: d.uint32,
  item: d.uint32,
  /** The first side of its fill and how many there are, then the same of its line. */
  sides: d.uint32x4,
  /** How often the outlines of both go around the upper left corner of its margin. */
  turns: d.sint16x2
});
const cellLayout = tgpu.vertexLayout(d.disarrayOf(CellData), 'instance');

export const cellVertex = tgpu.vertexFn({
  in: { index: d.builtin.vertexIndex, place: d.vec2u, length: d.u32, item: d.u32, sides: d.vec4u, turns: d.vec2i },
  out: {
    position: d.builtin.position,
    /** Where the pixel is in the square of the cell, or in a run without sides of the first one. */
    at: d.vec2f,
    /** The column and row the run begins at, and how many cells it goes on, less than nothing in a turned view. */
    run: d.interpolate('flat', d.vec3f),
    item: d.interpolate('flat', d.u32),
    sides: d.interpolate('flat', d.vec4u),
    turns: d.interpolate('flat', d.vec2f),
    /** What a pixel gets that no side is near; less than nothing for a gradient, which each pixel looks up. */
    plain: d.interpolate('flat', d.vec4f)
  }
})((input) => {
  'use gpu';
  const item = itemsLayout.$.items[input.item]!;
  const side = d.vec2f(d.f32(input.index & 1), d.f32(input.index >> 1));
  // A pixel in cells.
  const out = item.look.z * std.length(item.back.xy);
  const corner = std.add(std.mul(side, d.vec2f(d.f32(input.length), 1)), std.mul(std.sub(std.mul(side, 2), 1), out));
  const cell = std.add(d.vec2f(input.place), corner);
  const shaded = item.shades.x + item.shades.y > 0;
  const pixel = std.add(item.place.xy, std.add(std.mul(item.axes.xy, cell.x), std.mul(item.axes.zw, cell.y)));
  return {
    position: d.vec4f(pixel.x * item.place.z - 1, 1 - pixel.y * item.place.w, 0, 1),
    at: std.add(std.mul(corner, item.square.x), item.square.y),
    run: d.vec3f(d.vec2f(input.place), d.f32(input.length) * (1 - 2 * item.look.z)),
    item: input.item,
    sides: d.vec4u(input.sides.x + item.firstSide, input.sides.y, input.sides.z + item.firstSide, input.sides.w),
    turns: d.vec2f(input.turns),
    plain: std.select(over(item.fill, item.line, std.min(std.abs(d.vec2f(input.turns)), d.vec2f(1)), item.look.x), d.vec4f(-1), shaded)
  };
});

/** A fill under a line, each as far as it covers the pixel. */
const over = tgpu.fn([d.vec4f, d.vec4f, d.vec2f, d.f32], d.vec4f)((below, above, cover, opacity) => {
  'use gpu';
  const line = std.mul(above, cover.y);
  const fill = std.mul(below, cover.x * (1 - line.w));
  return std.mul(std.add(line, fill), opacity);
});

/** The premultiplied color at a place on the grid, in cells, of the gradient that `shadeNumbers` wrote at `first`. */
const shadeAt = tgpu.fn([d.u32, d.vec2f], d.vec4f)((first, cell) => {
  'use gpu';
  const axes = itemsLayout.$.shades[first]!;
  const place = itemsLayout.$.shades[first + 1]!;
  const kind = itemsLayout.$.shades[first + 2]!;
  const at = std.add(std.add(std.mul(axes.xy, cell.x), std.mul(axes.zw, cell.y)), place.xy);
  // A radial one is made of circles that grow from its focus until they are the whole one.
  const from = std.sub(at, place.zw);
  const along = std.dot(from, place.zw);
  const room = 1 - std.dot(place.zw, place.zw);
  const out = (along + std.sqrt(along * along + room * std.dot(from, from))) / room;
  const t = std.select(at.x, out, kind.y > 0.5);
  let color = d.vec4f(itemsLayout.$.shades[first + 3]!);
  for (let stop = d.u32(1); stop < d.u32(kind.x); stop++) {
    const before = itemsLayout.$.shades[first + 2 + 2 * stop]!.x;
    const next = itemsLayout.$.shades[first + 4 + 2 * stop]!.x;
    if (t >= before) {
      const share = std.select(d.f32(1), (t - before) / std.max(next - before, 1e-9), t < next);
      color = std.mix(itemsLayout.$.shades[first + 1 + 2 * stop]!, itemsLayout.$.shades[first + 3 + 2 * stop]!, share);
    }
  }

  return d.vec4f(std.mul(color.xyz, color.w), color.w);
});

/** What a value that runs evenly from less than nothing over one adds up to when it is kept between the two. */
const kept = tgpu.fn([d.f32], d.f32)((value) => {
  'use gpu';
  const within = std.clamp(value, 0, 1);
  return within * within * 0.5 + std.max(value - 1, 0);
});

/** The part of a pixel around `at`, `half` of it on each side, that `count` sides from `first` on cover. */
const covered = tgpu.fn([d.u32, d.u32, d.f32, d.vec2f, d.f32], d.f32)((first, count, turns, at, half) => {
  'use gpu';
  const whole = 1 / (2 * half);
  let sum = turns;
  for (let index = first; index < first + count; index++) {
    const side = itemsLayout.$.sides[index]!;
    // Both ends in pixels from the upper left corner of this one.
    const from = std.mul(std.sub(std.div(d.vec2f(d.f32(side.x & 0xffff), d.f32(side.x >> 16)), 65535), std.sub(at, half)), whole);
    const to = std.mul(std.sub(std.div(d.vec2f(d.f32(side.y & 0xffff), d.f32(side.y >> 16)), 65535), std.sub(at, half)), whole);
    const y0 = std.clamp(from.y, 0, 1);
    const y1 = std.clamp(to.y, 0, 1);
    if (y0 !== y1) {
      const slope = (to.x - from.x) / (to.y - from.y);
      // How far the side is from the right edge of the pixel where it comes into it and leaves it.
      const a = 1 - (from.x + (y0 - from.y) * slope);
      const b = 1 - (from.x + (y1 - from.y) * slope);
      const run = b - a;
      const level = std.abs(run) < 0.001;
      const crossed = std.select((kept(b) - kept(a)) / std.select(run, d.f32(1), level), std.clamp((a + b) * 0.5, 0, 1), level);
      // A side that is all to the left leaves nothing out. Far from it the difference above is lost to rounding.
      sum += (y1 - y0) * std.select(std.clamp(crossed, 0, 1), d.f32(1), std.min(a, b) >= 1);
    }
  }

  // Sides that go around twice cover no more than once.
  return std.min(std.abs(sum), 1);
});

/**
 * How far the fill and the line of a shape with soft edges cover a place `at` in a cell, by the cubic B-spline through
 * the samples of the block that begins at `first`.
 */
const softly = tgpu.fn([d.u32, d.vec2f], d.vec2f)((first, at) => {
  'use gpu';
  const place = std.sub(std.mul(at, cellSamples), 0.5);
  const from = std.floor(place);
  const t = std.sub(place, from);
  const s = std.sub(1, t);
  const t2 = std.mul(t, t);
  const t3 = std.mul(t2, t);
  const before = std.div(std.mul(std.mul(s, s), s), 6);
  const near = std.div(std.add(std.sub(std.mul(t3, 3), std.mul(t2, 6)), 4), 6);
  const after = std.div(t3, 6);
  const next = std.sub(std.sub(std.sub(1, before), near), after);
  const column = d.u32(from.x + 1);
  const row = d.u32(from.y + 1);
  let sum = d.vec2f();
  for (let y = d.u32(0); y < 4; y++) {
    let line = d.vec2f();
    for (let x = d.u32(0); x < 4; x++) {
      const index = (row + y) * blockSide + column + x;
      const pair = itemsLayout.$.sides[first + (index >> 1)]!;
      const sample = std.select(pair.x, pair.y, (index & 1) === 1);
      const weight = std.select(std.select(before.x, near.x, x === 1), std.select(next.x, after.x, x === 3), x >= 2);
      line = std.add(line, std.mul(d.vec2f(d.f32(sample & 0xffff), d.f32(sample >> 16)), weight / 65535));
    }

    sum = std.add(sum, std.mul(line, std.select(std.select(before.y, near.y, y === 1), std.select(next.y, after.y, y === 3), y >= 2)));
  }

  return sum;
});

export const cellFragment = tgpu.fragmentFn({
  in: {
    position: d.builtin.position, at: d.vec2f, run: d.interpolate('flat', d.vec3f), item: d.interpolate('flat', d.u32),
    sides: d.interpolate('flat', d.vec4u), turns: d.interpolate('flat', d.vec2f), plain: d.interpolate('flat', d.vec4f)
  },
  out: d.vec4f
})((input) => {
  'use gpu';
  // Most of what is painted is inside of a shape.
  const sides = input.sides.y + input.sides.w;
  if (sides === 0 && input.run.z > 0 && input.plain.w >= 0) {
    return input.plain;
  }

  const item = itemsLayout.$.items[input.item]!;
  const pixel = std.sub(input.position.xy, item.place.xy);
  const cell = std.add(std.mul(item.back.xy, pixel.x), std.mul(item.back.zw, pixel.y));
  let at = d.vec2f(input.at);
  if (input.run.z < 0) {
    const within = std.sub(cell, input.run.xy);
    if (within.x < 0 || within.y < 0 || within.x >= -input.run.z || within.y >= 1) {
      return d.vec4f(0);
    }

    at = std.add(std.mul(within, item.square.x), item.square.y);
  }

  let shades = d.vec2f(std.min(std.abs(input.turns), d.vec2f(1)));
  const soft = item.look.w > 0.5;
  if (!soft) {
    shades = d.vec2f(
      covered(input.sides.x, input.sides.y, input.turns.x, at, item.square.z),
      covered(input.sides.z, input.sides.w, input.turns.y, at, item.square.z)
    );
  } else if (input.sides.y > 0) {
    shades = softly(input.sides.x, at);
  }

  const cover = std.select(shades, std.step(d.vec2f(0.5), shades), item.look.y > 0.5);
  // A gradient is looked up only where it shows.
  let line = d.vec4f(item.line);
  if (item.shades.y > 0 && cover.y > 0) {
    line = shadeAt(item.shades.y - 1, cell);
  }

  let fill = d.vec4f(item.fill);
  if (item.shades.x > 0 && cover.x * (1 - line.w * cover.y) > 0) {
    fill = shadeAt(item.shades.x - 1, cell);
  }

  if (soft) {
    // What the line covers is left out of the fill already.
    return std.mul(std.add(std.mul(fill, cover.x), std.mul(line, cover.y)), item.look.x);
  }

  return over(fill, line, cover, item.look.x);
});
