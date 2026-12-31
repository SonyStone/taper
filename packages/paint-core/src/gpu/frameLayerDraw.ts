import type { commandBatch } from '@taperpaint/gpu/commandBatch';
import { d, type TgpuRoot } from 'typegpu';
import { TILE_SIZE } from '../brush';
import { screenToWorld, worldToScreen, type Camera, type ViewSize } from '../camera';
import { drawsShapes, type Layer } from '../document';
import { maskCoverage, type LayerMask } from '../layerMask';
import type { DocumentRect } from '../layersInView';
import { shownMask, type ShownLayer } from '../layerTree';
import type { DirtyRegion as Region, DrawingArea } from './dirtyRegion';
import type { CarriedState } from './carriedState';
import type { createDisplayCache } from './displayCache';
import type { FloatingPixelsState } from './floatingPixels';
import { isMaskPlane, maskPlane } from './maskPlane';
import * as shader from './shaders';
import { createShapesDraw } from './shapesDraw';
import type { StrokeRaster } from './strokeRaster';
import type { StrokeData } from './strokeState';
import type { TargetView, ViewTexture, ViewTextures } from './targetView';
import type { TileData } from '../tilePixels';
import { readAhead } from '../readAhead';
import type { TileResidency } from './tileResidency';
import { clearAttachment, MAX_RESIDENT_TILES, tileCoordinates, tileId, transmittanceBlend, type createMipmapEnsurer } from './tileTextures';
import { visibleTileKeys } from './visibleTileKeys';

type Frame = ReturnType<typeof commandBatch>;

/** A part of the view with nothing in it. */
export const nowhere: Region = { x: 0, y: 0, width: 0, height: 0 };

type TileDrawingOptions = {
  /** Resolve frequently used pipelines before an interactive stroke. */
  interactive?: boolean;
  cacheTiles?: number;
  displayCache?: boolean;
  adaptiveMipmaps?: boolean;
  batchViewMipmaps?: boolean;
};

