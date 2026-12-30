import { linearSourceOver, lockAlpha } from '@taperpaint/gpu/colorMixing';
import { paintBlend, paintModes } from '@taperpaint/abr-brush/paintBlend';
import { d, std, tgpu, type TgpuRoot } from 'typegpu';
import { TILE_SIZE } from '../brush';
import type { Print, PrintLook } from '../strokePrint';
import { TILE_BYTES } from '../tilePixels';

/**
 * A tile to lay prints on, one over the other: `base` is what it holds before, undefined for a clear one, and `after` how
 * many of the prints lie on it in each state that is asked for, from few to many.
 */
export type PrintJob = { base: Uint8Array | undefined; prints: readonly { print: Print; look: PrintLook }[]; after: readonly number[] };

/**
 * Lays the prints of strokes over tiles as the brush engine lays a stroke over its layer, rounding to eight bits after
 * each, so that it makes no difference in how many goes that is done. Resolves to the states of each job, as RGBA tiles.
 */
export type LayPrints = (jobs: readonly PrintJob[]) => Promise<Uint8Array[][]>;

export function createPrintLayer(root: TgpuRoot): LayPrints {
  const pipeline = root.createComputePipeline({ compute: lay });
  return async (jobs) => {
    const states: Uint8Array[][] = [];
    for (const batch of batchesOf(jobs)) {
      states.push(...await run(batch));
    }

    return states;
  };

  async function run({ jobs, outputs, prints, bases, words }: Batch): Promise<Uint8Array[][]> {
    const { device } = root;
    const data = new Uint8Array(Math.max(1, words) * 4);
    const plans: d.Infer<typeof Plan>[] = [];
    const entries: d.Infer<typeof Entry>[] = [];
    const ground = new Uint8Array(Math.max(1, bases) * TILE_BYTES);
    let [offset, output, based] = [0, 0, 0];
    for (const { base, prints, after } of jobs) {
      if (base) {
        ground.set(base, based * TILE_BYTES);
      }

      plans.push({ first: entries.length, count: prints.length, base: base ? based++ : -1, output, blank: after[0] === 0 ? 1 : 0 });
      output += after.length;
      prints.forEach(({ print: { x, y, width, height, color, pixels }, look }, index) => {
        data.set(pixels, offset * 4);
        entries.push({
          origin: d.vec2u(x, y), size: d.vec2u(width, height), offset, plain: color ? 1 : 0,
          color: color ? d.vec3f(color[0] / 255, color[1] / 255, color[2] / 255) : d.vec3f(),
          mode: modeOf(look), linear: look.linear ? 1 : 0, erases: look.erases ? 1 : 0, keepsAlpha: look.keepsAlpha ? 1 : 0,
          asked: after.includes(index + 1) ? 1 : 0
        });
        offset += Math.ceil(pixels.length / 4);
      });
    }

    const buffers = {
      plans: root.createBuffer(d.arrayOf(Plan, plans.length), plans).$usage('storage'),
      entries: root.createBuffer(d.arrayOf(Entry, Math.max(1, prints)), entries.length ? entries : undefined).$usage('storage'),
      data: root.createBuffer(d.arrayOf(d.u32, data.length / 4)).$usage('storage'),
      ground: root.createBuffer(d.arrayOf(d.u32, ground.length / 4)).$usage('storage'),
      output: root.createBuffer(d.arrayOf(d.u32, outputs * TILE_SIZE ** 2)).$usage('storage')
    };
    const readback = device.createBuffer({ size: outputs * TILE_BYTES, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      device.queue.writeBuffer(root.unwrap(buffers.data), 0, data);
      device.queue.writeBuffer(root.unwrap(buffers.ground), 0, ground);
      const encoder = device.createCommandEncoder();
      pipeline.with(root.createBindGroup(layout, buffers)).with(encoder).dispatchWorkgroups(TILE_SIZE / 8, TILE_SIZE / 8, jobs.length);
      encoder.copyBufferToBuffer(root.unwrap(buffers.output), 0, readback, 0, outputs * TILE_BYTES);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const mapped = readback.getMappedRange();
      let next = 0;
      const states = jobs.map(({ after }) => after.map(() => new Uint8Array(mapped, TILE_BYTES * next++, TILE_BYTES).slice()));
      readback.unmap();
      return states;
    } finally {
      readback.destroy();
      Object.values(buffers).forEach((buffer) => buffer.destroy());
    }
  }
}

function modeOf({ mode }: PrintLook) {
  const index = paintModes.findIndex((known) => known === mode);
  if (index < 0) {
    throw new Error(`There is no paint mode “${mode}”.`);
  }

  return index;
}

type Batch = { jobs: PrintJob[]; outputs: number; prints: number; bases: number; words: number };

/** Splits `jobs` into what is done at once, so that its buffers stay small. */
function batchesOf(jobs: readonly PrintJob[]): Batch[] {
  const batches: Batch[] = [];
  for (const job of jobs) {
    const words = job.prints.reduce((sum, { print }) => sum + Math.ceil(print.pixels.length / 4), 0);
    let batch = batches.at(-1);
    if (!batch || batch.outputs + job.after.length > mostOutputs || batch.words + words > mostWords) {
      batches.push(batch = { jobs: [], outputs: 0, prints: 0, bases: 0, words: 0 });
    }

    batch.jobs.push(job);
    batch.outputs += job.after.length;
    batch.prints += job.prints.length;
    batch.bases += job.base ? 1 : 0;
    batch.words += words;
  }

  return batches;
}

/** 8 MB of tiles to read back and 32 MB of prints. One tile may take more, as far as the device has room. */
const mostOutputs = 32;
const mostWords = 8 * 1024 * 1024;

const Plan = d.struct({ first: d.u32, count: d.u32, base: d.i32, output: d.u32, blank: d.u32 });
const Entry = d.struct({
  origin: d.vec2u, size: d.vec2u, color: d.vec3f, offset: d.u32, plain: d.u32, mode: d.u32, linear: d.u32, erases: d.u32, keepsAlpha: d.u32,
  /** Whether the state with this print on top is asked for. */
  asked: d.u32
});
const layout = tgpu.bindGroupLayout({
  plans: { storage: d.arrayOf(Plan), access: 'readonly' },
  entries: { storage: d.arrayOf(Entry), access: 'readonly' },
  data: { storage: d.arrayOf(d.u32), access: 'readonly' },
  ground: { storage: d.arrayOf(d.u32), access: 'readonly' },
  output: { storage: d.arrayOf(d.u32), access: 'mutable' }
});

const lay = tgpu.computeFn({ workgroupSize: [8, 8], in: { id: d.builtin.globalInvocationId } })(({ id }) => {
  'use gpu';
  const plan = layout.$.plans[id.z]!;
  const pixel = id.y * TILE_SIZE + id.x;
  let result = d.vec4f();
  if (plan.base >= 0) {
    result = std.unpack4x8unorm(layout.$.ground[d.u32(plan.base) * tilePixels + pixel]!);
  }

  let output = plan.output * tilePixels + pixel;
  if (plan.blank > 0) {
    layout.$.output[output] = std.pack4x8unorm(result);
    output += tilePixels;
  }

  for (let index = plan.first; index < plan.first + plan.count; index++) {
    const source = printed(index, id.xy);
    if (source.a > 0) {
      // Every state is one that could be kept and gone on from later.
      result = std.unpack4x8unorm(std.pack4x8unorm(laid(result, source, index)));
    }

    if (layout.$.entries[index]!.asked > 0) {
      layout.$.output[output] = std.pack4x8unorm(result);
      output += tilePixels;
    }
  }
});

const tilePixels = TILE_SIZE * TILE_SIZE;

/** What the print `index` has at the pixel `at` of the tile, premultiplied. */
const printed = tgpu.fn(
  [d.u32, d.vec2u],
  d.vec4f
)((index, at) => {
  'use gpu';
  const entry = layout.$.entries[index]!;
  if (at.x < entry.origin.x || at.y < entry.origin.y || at.x >= entry.origin.x + entry.size.x || at.y >= entry.origin.y + entry.size.y) {
    return d.vec4f();
  }

  const place = (at.y - entry.origin.y) * entry.size.x + at.x - entry.origin.x;
  if (entry.plain > 0) {
    const four = std.unpack4x8unorm(layout.$.data[entry.offset + d.u32(place / 4)]!);
    const alpha = four[place % 4]!;
    return d.vec4f(std.mul(entry.color, alpha), alpha);
  }

  return std.unpack4x8unorm(layout.$.data[entry.offset + place]!);
});

/** `source` over `base` as the brush engine composites a stroke. */
const laid = tgpu.fn(
  [d.vec4f, d.vec4f, d.u32],
  d.vec4f
)((base, source, index) => {
  'use gpu';
  const entry = layout.$.entries[index]!;
  let result = d.vec4f();
  if (entry.erases > 0) {
    result = std.mul(base, 1 - source.a);
  } else if (entry.mode === behindMode) {
    result = std.add(base, std.mul(source, 1 - base.a));
  } else if (entry.mode <= dissolveMode && entry.linear > 0) {
    result = linearSourceOver(base, source);
  } else {
    const color = std.div(source.rgb, source.a);
    const mixed = paintBlend(std.div(base.rgb, std.max(base.a, 0.00001)), color, d.i32(entry.mode));
    result = d.vec4f(
      std.add(std.mul(base.rgb, 1 - source.a), std.mul(std.add(std.mul(color, 1 - base.a), std.mul(mixed, base.a)), source.a)),
      source.a + base.a * (1 - source.a)
    );
  }

  if (entry.keepsAlpha > 0) {
    return lockAlpha(base, result);
  }

  return result;
});

const dissolveMode = paintModes.indexOf('Dslv');
const behindMode = paintModes.indexOf('Bhnd');
