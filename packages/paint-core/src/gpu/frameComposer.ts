import { commandBatch } from '@taperpaint/gpu/commandBatch';
import { d, type TgpuRoot } from 'typegpu';
import { screenToWorld, type Camera, type ViewSize } from '../camera';
import type { ColorTable } from '../colorTable';
import type { EffectCoat } from '../layerEffects';
import type { LayerMask } from '../layerMask';
import { isFlatStack, shownMask, type ShownLayer } from '../layerTree';
import { paintDebugEnabled } from '../paintDebugEnabled';
import { frameComposerPasses, type FrameResource } from './frameComposerPasses';
import { createFrameLayerDraw } from './frameLayerDraw';
import { createFrameLayerStack, type PixelPlacement } from './frameLayerStack';
import { createGpuTimer, type PassTiming } from './gpuTiming';
import type { createMarksOverlay } from './marksOverlay';
import type { createSurround } from './surround';
import { createPixelGrid } from './pixelGrid';
import {
  createRenderGraph, createRenderGraphDiagnostics, type GraphPass, type RenderClip, type RenderGraphPass,
  type RenderGraphSnapshot
} from './renderGraph';
import * as shader from './shaders';
import type { TargetView, TargetViews, ViewTexture, ViewTextures } from './targetView';
import { clearAttachment } from './tileTextures';
import type { DamagePlan } from './viewDamage';
import { holdsView, shiftedView, standsIn, uncovered } from './viewShift';
import type { createVirtualTexture } from './virtualTexture';

type LayerDrawDependencies = Parameters<typeof createFrameLayerDraw>[1];
type FrameComposerOptions = Parameters<typeof createFrameLayerDraw>[2] & {
  onPresent?: (canvas: TargetView['canvas']) => void;
  shouldNotifyPresent?: (canvas: TargetView['canvas']) => boolean;
};

/** Selects the canvas to profile and observes timing updates, including asynchronous GPU results. */
type TimingSubscription = {
  target: () => TargetView['canvas'] | undefined;
  onSample: () => void;
  /** Observes the most recently presented frame and the latest resolved GPU sample. */
  onGraph?: (snapshot: RenderGraphSnapshot) => void;
};

/**
 * What a frame may leave for later: nothing for a view that `rests`; that all of it is equally sharp for one that is
 * `moving`; and for one in a `hurry`, whose frames take too long, to show more than an earlier picture of it, or a coarse
 * one of where pixels in the hand go.
 */
export type FramePace = 'rests' | 'moving' | 'hurry';

/** View inputs and graph outputs for one command batch. */
type FrameState = {
  target: TargetView;
  layers: ShownLayer[];
  frame: ReturnType<typeof commandBatch>;
  view: ViewTextures;
  plan: DamagePlan;
  pages: ReturnType<TargetView['pages']>;
  camera: Camera;
  size: ViewSize;
  scale: number;
  /** The scale of the view that a coarse picture is for: pixels in the hand have their smaller copies for that. */
  carriedScale?: number;
  exact: boolean;
  cameraSignature: string;
  overlay: { mask: LayerMask; strength: number } | undefined;
  /** The editor's marks show over this view. */
  marks: boolean;
  capture?: (texture: GPUTexture, encoder: GPUCommandEncoder) => void;
  /** A plain layer can resolve directly. Only an actual blend needs floating-point scratch images. */
  composition?:
    | { layer: ShownLayer; image: ViewTexture }
    | { pool: ReturnType<ViewTextures['compositionPool']['open']>; image: ViewTexture };
  swapchain?: GPUTexture;
  /** Callback for a presented canvas after all commands submit. */
  notifyPresent?: boolean;
  started: number;
  refinementUploads: number;
  refining: boolean;
  held: boolean;
  /** The image of an earlier frame shows here at another place, and only what it left open is composited. */
  shifted: boolean;
  /** Whether the part of the view composited now is the last one of the frame, after which missing pages are asked for. */
  lastPart: boolean;
  /** Nothing is missing any more, but the earlier view that covers the target has to stay until all of it is drawn. */
  uncovers: boolean;
  /** Whether fallback reprojection should follow a partial resolve. Snapshotted alongside `held`. */
  reproject: boolean;
};

