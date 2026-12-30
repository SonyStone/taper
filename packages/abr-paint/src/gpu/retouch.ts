import type { TgpuRoot } from 'typegpu';
import { TILE_SIZE, type Dab } from '../input';
import type { AbrStrokeRenderer, AbrBrushInput } from '../contracts';
import type { AbrRasterSettings, createAbrStamps } from './abrStamps';
import type { createCanvasPickup, PickupLayer, PickupRegion } from './canvasPickup';
import { createCanvasFilter } from './canvasFilter';
import { commandBatch } from './commandBatch';
import { filterTiles } from './filterTiles';
import { createMixerWells } from './mixerWells';
import { canRunRetouchCompute, createRetouchCompute, type AbrRetouchComputeHost } from './retouchCompute';
import { createSmudgePickup } from './smudgePickup';
import { rendererToolState, type RendererToolState } from './toolState';

export type { AbrRetouchComputeHost } from './retouchCompute';

/** Canvas access borrowed by ABR retouch tools. Calls are serialized with the host's stroke lifetime.
 * capture returns GPU-owned pixels. Submit their consumers before the next capture, or use the borrowed batch.
 * deposit must flush a supplied batch before recycling any referenced tile. It must not finish/cancel the stroke.
 * tileKeys returns only writable tiles, already clipped to the host document extent.
 */
export type AbrRetouchHost<Layer extends PickupLayer> = {
  capture: (
    region: PickupRegion,
    layers: readonly Layer[],
    allLayers?: boolean,
    exact?: boolean,
    linear?: boolean,
    commands?: ReturnType<typeof commandBatch>,
    maxDimension?: number
  ) => ReturnType<ReturnType<typeof createCanvasPickup<Layer>>['capture']>;
  deposit: (
    dabs: readonly Dab[],
    sampled: NonNullable<Parameters<ReturnType<typeof createAbrStamps>['composite']>[2]>,
    onlyTile?: string,
    commands?: ReturnType<typeof commandBatch>
  ) => Promise<void>;
  tileKeys: (dab: Dab) => Iterable<string>;
  /** Optional compute tile-atlas host enabling chunked GPU compute retouch for MixB and SmTl. */
  compute?: AbrRetouchComputeHost<Layer>;
};

/** Retouch consumes tool behavior only; tip resources and mask settings belong to the rasterizer. */
export type AbrRetouchSettings<Layer> = Pick<AbrRasterSettings<Layer>, 'smudge' | 'filter' | 'mixer' | 'mixing'>;

/** Device-scoped Smudge, Blur/Sharpen and Mixer orchestration. Owns carried paint and reservoirs,
 * but no document tiles, history, input scheduling or presentation targets. GPU allocations stay lazy.
 * begin/paint/finish/cancel and idle tool commands must be serialized by the caller.
 */