/** Records the sources of viewport layers and masks, loading only tiles intersecting the damage clip. */
export function createFrameLayerDraw(
  root: TgpuRoot,
  deps: {
    stroke: StrokeData;
    residency: TileResidency;
    raster: StrokeRaster;
    displayCache: ReturnType<typeof createDisplayCache>;
    ensureMipmaps: ReturnType<typeof createMipmapEnsurer>;
    floating: FloatingPixelsState;
    /** The layers and masks that show away from their place. */
    carried: CarriedState;
    /** Whether magnified pixels blend smoothly rather than show as flat squares; see `tileFragment`. */
    smoothPixels: () => boolean;
  },
  options: TileDrawingOptions,
  stats: { sourceTileDraws: number; previewTileDraws: number }
) {
  const { stroke, residency, displayCache } = deps;
  // Tile buffers survive pixel edits and can be recycled for another coordinate or target.
  const placements = new WeakMap<object, string>();
  const tilePipeline = root.createRenderPipeline({
    vertex: shader.tileVertex,
    fragment: shader.tileFragment,
    targets: { format: 'rgba8unorm' }
  });

  /** Empties a part of a texture of layer pixels. */
  const clearPipeline = root.createRenderPipeline({
    vertex: shader.fullscreenVertex,
    fragment: shader.clearFragment,
    targets: { format: 'rgba8unorm' }
  });

  /** Takes a mask's hidden share off the pixels it covers, in place; compiled for the first use. */
  let hiding: ReturnType<typeof createHiding> | undefined;
  const shapesDraw = createShapesDraw(root);
  /** Draws masks that are rectangles; compiled for the first one. */
  let rectPipeline: ReturnType<typeof createRectPipeline> | undefined;
  /** The uniforms of each such mask, which every pass of a frame reads alike. */
  const rects = new WeakMap<LayerMask, ReturnType<typeof rectBinding>>();

  if (options.interactive) {
    root.unwrap(tilePipeline);
  }

  /** Binds the tile sources to one frame's clip and view state. */
  return function layerSources(
    frame: Frame,
    view: ViewTextures,
    region: Region,
    camera: Camera,
    size: ViewSize,
    scale: number,
    exact: boolean,
    pages: ReturnType<TargetView['pages']>,
    stream: boolean,
    /** The scale whose smaller copies pixels in the hand are taken from. */
    carriedScale = scale
  ) {
    const { width, height } = view;
    const left = (region.x * size.width) / width,
      top = (region.y * size.height) / height;
    const right = ((region.x + region.width) * size.width) / width,
      bottom = ((region.y + region.height) * size.height) / height;
    /** What the region shows of what `camera` sees. */
    const boundsOf = (camera: Camera) => {
      const corners = [
        screenToWorld({ x: left, y: top }, camera, size),
        screenToWorld({ x: right, y: top }, camera, size),
        screenToWorld({ x: left, y: bottom }, camera, size),
        screenToWorld({ x: right, y: bottom }, camera, size)
      ];
      return {
        minX: Math.min(...corners.map((p) => p.x)),
        maxX: Math.max(...corners.map((p) => p.x)),
        minY: Math.min(...corners.map((p) => p.y)),
        maxY: Math.max(...corners.map((p) => p.y))
      };
    };
    const own = { camera, area: { width, height, region, bounds: boundsOf(camera) } };
    /** The view as a layer or a mask is seen by it, which may show away from its place. */
    const seenBy = (id: string) => {
      const seen = deps.carried.camera(id, camera);
      return seen === camera ? own : { camera: seen, area: { ...own.area, bounds: boundsOf(seen) } };
    };
    return { drawLayer, drawMask, maskOf, coverageBox, touch };

    /**
     * The mask that covers what `drawLayer` drew of `layer`, if any. Floating pixels that carry it, and a copy that it
     * does not cover, leave none: `drawLayer` has applied it where it belongs.
     */
    function maskOf(layer: Layer) {
      const { floating } = deps;
      return floating.layerId() === layer.id && (floating.masked() || floating.copy()) ? undefined : shownMask(layer);
    }

    /** Keeps the pages of a layer that this frame shows without drawing it: from an image of an earlier frame. */
    function touch(layer: Layer) {
      if (stream && !exact && !layer.adjustment && !drawsShapes(layer) && layer.visible && layer.opacity > 0) {
        pages!.plan(layer, camera, size, scale, frame.flush);
      }
    }

    /**
     * Draws `layer`'s pixels in the damaged region into `view.layer`: its shapes, or else streamed pages, resident or display-cache
     * tiles, the active stroke's output and floating pixels. Returns false when nothing needs compositing, or else in
     * `box` the part of the region its pixels are in. Only `bounded` leaves something else around a box; without one the
     * whole region holds the layer.
     */
    async function drawLayer(layer: ShownLayer, bounded = false): Promise<{ box?: Region } | false> {
      const { camera: seen, area } = seenBy(layer.id);
      const active = stroke.current?.layer.id === layer.id;
      const floats = deps.floating.layerId() === layer.id;
      if (floats && deps.floating.masked()) {
        clearAttachment(frame.encoder(), view.layerRender);
        await deps.floating.render(frame.encoder(), view.layerRender, region, camera, size, own.area.bounds, carriedScale);
        return {};
      }

      if (!exact && drawsShapes(layer)) {
        const shapes = floats ? deps.floating.shapes(layer.shapes) : layer.shapes;
        if (shapes) {
          return shapesDraw.draw(
            frame.encoder(), view.layerRender, view.shapes(), layer.id, shapes, !!layer.shapeLook?.hard, seen, size, region
          ) && {};
        }
      }

      let streamed = false;
      if (stream && !exact && !drawsShapes(layer)) {
        const planned = pages!.plan(layer, camera, size, scale, frame.flush);
        const alone = !active && !floats && !layer.lines;
        const box = planned.area && screenBox(planned.area, seen);
        if (alone && !box) {
          return false;
        }

        const small = bounded && alone && box!.width * box!.height * 2 < region.width * region.height ? box : undefined;
        const { x, y, width, height } = small ?? region;
        const pass = frame.encoder().beginRenderPass({
          colorAttachments: [{ view: view.layerRender, loadOp: small ? 'load' : 'clear', storeOp: 'store' }]
        });
        pass.setScissorRect(x, y, width, height);
        if (small) {
          clearPipeline.with(pass).draw(3);
        }

        planned.draw(pass);
        // A cold layer keeps the original complete-tile path until background coverage is ready.
        streamed = !active || planned.covered;
        pass.end();
        if (small) {
          return { box: small };
        }
      }

      if (!streamed || active) {
        const drawn = await drawTiles(
          frame,
          view.layerRender,
          layer,
          active,
          streamed,
          exact,
          seen,
          size,
          scale,
          area
        );
        if (!drawn) {
          if (!floats && !layer.lines) {
            return false;
          }

          // Floating pixels and lines may lie on a part of their layer without pixels of its own.
          clearAttachment(frame.encoder(), view.layerRender);
        }
      }

      if (layer.lines && !exact) {
        shapesDraw.draw(frame.encoder(), view.layerRender, view.shapes(), layer.id, layer.lines, false, seen, size, region, true);
      }

      if (floats) {
        const mask = deps.floating.copy() ? shownMask(layer) : undefined;
        if (mask) {
          const { texture } = await drawMask(mask);
          (hiding ??= createHiding(root)).draw(frame.encoder(), view.layerRender, region, texture, mask.inverted);
        }

        await deps.floating.render(frame.encoder(), view.layerRender, region, camera, size, own.area.bounds, carriedScale);
      }

      return {};
    }

    /**
     * The part of the region where `coverage`, of a mask that hides everything beyond its tiles, may be more than
     * nothing; undefined for the whole region. Without a width it is nowhere in the region.
     */
    function coverageBox({ id, outside, inverted, rect, tiles }: LayerMask): Region | undefined {
      if (outside || inverted || rect) {
        return undefined;
      }

      const area = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      for (const key of tiles.keys()) {
        const [x, y] = tileCoordinates(key);
        area.minX = Math.min(area.minX, x * TILE_SIZE);
        area.minY = Math.min(area.minY, y * TILE_SIZE);
        area.maxX = Math.max(area.maxX, (x + 1) * TILE_SIZE);
        area.maxY = Math.max(area.maxY, (y + 1) * TILE_SIZE);
      }

      return (tiles.size ? screenBox(area, seenBy(id).camera) : undefined) ?? nowhere;
    }

    /** The backing pixels of the region that a rectangle of what `camera` sees reaches, with one more around it; undefined for none. */
    function screenBox({ minX, minY, maxX, maxY }: DrawingArea, camera: Camera): Region | undefined {
      const points = [[minX, minY], [maxX, minY], [minX, maxY], [maxX, maxY]].map(([x, y]) => worldToScreen({ x: x!, y: y! }, camera, size));
      const xs = points.map(({ x }) => (x * width) / size.width);
      const ys = points.map(({ y }) => (y * height) / size.height);
      const x = Math.max(region.x, Math.floor(Math.min(...xs)) - 1);
      const y = Math.max(region.y, Math.floor(Math.min(...ys)) - 1);
      const box = {
        x, y,
        width: Math.min(region.x + region.width, Math.ceil(Math.max(...xs)) + 1) - x,
        height: Math.min(region.y + region.height, Math.ceil(Math.max(...ys)) + 1) - y
      };
      return box.width > 0 && box.height > 0 ? box : undefined;
    }

    /**
     * Draws `mask`'s coverage in the damaged region into `view.mask()`: its tiles, including the active stroke's
     * output when the stroke paints the mask, over its `outside` coverage everywhere else; or its rectangle.
     */
    async function drawMask(mask: LayerMask) {
      const target = view.mask();
      if (mask.rect) {
        drawRect(mask, mask.rect, target.render);
        return target;
      }

      const plane = maskPlane(mask);
      const { camera: seen, area } = seenBy(mask.id);
      const outside = mask.outside / 255;
      const clearValue = { r: outside, g: outside, b: outside, a: 1 };
      const active = stroke.current?.layer.id === plane.id;
      const drawn = await drawTiles(
        frame,
        target.render,
        plane,
        active,
        false,
        exact,
        seen,
        size,
        scale,
        area,
        clearValue
      );
      if (!drawn) {
        const pass = frame.encoder().beginRenderPass({
          colorAttachments: [{ view: target.render, loadOp: 'clear', clearValue, storeOp: 'store' }]
        });
        pass.end();
      }

      return target;
    }

    function drawRect(mask: LayerMask, rect: DocumentRect, target: GPUTextureView) {
      let binding = rects.get(mask);
      if (!binding) {
        binding = rectBinding();
        rects.set(mask, binding);
      }

      // Document pixels per backing pixel along the view's axes.
      const stepX = size.width / width / camera.zoom;
      const stepY = size.height / height / camera.zoom;
      const c = Math.cos(camera.angle);
      const s = Math.sin(camera.angle);
      const mirror = camera.mirrored ? -1 : 1;
      const x = rect.left - camera.x;
      const y = rect.top - camera.y;
      binding.uniform.write({
        middle: d.vec2f(width / 2, height / 2),
        x: d.vec2f(c * stepX * mirror, s * stepY * mirror),
        y: d.vec2f(-s * stepX, c * stepY),
        start: d.vec2f(x, y),
        end: d.vec2f(x + rect.width, y + rect.height),
        pixel: stepX
      });
      const pass = frame.encoder().beginRenderPass({
        colorAttachments: [{ view: target, loadOp: 'load', storeOp: 'store' }]
      });
      pass.setScissorRect(region.x, region.y, region.width, region.height);
      rectPipeline ??= createRectPipeline();
      rectPipeline.with(pass).with(binding.group).draw(3);
      pass.end();
    }
  };

  function createRectPipeline() {
    return root.createRenderPipeline({
      vertex: shader.fullscreenVertex,
      fragment: shader.rectFragment,
      targets: { format: 'rgba8unorm' }
    });
  }

  function rectBinding() {
    const uniform = root.createBuffer(shader.rectLayout.entries.rect.uniform).$usage('uniform');
    return { uniform, group: root.createBindGroup(shader.rectLayout, { rect: uniform }) };
  }

  /**
   * Draws a layer's resident/display tiles (and, for the active stroke, its output and preview tail) into
   * `layerTarget`, replacing streamed pixels. Returns false when nothing needs compositing for this layer.
   */
  async function drawTiles(
    frame: Frame,
    layerTarget: GPUTextureView,
    layer: Layer,
    active: boolean,
    streamed: boolean,
    exact: boolean,
    camera: Camera,
    size: ViewSize,
    scale: number,
    area: {
      width: number;
      height: number;
      region: { x: number; y: number; width: number; height: number };
      bounds: { minX: number; maxX: number; minY: number; maxY: number };
    },
    /** What the first batch clears `layerTarget` to: transparent, or a mask's `outside` coverage. */
    clearValue?: GPUColor
  ) {
    const { region } = area;
    // Committed pixels already come from the pyramid. Only the active stroke's output
    // replaces those pixels; scanning/loading every document tile here defeats virtual texturing.
    const visible = visibleTileKeys(
      layer,
      active ? stroke.tiles : undefined,
      active && !exact ? stroke.tail : undefined,
      streamed,
      area.bounds
    );
    if (!visible.length && !streamed) {
      return false;
    }

    const sharp = deps.smoothPixels() ? 0 : 1;
    const projection = `${size.width},${size.height},${camera.x},${camera.y},${camera.zoom},${camera.angle},${camera.mirrored},${sharp}`;
    const batchSize = Math.min(
      stroke.tail.size && !exact ? 8 : 64,
      Math.max(1, options.cacheTiles ?? MAX_RESIDENT_TILES)
    );
    // What the loop will wait for is read ahead of it: storage answers many reads in about the time of one.
    const readSource = readAhead(
      visible.flatMap((key): TileData[] => {
        const id = tileId(layer.id, key);
        const source = layer.tiles.get(key);
        return !source || source instanceof Uint8Array || stroke.tiles.has(id) || residency.get(id) || displayCache.holds(id, source, camera.zoom * scale)
          ? []
          : [source];
      }),
      async (source: TileData) => (await residency.readTile(source))!
    );
    for (let offset = 0; offset < visible.length; offset += batchSize) {
      const keys = visible.slice(offset, offset + batchSize);
      const batch = [];
      // Loaded but undrawn members; loading the rest of the batch must not evict them.
      const pinned = new Set<string>();
      let tailSlot = 0;
      for (const key of keys) {
        const [x, y] = tileCoordinates(key);
        const id = tileId(layer.id, key);
        // Display evicted active output without restoring its full-size brush mask/base.
        // Only actual painting may bring that scratch state back into the working set.
        const snapshot = stroke.tiles.get(id);
        // An evicted tile owns a pending snapshot, not an empty/committed replacement.
        const resident = residency.get(id);
        if (!resident) {
          await residency.awaitSnapshots([snapshot?.pending]);
        }

        const source = snapshot?.output ?? layer.tiles.get(key)!;
        const tail = active && !exact ? stroke.tail.get(key) : undefined;
        // Stroke output shows as it was read back; a mask plane's committed tiles show their coverage, one channel.
        const coverage = isMaskPlane(layer) && !snapshot?.output;
        const pixels = async () =>
          coverage
            ? maskCoverage(await readSource(source), layer.maskOf.outside)
            : readSource(source);
        // Presenting a frame must not reorder the brush's working set in viewport traversal order.
        // A tail still needs a full-resolution tile and may load one on a miss.
        let tile = resident ?? (
          tail || options.displayCache === false
            ? await residency.ensure(layer, key, frame, pinned)
            : (displayCache.find(id, source, camera.zoom * scale, frame.flush) ??
              displayCache.get(
                id,
                await pixels(),
                camera.zoom * scale,
                source,
                frame.flush,
                coverage ? 'r8unorm' : 'rgba8unorm',
                options.batchViewMipmaps === false ? undefined : frame
              ))
        );
        pinned.add(id);
        if (tail) {
          // prepareTail submits its own copies: encoded source clears must run first, and earlier
          // batches may still sample the pooled tail tiles it rewrites.
          frame.flush();
          tile = deps.raster.prepareTail(residency.get(id)!, !!snapshot, tail, tailSlot++, x, y);
        }

        const placement = `${projection}:${key}`;
        if (placements.get(tile.camera) !== placement) {
          tile.camera.write({
            size: d.vec2f(size.width, size.height),
            zoom: camera.zoom,
            angle: camera.angle,
            mirror: camera.mirrored ? -1 : 1,
            sharp,
            offset: d.vec2f(x * TILE_SIZE - camera.x, y * TILE_SIZE - camera.y)
          });
          placements.set(tile.camera, placement);
        }

        batch.push(tile);
      }

      // Load the entire bounded tile batch before encoding mipmaps. Loading can
      // evict textures or submit tail updates; no unsubmitted mip writes may span it.
      // The mip passes and their display reads then share the frame's submission.
      for (const tile of batch) {
        // Magnified tiles sample level zero. Build the mip chain only when a view needs it.
        const mipScale = camera.zoom * Math.min(area.width / size.width, area.height / size.height);
        if (mipScale < 1) {
          // Keep one level beyond the ideal LOD for trilinear filtering and viewport rounding.
          // Coarse cache entries already represent fewer texels across the same document tile.
          const required =
            options.adaptiveMipmaps === false
              ? 8
              : Math.ceil(Math.log2(tile.texture.props.size[0] / (TILE_SIZE * mipScale))) + 1;
          deps.ensureMipmaps(tile, required, options.batchViewMipmaps === false ? undefined : frame.encoder());
        }
      }

      const pass = frame.encoder().beginRenderPass({
        colorAttachments: [
          {
            view: layerTarget,
            loadOp: offset === 0 && !streamed ? 'clear' : 'load',
            ...(clearValue ? { clearValue } : {}),
            storeOp: 'store'
          }
        ]
      });
      pass.setScissorRect(region.x, region.y, region.width, region.height);
      // No blending: output includes the pre-stroke base and may be completely transparent
      // after erasing. Replace the layer pixels before applying its opacity/blend exactly once.
      pass.setPipeline(root.unwrap(tilePipeline));
      for (const tile of batch) {
        pass.setBindGroup(0, root.unwrap(tile.viewGroup));
        pass.draw(6);
      }

      for (const key of keys) {
        if (active && stroke.tiles.has(tileId(layer.id, key))) {
          stats.previewTileDraws++;
        } else {
          stats.sourceTileDraws++;
        }
      }

      pass.end();
    }

    return true;
  }
}

/** Multiplies pixels by a mask's coverage in the texture they are in. One such pass runs per frame. */
function createHiding(root: TgpuRoot) {
  const pipeline = root.createRenderPipeline({
    vertex: shader.fullscreenVertex,
    fragment: shader.hiddenFragment,
    targets: { format: 'rgba8unorm', blend: transmittanceBlend }
  });
  const settings = root.createBuffer(d.vec4f).$usage('uniform');
  return {
    draw(
      encoder: GPUCommandEncoder,
      target: GPUTextureView,
      region: Region,
      mask: ViewTexture['texture'],
      inverted: boolean
    ) {
      settings.write(d.vec4f(0, 0, inverted ? 1 : 0, 0));
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target, loadOp: 'load', storeOp: 'store' }] });
      pass.setScissorRect(region.x, region.y, region.width, region.height);
      pipeline.with(pass).with(root.createBindGroup(shader.hiddenLayout, { mask, settings })).draw(3);
      pass.end();
    }
  };
}