/**
 * Composes changed regions from streamed pages, resident tiles, live stroke output and floating pixels.
 * Keeps composed pixels across frames and presents them with the current editor overlays.
 */
export function createFrameComposer(
  root: TgpuRoot,
  format: GPUTextureFormat,
  deps: LayerDrawDependencies & {
    virtual: ReturnType<typeof createVirtualTexture> | undefined;
    /** The target of the picture that shows where a picture of a moving view that stands in for it ends. */
    wideOf: TargetViews['wideOf'];
    /** What the editor draws over the views that show it. */
    marks: Pick<ReturnType<typeof createMarksOverlay>, 'render'>;
    /** What the views with marks show under the drawing while the contents of a smart object are open. */
    surround: Pick<ReturnType<typeof createSurround>, 'shown' | 'draw'>;
    /** Whether the selection outline animates; read at presentation. */
    animateSelection: () => boolean;
    /** Whether the pixel grid shows over presented frames, from `pixelGridZoom`. */
    pixelGrid: () => boolean;
    /** Whether layers blend in linear light. See the composite shader's `settings.w`. */
    linearBlending: () => boolean;
    /** The mask shown as a red overlay and its strength, 0–1. Read every frame. */
    overlay: () => { mask: LayerMask; strength: number } | undefined;
  },
  options: FrameComposerOptions
) {
  const device = root.device;
  const { stroke } = deps;
  const stats = {
    viewportUpdate: { full: false, pixels: 0 },
    previewTileDraws: 0,
    sourceTileDraws: 0,
    /** Deepest nesting of folder levels the latest frame composited; 0 for a flat stack. */
    folderLevels: 0,
    /** Further composition textures the latest frame used, each a full view in rgba16float. */
    scratchTextures: 0,
    /** Pixels the latest frame blended, those of every layer, folder and effect together. */
    blendedPixels: 0,
    /** Lowest layers the latest frame took from the image an earlier one kept of them. */
    reusedLayers: 0,
    /** Pixels the latest frame blended for the wide picture under one that stands in. */
    widePixels: 0,
    passTimings: undefined as PassTiming[] | undefined
  };
  const grid = createPixelGrid(root, format);
  const layerSources = createFrameLayerDraw(root, deps, options, stats);
  const stack = createFrameLayerStack(root, stats);
  const pipelines = {
    resolve: root.createRenderPipeline({
      vertex: shader.fullscreenVertex,
      fragment: shader.resolveFragment,
      targets: { format: 'rgba8unorm' }
    }),
    present: root.createRenderPipeline({
      vertex: shader.fullscreenVertex,
      fragment: shader.presentFragment,
      targets: { format }
    }),
    /** The drawing over what is there. */
    presentOver: root.createRenderPipeline({
      vertex: shader.fullscreenVertex,
      fragment: shader.resolveFragment,
      targets: {
        format,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
        }
      }
    }),
    rubylith: root.createRenderPipeline({
      vertex: shader.fullscreenVertex,
      fragment: shader.rubylithFragment,
      targets: {
        format,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
        }
      }
    })
  };

  if (options.interactive) {
    root.unwrap(pipelines.present);
  }

  type Pass = (typeof frameComposerPasses)[number];
  type PassRun = GraphPass<FrameState, FrameResource>['run'];
  type PassCondition = Extract<Pass, { condition: string }>['condition'];
  const conditions: Record<PassCondition, (state: FrameState) => boolean> = {
    // Keep the previous preview on screen while the changed overview loads at the same camera.
    'preview-not-held': (state) => !state.held,
    'has-present-callback': ({ target }) =>
      !!options.onPresent && (options.shouldNotifyPresent?.(target.canvas) ?? true),
    'has-virtual-page-refinements': () => !!deps.virtual?.hasRefinements()
  };
  const runPass: Record<Pass['name'], PassRun> = {
    'clear-composition': ({ frame, composition, plan }, clip) => {
      if (composition && 'pool' in composition) {
        stack.clear(frame, composition.image, clip, plan.full);
      }
    },
    'compose-layers': compose,
    'resolve-viewport': resolve,
    'present-viewport': present,
    'schedule-present-callback'(state) {
      // Canvas observers can read the submitted swapchain synchronously.
      state.notifyPresent = true;
    },
    'upload-virtual-pages'(state) {
      // Queue writes must follow all draws that could sample the old atlas slots.
      state.frame.flush();
      state.refinementUploads = deps.virtual!.uploadRefinements(refinementAllowance(state));
    },
    'copy-presented-pixels': ({ frame, swapchain, capture }) => capture!(swapchain!, frame.encoder())
  };
  const graph = createRenderGraph<FrameState, FrameResource>(
    {
      stackTextures: {
        lifetime: 'transient',
        acquire: openComposition
      },
      blendedStack: { lifetime: 'transient' },
      composed: { lifetime: 'persistent', valid: ({ plan }) => !plan.region },
      swapchain: { lifetime: 'transient' },
      refinement: { lifetime: 'transient' },
      notification: { lifetime: 'transient' },
      capture: { lifetime: 'transient' }
    },
    frameComposerPasses
      .filter((pass) => paintDebugEnabled || !('debugOnly' in pass && pass.debugOnly))
      .map((pass) => ({
        ...pass,
        when: 'condition' in pass ? conditions[pass.condition] : undefined,
        run: runPass[pass.name]
      }))
  );
  const outputs: FrameResource[] = ['notification', 'refinement'];
  const damaged = graph.plan(outputs, true);
  const cached = graph.plan(outputs, false);
  /** Brings one part of a shifted view up to date, before the last one, which presents. */
  const uncover = graph.plan(['composed'], true);
  const damagedCapture = paintDebugEnabled ? graph.plan([...outputs, 'capture'], true) : undefined;
  const cachedCapture = paintDebugEnabled ? graph.plan([...outputs, 'capture'], false) : undefined;
  let timing: {
    subscription: TimingSubscription;
    timer: ReturnType<typeof createGpuTimer>;
    graph?: ReturnType<typeof createRenderGraphDiagnostics>;
  } | undefined;
  let graphFrame = 0;

  return {
    /** Draw counters, damage and the latest available timings for the subscribed target. */
    stats: () => stats,

    /** Enables profiling on one target, or disables it and releases the timestamp resources. */
    setPassTiming,

    /** Releases profiling resources owned by this composer. */
    destroy() {
      setPassTiming();
      stack.destroy();
    },

    render
  };

  /** Rebuilds changed screen regions and presents unless a completed stroke is holding its preview. */
  async function render(
    target: TargetView,
    layers: ShownLayer[],
    camera: Camera,
    size: ViewSize,
    dpr: number,
    exact: boolean,
    { marks = false, capture, pace = 'rests', due = false }: {
      marks?: boolean; capture?: FrameState['capture']; pace?: FramePace;
      /** Something the layers show is still being made: an earlier view goes on covering them, as while pages load. */
      due?: boolean;
    } = {}
  ): Promise<{
    whole: boolean; settled: boolean; complete: boolean;
    /** All pages are there, but the frame drew a part only and an earlier view still covers the rest. */
    uncovers: boolean;
  }> {
    const start = performance.now();
    const scale = renderScale(size, dpr, device.limits.maxTextureDimension2D);
    const width = Math.max(1, Math.round(size.width * scale));
    const height = Math.max(1, Math.round(size.height * scale));
    const view =
      target.view && target.view.width === width && target.view.height === height
        ? target.view
        : target.resize(width, height);
    // An exact frame reads whole tiles: it leaves the pages of what the view shows alone.
    const pages = exact ? undefined : target.pages();
    const pixels = { width, height };
    // Frames of a moving view lie whole pixels apart, so that one can take over what the one before it drew.
    const shift = exact || !target.shown ? undefined : shiftedView(target.shown, camera, { size, pixels });
    camera = shift?.camera ?? camera;
    const cameraSignature = viewSignature(camera, size, width, height);
    // An exact render, for an export or a capture, never shows the overlay, nor does a mask on the move.
    const overlay = exact || deps.floating.masked() ? undefined : maskInPlace(deps.overlay());
    const appearance = `${exact}|${compositionSignature(layers)}${overlay ? `|overlay${maskSignature(overlay.mask)}` : ''}`;
    const signature = `${cameraSignature}|${appearance}`;
    const carries = deps.floating.layerId() !== undefined || deps.carried.active();
    const inHand = !!stroke.current || carries;
    if (pace === 'rests' && !exact && !inHand && target.mixed) {
      target.damage.recompose();
    }

    const damage = target.damage.plan(signature, camera, size, pixels);
    const moved = shift && (shift.x || shift.y) && damage.changed && !inHand && target.shown?.appearance === appearance;
    // What the moved picture leaves open, and what changed under it.
    const open = moved ? [...uncovered(shift.x, shift.y, pixels), ...(damage.changed!.region ? [damage.changed!.region] : [])] : [];
    const plan = open.length ? { ...damage, full: false, region: open.at(-1) } : damage;
    const source = target.standIn ?? target.picture;
    const streams = pace === 'hurry' && !!deps.virtual?.streams(layers);
    const standsFor = pace === 'hurry' && plan.full && !exact && !overlay && !inHand && !capture && !!target.fallback && !damage.painted &&
      source?.appearance === appearance && source.size.width === size.width && source.size.height === size.height &&
      source.pixels.width === width && source.pixels.height === height &&
      // Once pictures show a movement, a wide one goes on where the sharp one ends. A lone jump is drawn as it is.
      (standsIn(source.camera, camera, size) ||
        (!!target.standIn && streams && camera.zoom <= source.camera.zoom * 2 && camera.mirrored === source.camera.mirrored));
    const wide = standsFor && streams && !holdsView(source.camera, source.size, camera, size)
      ? await takeWide(target, layers, camera, size, scale)
      : undefined;
    // Pixels in the hand go on; where they come and leave is drawn as it should be once they rest.
    const coarse = streams && plan.region && !exact && !overlay && !capture && !stroke.current && !!target.fallback && carries
      ? await takeWide(target, layers, camera, size, scale, 1)
      : undefined;
    const region = standsFor || coarse ? undefined : plan.region;
    stats.previewTileDraws = 0;
    stats.sourceTileDraws = 0;
    stats.folderLevels = 0;
    stats.scratchTextures = 0;
    stats.blendedPixels = 0;
    stats.reusedLayers = 0;
    stats.widePixels = (wide ?? coarse)?.blended ?? 0;
    stats.viewportUpdate = { full: plan.full && !standsFor && !coarse, pixels: (open.length ? open : region ? [region] : []).reduce((sum, part) => sum + part.width * part.height, 0) };

    // Resource recycling and helpers that submit their own work can flush this shared batch early.
    const frame = commandBatch(device);
    const execution = region ? (capture && damagedCapture) || damaged : (capture && cachedCapture) || cached;
    const activeTiming = timing?.subscription.target() === target.canvas ? timing : undefined;
    const graph = activeTiming?.graph;
    const passes = graph ? [] as RenderGraphPass[] : undefined;
    let resolveGraph: ((sample: PassTiming[]) => void) | undefined;
    let cpuTimings: PassTiming[] | undefined;
    const profile = activeTiming?.timer.begin(frame, graph ? (sample) => resolveGraph?.(sample) : undefined);
    const state: FrameState = {
      target,
      layers,
      frame,
      view,
      // A frame whose picture stands in draws nothing of the view that it would have to wait for.
      plan: standsFor || coarse ? { ...plan, full: false, region: undefined } : plan,
      pages,
      camera,
      size,
      scale,
      exact,
      cameraSignature,
      overlay,
      marks,
      capture,
      started: start,
      refinementUploads: 0,
      refining: due && !exact,
      held: false,
      uncovers: false,
      reproject: false,
      shifted: open.length > 0,
      lastPart: false
    };
    target.shown = undefined;
    target.picture = undefined;
    const viewport = { x: 0, y: 0, width, height };
    const observers = {
      profiler: profile,
      onPass: passes && (({ name, inputs, outputs }: RenderGraphPass) => { passes.push({ name, inputs, outputs }); })
    };

    const endFrame = deps.virtual?.beginFrame();
    try {
      if (standsFor) {
        if (!target.standIn) {
          target.fallback!.capture(root.unwrap(view.composed), source.camera, size);
          target.standIn = source;
        }

        clearAttachment(frame.encoder(), view.composedRender);
        // The picture is drawn by commands of its own.
        frame.flush();
        if (wide) {
          target.fallback!.drawImage(wide.image, wide.camera, wide.size, root.unwrap(view.composed), camera, size);
        }

        target.fallback!.draw(root.unwrap(view.composed), camera, size);
        target.complete = undefined;
        target.presented = '';
      }

      if (coarse) {
        target.fallback!.drawImage(coarse.image, coarse.camera, coarse.size, root.unwrap(view.composed), camera, size, plan.region);
      }

      if (shift && open.length && !coarse) {
        moveComposed(state, shift.x, shift.y);
        for (const part of open.slice(0, -1)) {
          await uncover.run(state, viewport, part, observers);
          // The next part writes the same settings and instances.
          frame.flush();
        }
      }

      state.lastPart = true;
      await execution.run(state, viewport, region, observers);
    } finally {
      try {
        cpuTimings = profile?.finish();
      } finally {
        // Mip passes already advanced tile state. Submit them even when the frame stops early or fails.
        try {
          frame.flush();
        } finally {
          endFrame?.(refinementAllowance(state));
        }
      }
    }

    if (region) {
      // Layers may have room for another sharpness here than where the rest of the picture was drawn.
      const { levels } = target;
      target.mixed = !plan.full && (target.mixed || [...(pages?.levels ?? [])].some(([layer, level]) => (levels?.get(layer) ?? level) !== level));
      target.levels = pages?.levels;
    }

    if (!exact && !overlay && !inHand && !state.held && !standsFor) {
      target.picture = { appearance, camera: { ...camera }, size: { ...size }, pixels };
      // Where a page is missing its place is drawn again as it comes in, but not over an earlier view.
      target.shown = view.refinesShapes() || state.uncovers || (state.refining && target.fallback?.active()) ? undefined : target.picture;
    }

    if (state.swapchain) {
      // A held view shows what it did before, so everything stays due.
      if (!state.held && !standsFor && !coarse) {
        target.damage.presented(plan);
      }

      if (state.notifyPresent) {
        options.onPresent?.(target.canvas);
      }
      if (graph && timing === activeTiming && passes && cpuTimings) {
        resolveGraph = graph.present(++graphFrame, passes, cpuTimings);
      }
    }

    if (!standsFor && region) {
      target.standIn = undefined;
    }

    return {
      whole: plan.full && !standsFor && !coarse, settled: !standsFor && !coarse && !target.mixed,
      complete: !standsFor && !coarse && !state.refining && !state.uncovers, uncovers: state.uncovers
    };
  }

  /**
   * A picture of what `target` shows and what is around it, from the pages at hand and so coarse that it takes a quarter
   * of a whole view; with a `reach` of 1 of just what it shows. The one from before serves as long as the view stays in
   * it; where the drawing changed since, only that is drawn anew.
   */
  async function takeWide(target: TargetView, layers: ShownLayer[], camera: Camera, shown: ViewSize, scale: number, reach = wideReach) {
    const wide = deps.wideOf(target);
    const size = { width: shown.width * reach, height: shown.height * reach };
    const width = Math.max(1, Math.round((shown.width * scale) / 2));
    const height = Math.max(1, Math.round((shown.height * scale) / 2));
    let view = wide.view;
    if (!view || view.width !== width || view.height !== height) {
      view = wide.resize(width, height);
    }

    const last = wide.picture;
    camera = last && last.size.width === size.width && holdsView(last.camera, last.size, camera, shown) ? last.camera : camera;
    const cameraSignature = viewSignature(camera, size, width, height);
    const appearance = compositionSignature(layers);
    const plan = wide.damage.plan(`${cameraSignature}|${appearance}`, camera, size, { width, height });
    stats.blendedPixels = 0;
    if (plan.region) {
      const frame = commandBatch(device);
      const endFrame = deps.virtual?.beginFrame();
      wide.picture = undefined;
      try {
        await uncover.run({
          target: wide, layers, frame, view, plan, pages: wide.pages(), camera, size, scale: width / size.width, carriedScale: scale, exact: false, cameraSignature,
          overlay: undefined, marks: false, started: performance.now(), refinementUploads: 0, refining: false, held: false, uncovers: false, reproject: false,
          shifted: false, lastPart: true
        }, { x: 0, y: 0, width, height }, plan.region, {});
      } finally {
        try {
          frame.flush();
        } finally {
          endFrame?.(0);
        }
      }
    }

    wide.damage.presented(plan);
    wide.picture = { appearance, camera: { ...camera }, size, pixels: { width, height } };
    return { image: view.composed, camera, size, blended: stats.blendedPixels };
  }

  /** What the overlay shows, unless its mask is in the hand. */
  function maskInPlace(overlay: ReturnType<typeof deps.overlay>) {
    return overlay && deps.carried.offset(overlay.mask.id) ? undefined : overlay;
  }

  function setPassTiming(subscription?: TimingSubscription) {
    timing?.timer.destroy();
    timing = undefined;
    stats.passTimings = undefined;
    if (subscription) {
      const timer = createGpuTimer(device, uncover.passCount + (damagedCapture?.passCount ?? damaged.passCount), (sample) => {
        stats.passTimings = sample;
        subscription.onSample();
      });
      const graph = subscription.onGraph &&
        createRenderGraphDiagnostics(device.features.has('timestamp-query'), subscription.onGraph);
      timing = { subscription, timer, graph };
    }
  }

  /** Lends `state` the images its layers blend into. Returns what gives them back. */
  function openComposition(state: FrameState) {
    const [layer] = state.layers;
    if (state.layers.length === 1 && layer?.visible && layer.opacity === 1 && (layer.fill ?? 1) === 1 && layer.blend === 'normal' &&
        isFlatStack(state.layers) && !shownMask(layer)) {
      state.composition = { layer, image: state.view.entries.layer };
      return () => {
        state.composition = undefined;
      };
    }

    const pool = state.view.compositionPool.open();
    state.composition = { pool, image: pool.take() };
    return () => {
      pool.close();
      state.composition = undefined;
    };
  }

  /** Moves what the view shows by `x` and `y` backing pixels, by way of the scratch image of a layer. */
  function moveComposed({ frame, view }: FrameState, x: number, y: number) {
    const size = [view.width - Math.abs(x), view.height - Math.abs(y)];
    const composed = root.unwrap(view.composed);
    const scratch = root.unwrap(view.entries.layer.texture);
    const from = [Math.max(0, -x), Math.max(0, -y)];
    const encoder = frame.encoder();
    encoder.copyTextureToTexture({ texture: composed, origin: from }, { texture: scratch, origin: from }, size);
    encoder.copyTextureToTexture({ texture: scratch, origin: from }, { texture: composed, origin: [Math.max(0, x), Math.max(0, y)] }, size);
  }

  async function compose(state: FrameState, region: RenderClip) {
    const { target, frame, view, layers, pages, camera, size, scale, carriedScale, exact, overlay, cameraSignature } = state;
    const stream = !!deps.virtual?.streams(layers);
    const composition = state.composition!;
    pages?.begin(layers, camera, size, scale);
    const sources = layerSources(frame, view, region, camera, size, scale, exact, pages, stream, carriedScale);
    if ('layer' in composition) {
      // No visible tiles means the damaged area was erased. Never resolve stale layer scratch.
      if (!(await sources.drawLayer(composition.layer))) {
        clearAttachment(frame.encoder(), composition.image.render);
      }
    } else {
      const { pool, image } = composition;
      const linear = deps.linearBlending() ? 1 : 0;
      const memory = stackMemory(state, linear);
      try {
        composition.image = await stack.compose(
          { frame, view, pool, region, sources, linear, placement: pixelPlacement(camera, size, scale) },
          image,
          layers,
          memory
        );
      } catch (error) {
        // The image to keep may be missing or unfinished.
        target.memory.forget();
        throw error;
      }
    }

    if (overlay) {
      // Keep a separate copy of the mask so a cached frame can still show its overlay.
      stack.copyRegion(frame, await sources.drawMask(overlay.mask), view.overlay().image, region);
    }

    if (state.lastPart) {
      pages?.end();
    }

    state.refining ||= !exact && !!pages?.debug().some((page) => !page.resident || page.fallback);
    // The rest of a shifted view is drawn already, and what it left open an earlier image does not show either. A wide
    // picture stays as coarse as the pages at hand are, and so do layers in the hand: an earlier image has them elsewhere.
    state.reproject = state.refining && !deps.stroke.current && !state.shifted && !target.passive && !deps.carried.active();
    state.held = state.reproject && target.hold === cameraSignature;
  }

  /**
   * The part of a whole view that an earlier frame already composited, and the part to keep for the next ones. A frame
   * that changes a part of the view, or shows pixels still in the hand, composites everything.
   */
  function stackMemory({ target, view, layers, plan, exact, cameraSignature }: FrameState, linear: number) {
    if (!plan.full || exact || stroke.current || deps.floating.layerId() !== undefined || deps.carried.active()) {
      return undefined;
    }

    const context = `${plan.content}|${linear}|${cameraSignature}`;
    const memory = target.memory.plan(context, layers.map(layerSignature), layers);
    stats.reusedLayers = memory.from;
    if (!target.memory.active) {
      view.dropBelow();
    }

    return memory;
  }

  function resolve(state: FrameState, region: RenderClip) {
    const { target, frame, view, camera, size, cameraSignature, refining, reproject } = state;
    if (reproject && target.complete) {
      // Capture the previous composed image before resolving the new region over it.
      target.fallback?.capture(root.unwrap(view.composed), target.complete.camera, target.complete.size);
      target.complete = undefined;
    }

    target.hold = '';
    target.presented = cameraSignature;
    const pass = frame.encoder().beginRenderPass({
      colorAttachments: [{ view: view.composedRender, loadOp: 'load', storeOp: 'store' }]
    });
    pass.setScissorRect(region.x, region.y, region.width, region.height);
    pipelines.resolve.with(pass).with(view.resolveOf(state.composition!.image)).draw(3);
    pass.end();
    if (reproject) {
      // Reprojection submits its own pass, which must draw over the resolved region.
      frame.flush();
      target.fallback?.draw(root.unwrap(view.composed), camera, size);
    }

    if (state.shifted || (refining && deps.carried.active())) {
      target.complete = undefined;
    }

    state.uncovers = !refining && !state.plan.full && !!target.fallback?.active();
    if (!refining && !state.uncovers) {
      target.complete = { camera: { ...camera }, size: { ...size } };
      target.fallback?.clear();
    }
  }

  function present(state: FrameState, { width, height }: RenderClip) {
    const { target, frame, view, camera, size, exact, overlay } = state;
    // Both passes target the same swapchain texture. The cached artwork never contains the outline.
    const texture = target.context.getCurrentTexture();
    state.swapchain = texture;
    const swapchain = texture.createView();
    const encoder = frame.encoder();
    const over = !exact && state.marks && deps.surround.shown;
    if (over) {
      deps.surround.draw(encoder, swapchain, camera, size, width, height);
    }

    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: swapchain, loadOp: over ? 'load' : 'clear', storeOp: 'store' }]
    });
    (over ? pipelines.presentOver : pipelines.present).with(pass).with(view.present).draw(3);
    pass.end();
    if (overlay) {
      const { settings, binding } = view.overlay();
      settings.write(d.vec4f(0, overlay.strength, overlay.mask.inverted ? 1 : 0, 0));
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: swapchain, loadOp: 'load', storeOp: 'store' }]
      });
      pipelines.rubylith.with(pass).with(binding).draw(3);
      pass.end();
    }

    if (!exact) {
      if (deps.pixelGrid()) {
        grid.render(encoder, target, swapchain, camera, size, width, height);
      }

      target
        .selection()
        .render(
          swapchain,
          camera,
          size,
          width,
          height,
          deps.animateSelection() ? performance.now() / 1000 : 0,
          encoder
        );

      if (state.marks) {
        deps.marks.render(encoder, swapchain, camera, size, width, height);
      }
    }
  }
}