export function createAbrRetouch<Layer extends PickupLayer>(
  root: TgpuRoot,
  host: AbrRetouchHost<Layer>,
  options: {
    /** False keeps individual pickup/carry/deposit submissions for comparisons. Defaults to true. */
    batchSmudgePasses?: boolean;
    /** False submits every dab instead of sharing small-footprint batches. Defaults to true. */
    batchSmudgeDabs?: boolean;
    /** Called only after the current GPU batch is submitted. May present, but must not reenter painting. */
    onPaintProgress?: () => Promise<void>;
  } = {}
) {
  const device = root.device;
  let smudge: AbrRasterSettings<Layer>['smudge'];
  let filter: AbrRasterSettings<Layer>['filter'];
  let mixer: AbrRasterSettings<Layer>['mixer'];
  let retouchLinear = false;
  let sharedScratch = false;
  let color = '#000000';
  const smudgeState: { previous?: { x: number; y: number; step?: number } } = {};
  let smudgeSecondary: Dab[] = [];
  let canvasFilter: ReturnType<typeof createCanvasFilter> | undefined;
  let mixerWells: ReturnType<typeof createMixerWells> | undefined;
  /** The wells of strokes that are painted again, and those of the stroke under way. */
  let againWells: ReturnType<typeof createMixerWells> | undefined;
  let wells: ReturnType<typeof createMixerWells> | undefined;
  let smudgePickup: ReturnType<typeof createSmudgePickup> | undefined;
  let compute: ReturnType<typeof createRetouchCompute<Layer>> | undefined;
  let useCompute = false;

  return {
    /** Whether the current preset needs ordered canvas pickup rather than ordinary mask accumulation. */
    get active() { return !!(smudge || filter || mixer); },
    /** Captures one gesture's settings. Reservoirs persist; carried Smudge pixels and secondary dabs do not. */
    begin(settings: AbrRetouchSettings<Layer> | undefined, foreground: string, shared: boolean) {
      smudge = settings?.smudge;
      filter = settings?.filter;
      mixer = settings?.mixer;
      retouchLinear = settings?.mixing === 'linear';
      sharedScratch = shared;
      color = foreground;
      smudgeState.previous = undefined;
      smudgeSecondary = [];
      smudgePickup?.reset();
      compute?.resetStroke();
      useCompute = false;
      if (mixer && mixer.start !== undefined) {
        wells = againWells ??= createMixerWells(root);
        wells.beginAgain(mixer.key, color, mixer, mixer.start);
      } else if (mixer) {
        wells = mixerWells ??= createMixerWells(root);
        wells.begin(mixer.key, color, mixer);
      }

      if (host.compute && shared && options.batchSmudgePasses !== false && (mixer || smudge)) {
        const tool = mixer ?? smudge!;
        if (canRunRetouchCompute(host.compute, mixer ? 'mixer' : 'smudge', tool.layers, tool.allLayers, tool.pickupScale)) {
          compute ??= createRetouchCompute(root, host.compute);
          useCompute = true;
        }
      }
    },
    /** Preserves dependent dab order, including pickup-only initialization and pending dual-brush dabs. */
    async paint(dabs: readonly Dab[]) {
      if (!smudge && !mixer && !filter) return;
      if (smudge?.strength === 0 || filter?.strength === 0) return;
      if (useCompute && compute) {
        if (!smudgeSecondary.length && dabs.every((dab) => !dab.abr?.secondary)) {
          const batchDabs = options.batchSmudgeDabs !== false;
          const consumed = mixer
            ? await compute.paintMixer(dabs, mixer, wells!, smudgeState, batchDabs, options.onPaintProgress)
            : await compute.paintSmudge(dabs, smudge!, color, smudgeState, batchDabs, options.onPaintProgress);
          if (consumed >= dabs.length) {
            return;
          }

          useCompute = false;
          dabs = dabs.slice(consumed);
        } else {
          await compute.flushDirtyTiles(true);
          if (mixer) {
            compute.syncWellsToTextures(wells!);
          }

          useCompute = false;
        }
      }

      smudgeSecondary.push(...dabs.filter((dab) => dab.abr?.secondary));
      // Dabs depend on each other in order, but several can share one submission.
      const batchDabs =
        sharedScratch && options.batchSmudgePasses !== false && options.batchSmudgeDabs !== false;
      const shared = batchDabs ? commandBatch(device) : undefined;
      let pendingDabs = 0;
      let presentedAt = performance.now();
      try {
        for (const dab of dabs) {
          if (dab.abr?.secondary) continue;
          if (filter) {
            const small = Math.max(1, dab.radius) <= TILE_SIZE / 4;
            await paintFiltered(dab, smudgeSecondary, shared);
            smudgeSecondary = [];
            if (!shared || !small || ++pendingDabs >= 8 || performance.now() - presentedAt >= 8) {
              shared?.flush();
              pendingDabs = 0;
              if (options.onPaintProgress) await options.onPaintProgress();
              presentedAt = performance.now();
            }
            continue;
          }
          const first = !smudgeState.previous;
          const previous = smudgeState.previous ?? { x: dab.x, y: dab.y, step: undefined };
          smudgeState.previous = { x: dab.x, y: dab.y, step: dab.abr?.spacingStep };
          const radius = Math.max(1, dab.radius);
          const center = dab;
          const region = { x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2 };
          const tool = mixer ?? smudge!;
          const pickupScale = tool.pickupScale;
          const commands =
            shared ?? ((smudge || mixer) && options.batchSmudgePasses !== false ? commandBatch(device) : undefined);
          // Cross-dab batching helps submission-bound small footprints. Large dabs
          // already batch many tile passes and gain little from retaining extra scratch.
          const largeFootprint = radius > TILE_SIZE / 4;
          if (largeFootprint) shared?.flush();
          try {
            const canvas = await host.capture(
              region,
              tool.layers,
              tool.allLayers,
              false,
              !!smudge && retouchLinear,
              commands,
              // Quantize the pressure-dependent budget to avoid reallocating at every pixel of diameter.
              pickupScale !== undefined
                ? Math.min(1024, Math.max(64, Math.ceil(Math.max(region.width, region.height) * pickupScale / 64) * 64))
                : undefined
            );
            const carried = smudge
              ? (smudgePickup ??= createSmudgePickup(root)).step(
                  canvas,
                  smudge.strength,
                  retouchLinear,
                  first && smudge.fingerPainting
                    ? dab.abr
                      ? [dab.abr.data[12]!, dab.abr.data[13]!, dab.abr.data[14]!]
                      : hexColor(color)
                    : undefined,
                  commands
                )
              : undefined;
            if (first && smudge && !smudge.fingerPainting) {
              smudgeSecondary = [];
              continue;
            }
            const patch = mixer
              ? wells!.step(
                  canvas,
                  dab.abr?.mixing?.wet ?? mixer.wet,
                  dab.abr?.mixing?.mix ?? mixer.mix,
                  dab.flow,
                  first ? 0 : Math.hypot(dab.x - previous.x, dab.y - previous.y) / (radius * 2),
                  commands,
                  first || !dab.abr?.spacingRatio
                    ? undefined
                    : {
                        ratio: dab.abr.spacingRatio,
                        step: (dab.abr.spacingStep ?? 0) / (radius * 2),
                        travelled: (previous.step ?? 0) / (radius * 2)
                      }
                )
              : carried!;
            if (mixer) {
              // The Mixer deposits through ordinary stamp coverage, so a dab placed at adaptive spacing lays the
              // paint of the dabs it replaces; see spacingCoverage. The reservoir dose above used the dab's own flow.
              for (const deposited of [...smudgeSecondary, dab]) {
                const ratio = deposited.abr?.spacingRatio ?? 1;
                if (ratio > 1) {
                  deposited.abr!.data[8] = 1 - (1 - Math.min(1, deposited.flow)) ** ratio;
                  deposited.abr!.data[15] = ratio;
                }
              }
            }

            await host.deposit(
              [...smudgeSecondary, dab],
              {
                patch,
                x: dab.x - radius,
                y: dab.y - radius,
                width: radius * 2,
                height: radius * 2,
                strength: first && smudge?.fingerPainting ? smudge.strength : 1,
                clip: carried?.clip,
                fingerPainting: first && (smudge?.fingerPainting ?? false),
                mixer: !!mixer
              },
              undefined,
              commands
            );
          } finally {
            // A single-dab owner submits here, including pickup-only initialization.
            if (!shared) commands?.flush();
          }
          smudgeSecondary = [];
          if (!shared || largeFootprint || ++pendingDabs >= 8 || performance.now() - presentedAt >= 8) {
            shared?.flush();
            pendingDabs = 0;
            if (options.onPaintProgress) await options.onPaintProgress();
            presentedAt = performance.now();
          }
        }
      } finally {
        shared?.flush();
      }
      if (shared && options.onPaintProgress) await options.onPaintProgress();
    },
    /** Flushes any dirty compute-atlas tiles back to writable document textures before presentation or commit. */
    async flush(evict = false) {
      if (useCompute && compute) {
        await compute.flushDirtyTiles(evict);
      }
    },
    /** Commits reservoir consumption only after the host successfully commits its stroke.
     * Always releases the gesture's settings and borrowed host layers, even if the reservoir update throws.
     */
    finish() {
      try {
        if (mixer) {
          if (!mixer.autoClean) {
            compute?.syncWellsToTextures(wells!);
          }

          wells!.finish();
        }
      } finally {
        clearGesture();
      }
    },
    /** Rolls back reservoir changes and releases carried paint and borrowed host layers, even if rollback throws.
     * Document rollback belongs to the host.
     */
    cancel() {
      try {
        wells?.cancel();
      } finally {
        clearGesture();
      }
    },
    /** The paint the latest stroke of the Mixer Brush in hand began with; see `start` of its wells. */
    mixerStart: async () => mixerWells?.start(),
    /** Captures device-independent tool paint between gestures, never during document autosave. */
    async snapshot(): Promise<RendererToolState> {
      return { version: 1, mixer: await mixerWells?.snapshot() };
    },
    /** Validates before changing reservoirs; an empty payload clears existing tool paint. Call only while idle. */
    restore(input: unknown) {
      const state = rendererToolState.parse(input);
      if (state.mixer) (mixerWells ??= createMixerWells(root)).restore(state.mixer);
      else {
        mixerWells?.destroy();
        mixerWells = undefined;
      }
    },
    /** Changes the selected Mixer reservoir without editing document pixels. Call only while idle. */
    mixerCommand(...args: Parameters<ReturnType<typeof createMixerWells>['command']>) {
      (mixerWells ??= createMixerWells(root)).command(...args);
    },
    /** Loads document paint through the host's capture path, excluding the presentation background. */
    async loadMixerFromCanvas(options: Parameters<AbrStrokeRenderer<Layer, unknown, AbrBrushInput>['loadMixerFromCanvas']>[0]) {
      if (!Number.isFinite(options.size) || options.size <= 0 || options.size > 5000)
        throw new Error('Mixer Brush size must be between 0 and 5000 pixels.');
      const { point, size, solid } = options;
      const region = solid
        ? { x: Math.floor(point.x), y: Math.floor(point.y), width: 1, height: 1 }
        : { x: point.x - size / 2, y: point.y - size / 2, width: size, height: size };
      const patch = await host.capture(region, options.layers, options.allLayers);
      (mixerWells ??= createMixerWells(root)).loadCanvas(patch, options.key, options.color, options);
    },
    /** Owned GPU scratch/reservoir bytes; host pickup textures and destination tiles are excluded. */
    bytes() {
      return (canvasFilter?.bytes() ?? 0) + (mixerWells?.bytes ?? 0) + (againWells?.bytes ?? 0) + (smudgePickup?.bytes() ?? 0) + (compute?.bytes() ?? 0);
    },
    /** Releases device resources after pending paint operations finish. */
    destroy() {
      mixerWells?.destroy();
      againWells?.destroy();
      mixerWells = againWells = undefined;
      smudgePickup?.destroy();
      smudgePickup = undefined;
      canvasFilter?.destroy();
      canvasFilter = undefined;
      compute?.destroy();
      compute = undefined;
      clearGesture();
    }
  };

  /** Drops per-stroke tool settings (which reference host layers), carried paint and pending secondary dabs. */
  function clearGesture() {
    smudgePickup?.reset();
    compute?.resetStroke();
    useCompute = false;
    smudgeState.previous = undefined;
    smudgeSecondary = [];
    smudge = undefined;
    filter = undefined;
    mixer = undefined;
    wells = undefined;
  }

  /**
   * Filters what lies under a dab as it was before the dab. One capture has all of it for a dab that a patch has room for;
   * a larger one goes tile by tile, keeping each source halo unchanged until every dependent tile has read it.
   */
  async function paintFiltered(dab: Dab, secondary: readonly Dab[], commands?: ReturnType<typeof commandBatch>) {
    canvasFilter ??= createCanvasFilter(root);
    const strength = 1 - (1 - filter!.strength) ** (dab.abr?.spacingRatio ?? 1);
    // Sizes in steps, so that pressure does not have a texture made for every pixel of diameter.
    const side = Math.ceil((Math.max(1, dab.radius) * 2 + 4) / patchStep) * patchStep;
    if (side <= maxFilterPatch) {
      const [x, y] = [Math.floor(dab.x - side / 2), Math.floor(dab.y - side / 2)];
      const patch = await host.capture(
        { x: x - 1, y: y - 1, width: side + 2, height: side + 2 }, filter!.layers, filter!.allLayers, true, retouchLinear, commands
      );
      const output = canvasFilter.render(patch, filter!.sharpen, filter!.protectDetail, retouchLinear, commands);
      try {
        await host.deposit([...secondary, dab], { patch: output, ...output.region, strength, fingerPainting: false }, undefined, commands);
      } finally {
        output.release();
      }

      return;
    }

    commands?.flush();
    const pending = new Map<string, ReturnType<typeof canvasFilter.render>>();
    try {
      for (const { key, release } of filterTiles(host.tileKeys(dab))) {
        const [x, y] = key.split(',').map(Number) as [number, number];
        const patch = await host.capture(
          { x: x * 256 - 1, y: y * 256 - 1, width: 258, height: 258 },
          filter!.layers,
          filter!.allLayers,
          true,
          retouchLinear
        );
        pending.set(key, canvasFilter.render(patch, filter!.sharpen, filter!.protectDetail, retouchLinear));
        for (const finished of release) {
          const output = pending.get(finished)!;
          await host.deposit(
            [...secondary, dab],
            {
              patch: output,
              ...output.region,
              strength,
              fingerPainting: false
            },
            finished
          );
          output.release();
          pending.delete(finished);
        }
      }
    } finally {
      for (const output of pending.values()) output.release();
    }
  }
}

/** The steps in which the area under a dab grows that is filtered at once, and the largest that an exact capture has room for. */
const patchStep = 32;
const maxFilterPatch = 992;

function hexColor(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16) / 255,
    parseInt(hex.slice(3, 5), 16) / 255,
    parseInt(hex.slice(5, 7), 16) / 255
  ];
}