/** How many times wider and higher than a view the picture around it is. */
const wideReach = 2;

/** Wall time since render began, including awaited composition, before refinement drops to one upload. */
const frameBackgroundBudgetMs = 8;

function refinementAllowance({ started, refinementUploads }: FrameState) {
  return performance.now() - started < frameBackgroundBudgetMs ? Infinity : Math.max(0, 1 - refinementUploads);
}

/** Shared target pixel budget for presentation and contact-time LOD selection. */
export function renderScale(size: ViewSize, dpr: number, maxDimension: number) {
  return Math.min(
    dpr,
    2,
    maxDimension / Math.max(size.width, size.height),
    Math.sqrt(8_388_608 / Math.max(1, size.width * size.height))
  );
}

/** Where the backing pixels of a view drawn at `scale` lie on the drawing. */
function pixelPlacement(camera: Camera, size: ViewSize, scale: number): PixelPlacement {
  const origin = screenToWorld({ x: 0, y: 0 }, camera, size);
  const x = screenToWorld({ x: 1 / scale, y: 0 }, camera, size);
  const y = screenToWorld({ x: 0, y: 1 / scale }, camera, size);
  return {
    origin,
    stepX: { x: x.x - origin.x, y: x.y - origin.y },
    stepY: { x: y.x - origin.x, y: y.y - origin.y }
  };
}

/** Identifies a presented camera and backing size without JSON-encoding objects every frame. */
function viewSignature(camera: Camera, size: ViewSize, width: number, height: number) {
  return `${camera.x},${camera.y},${camera.zoom},${camera.angle},${camera.mirrored},${size.width},${size.height},${width},${height}`;
}

/**
 * Layer order and composite settings, clipping included; length-prefixed ids cannot collide with separators. Reads
 * the layers as they show (`createDocument`'s `layers`), so a change of folders damages the view exactly when it
 * changes what the canvas shows: wrapping layers in a visible folder changes nothing, hiding it changes the layers'
 * visibility, and a folder that composites on its own adds itself, its settings and the folders around it to each of
 * its layers, as a folder a layer is clipped to adds itself. A flat stack's signature is what it was before folders
 * could blend. An enabled mask adds its id, `outside` and inversion to its layer or folder; its tiles damage the view
 * as they change, as a layer's do.
 */
export function compositionSignature(layers: readonly ShownLayer[]) {
  return layers.map(layerSignature).join('');
}

/** What one layer, with the folders around it, adds to `compositionSignature`. */
function layerSignature(layer: ShownLayer) {
  const { id, visible, opacity, blend, clipping, group, clipGroup } = layer;
  let signature = `${id.length}:${id},${visible},${opacity},${blend}${fillSignature(layer)}${tableSignature(layer.adjustment)},${!!clipping}${maskSignature(shownMask(layer))}${layer.shapes ? lookSignature(layer) : ''}`;
  for (let folder = group; folder; folder = folder.parent) {
    signature += `/${folder.id.length}:${folder.id},${folder.visible},${folder.opacity},${folder.blend}${fillSignature(folder)},${folder.base}`;
    signature += maskSignature(folder.mask) + coatSignature(folder.coats) + (folder.clipping ? ',clipped' : '');
  }

  if (clipGroup) {
    signature += `^${clipGroup.id.length}:${clipGroup.id}`;
  }

  return `${signature};`;
}

/** What the look of a vector layer adds to `compositionSignature`: whether it is drawn from its shapes, and how. */
function lookSignature({ shapeLook }: ShownLayer) {
  return `%${shapeLook?.pixels ? 'p' : ''}${shapeLook?.hard ? 'h' : ''}`;
}

/** What an adjustment adds to `compositionSignature`: a number of its table, which new settings replace. */
function tableSignature(table: ColorTable | undefined) {
  return table ? `~${objectNumber(table)}` : '';
}

/** What the effects of a group add to `compositionSignature`: new settings are new objects, as with a table. */
function coatSignature(coats: readonly EffectCoat[] | undefined) {
  return (coats ?? []).map(({ effect, coverage }) => `+${objectNumber(effect)}:${coverage.id}`).join('');
}

/** A number of its own for every object. */
function objectNumber(object: object) {
  let number = objectNumbers.get(object);
  if (number === undefined) {
    number = nextObjectNumber++;
    objectNumbers.set(object, number);
  }

  return number;
}

const objectNumbers = new WeakMap<object, number>();
let nextObjectNumber = 0;

/** What a Fill below full and `alphaFills` add to `compositionSignature`. */
function fillSignature({ fill = 1, alphaFills }: { fill?: number; alphaFills?: true }) {
  return `${fill < 1 ? `*${fill}` : ''}${alphaFills ? '*a' : ''}`;
}

/** What an enabled mask adds to `compositionSignature`; nothing without one, so a drawing without masks keeps its own. */
function maskSignature(mask: LayerMask | undefined) {
  return mask ? `#${mask.id.length}:${mask.id},${mask.outside},${mask.inverted}` : '';
}
