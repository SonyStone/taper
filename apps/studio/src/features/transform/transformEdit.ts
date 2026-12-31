import { attempt } from '@taperpaint/core/asyncResult';
import { TILE_SIZE } from '@taperpaint/core/brush';
import type { Point } from '@taperpaint/core/camera';
import {
  defineDocumentEdit,
  editedLayer,
  type DocumentEditContext,
  type DocumentEditResult
} from '@taperpaint/core/composition/documentEdit';
import type { DocumentNode, LayerContent, PsdOrigin, RasterInfo, TileChange } from '@taperpaint/core/document';
import {
  coverageTile,
  effectiveCoverage,
  MASK_TILE_PIXELS,
  maskCoverage,
  maskPixels,
  packMaskTile,
  type LayerMask
} from '@taperpaint/core/layerMask';
import { movePsdText } from '@taperpaint/core/psdText';
import { carriedNodes, tilesArea } from '@taperpaint/core/carriedLayers';
import { cornersOf, type SmartObject } from '@taperpaint/core/smartObject';
import { replacedTiles, smartObjectTiles } from '@taperpaint/core/smartObjectPixels';
import { captureSelection, editSelection } from '@taperpaint/core/selection';
import {
  invertSelection,
  isSelected,
  tileCoverage,
  translateSelection,
  type SelectionMask
} from '@taperpaint/core/selectionMask';
import {
  TILE_BYTES,
  packTile,
  packTileCopy,
  tileCoordinates,
  tileHasAlpha,
  unpackTile,
  type TileData
} from '@taperpaint/core/tilePixels';
import { transformShape, type ShapeMatrix, type VectorShape } from '@taperpaint/core/vectorShapes';
import { redrawnTiles } from '@taperpaint/core/vectorTiles';
import { z } from 'zod';
import { invertProjective, type Projective } from '@taperpaint/core/resample/projective';
import { placeRaster } from '@taperpaint/core/resample/transformPlacement';
import { transformRaster, workYield, type TransformBounds, type TransformRaster } from '@taperpaint/core/resample/transformRaster';
import { maxWarpCells, warpNumbers, type Warp } from '@taperpaint/core/resample/warp';
import { carriedShapes } from '../shapes/vectorEdit';
import { checkReach, movedLayers, placedAt, resultBudget, shiftedTiles, stagedBeyondBudget } from './movedLayers';

/**
 * The engine half of the transform: moves, scales, rotates, flips, distorts in perspective and warps the pixels of the
 * selection, taken in proportion to its coverage, or of the whole active layer without one, as one undo step. The
 * selection moves with its pixels. `begin` captures the pixels, lifts them off the layer as floating pixels that the
 * renderer draws each frame, and replies with their bounds. Updates may prepare transformed tiles while the handles
 * are idle. Only `end` applies them to the document, and `cancel` discards the work. The result
 * `stamp` applies the pixels where they are and goes on with a copy of them: what was lifted stays in its layer, and
 * each later placement, stamped or ended, becomes a new layer above. Every copy is resampled from the lifted pixels, so
 * that stamping again and again loses nothing, and every stamp is an undo step of its own.
 *
 * The result is resampled bicubically in premultiplied color, or takes the nearest pixel for pixel art. Runs in the engine's realm.
 *
 * The shapes of a vector layer are what moves, scales and turns in the end: the floating pixels stand for them until
 * then, and the layer is drawn anew from where the shapes went. They cannot be distorted or warped.
 *
 * The pixels of a smart object are drawn anew from its picture wherever the transform puts it, distorted as well, so that
 * none are lost however often it is transformed. It cannot be warped.
 *
 * A mask linked to its layer goes with the whole layer, whether the pixels or the mask are the paint target: the floating
 * pixels carry it, and the end moves both in the one undo step. A mask that is not linked stays where it is, as either
 * does while selected pixels move, and cannot be moved by itself yet. A stamped copy is a layer without a mask, of the
 * pixels as the linked mask showed them.
 *
 * With `layers`, layers and folders of any size are taken up as they are, whatever is selected, and shown where they go
 * without reading or lifting their pixels. They move by whole pixels only, and the end puts all of them there in one
 * undo step, each with the mask linked to it. Some `shapes` of another layer may go with them.
 */
export const transformEdit = defineDocumentEdit({
  id: 'transform',
  modal: 'transform',
  parse: (input: unknown) => transformCommandSchema.parse(input),
  async run(context, command) {
    const held = context.state.get() as TransformSession | CarrySession | undefined;
    if (command.phase === 'begin' && command.layers) {
      return takeUp(context, command.layers, command.shapes);
    }

    if (command.phase !== 'begin' && held && 'carried' in held) {
      return carry(context, held, command);
    }

    const session = held as TransformSession | undefined;
    if (command.phase === 'begin') {
      const started = await begin(context);
      context.state.set(started);
      const { layerId, bounds, shown, shapes, smartObject } = started;
      context.floating.show({
        layerId, bounds, tiles: (shown ?? started).tiles, matrix: identity, interpolation: started.interpolation,
        ...(shown && { masked: true })
      });
      return { changes: [], reply: { bounds: smartObject ? pictureBounds(smartObject.source) : bounds, ...(shapes && { shapes: true }), ...(smartObject && { smartObject: true }) } };
    }

    if (!session) {
      throw new Error('Start a transform first.');
    }

    if (command.phase === 'update') {
      if (!invertProjective(command.matrix)) {
        throw new Error('The transform is too thin to draw.');
      }

      if (session.shapes && (command.warp || !isAffine(command.matrix))) {
        throw new Error(`${session.copyInfo.strokes ? 'Strokes' : 'Shapes'} cannot be distorted or warped. Turn them into pixels first.`);
      }

      if (session.smartObject && command.warp) {
        throw new Error('A smart object cannot be warped. Turn it into pixels first.');
      }

      session.preparation?.cancel();
      session.preparation = undefined;
      session.matrix = command.matrix;
      session.warp = command.warp;
      session.interpolation = command.interpolation;
      const current = context.floating.move(
        command.matrix,
        command.interpolation,
        command.warp && warpNumbers(command.warp)
      );
      // Strokes are painted by the renderer, which nothing but the command under way may use.
      if (current && !unchanged(session) && !session.copyInfo.strokes) {
        const snapshot = { ...session };
        session.preparation = prepareTransform(context, (check) => materialize(context, sourceLayer(context, snapshot), snapshot, check), current);
      }
      return { changes: [] };
    }

    if (command.phase === 'stamp') {
      // The selection moves with the pixels only as the transform ends: it still says what was lifted.
      const { selection: _selection, ...placed }: DocumentEditResult = unchanged(session)
        ? { changes: [] }
        : await place(context, session);
      session.preparation?.cancel();
      const next: TransformSession = {
        ...session,
        layerId: placed.layer?.id ?? session.layerId,
        stamped: { matrix: session.matrix, warp: session.warp },
        preparation: undefined
      };
      context.state.set(next);
      const { layerId, bounds, matrix, warp, interpolation } = next;
      context.floating.show({
        layerId, bounds, tiles: (next.shown ?? next).tiles, matrix, interpolation, copy: true, ...(warp && { warp: warpNumbers(warp) })
      });
      return placed;
    }

    context.state.set(undefined);
    if (command.phase === 'cancel') {
      session.preparation?.cancel();
      await context.floating.clear();
      session.smartObject?.release();
      return { changes: [] };
    }

    await context.floating.clear();
    try {
      return unchanged(session) ? { changes: [], noopReason: 'The transform did not move any pixels.' } : await place(context, session);
    } finally {
      session.smartObject?.release();
    }
  }
});

/** A transform command; see {@link transformEdit}. */
export type TransformCommand = z.infer<typeof transformCommandSchema>;

export type { TransformBounds };

const point = z.object({ x: z.number().finite(), y: z.number().finite() });
const transformCommandSchema = z.discriminatedUnion('phase', [
  /** Captures the pixels of the selection, or of the whole active layer without one; or takes up whole `layers`. */
  z.object({
    phase: z.literal('begin'),
    layers: z.array(z.string()).min(1).optional(),
    /** Shapes that go with these layers, of one that does not. */
    shapes: z.object({ layerId: z.string(), ids: z.array(z.string()).min(1) }).optional()
  }),
  z.object({
    phase: z.literal('update'),
    /** `smooth` resamples bicubically; `pixels` takes the nearest pixel, keeping hard edges for pixel art. */
    interpolation: z.enum(['smooth', 'pixels']).default('smooth'),
    /** Where the pixels go, as a projective transform of document points; see `Projective`. */
    matrix: z.tuple([
      z.number(),
      z.number(),
      z.number(),
      z.number(),
      z.number(),
      z.number(),
      z.number(),
      z.number(),
      z.number()
    ]),
    /** A warp that bends the pixels instead of `matrix`; see `Warp`. */
    warp: z
      .array(point)
      .refine((points) => warpLengths.includes(points.length), 'A warp has (3n + 1)² control points for n = 1 to 4.')
      .optional()
  }),
  /** Applies the pixels where they are and goes on with a copy of them; see {@link transformEdit}. */
  z.object({ phase: z.literal('stamp') }),
  z.object({ phase: z.literal('end') }),
  z.object({ phase: z.literal('cancel') })
]);

/** Numbers of control points of the warps with 1 to {@link maxWarpCells} patches per side. */
const warpLengths = Array.from({ length: maxWarpCells }, (_, index) => (3 * (index + 1) + 1) ** 2);

/** What a transform started from. */
type TransformSession = TransformRaster & {
  /** The layer the pixels show in: their own, or once they are a copy the last layer a copy was stamped to. */
  layerId: string;
  /** What a copy's layer takes from the layer the pixels come from. */
  copyInfo: Omit<RasterInfo, 'id'>;
  /** The placement last stamped, which leaves the pixels being a copy; absent while they are the layer's own. */
  stamped?: Pick<TransformSession, 'matrix' | 'warp'>;
  /** The layer's tiles when the transform began; the source of every change's `before`. */
  original: ReadonlyMap<string, TileData>;
  /** The shapes the pixels are drawn from, for a vector layer. */
  shapes?: readonly VectorShape[];
  /** What a smart object shows and where, with its picture decoded once it is needed. */
  smartObject?: { source: SmartObject; bitmap: () => Promise<ImageBitmap>; release: () => void };
  /** What the pixels say, for a type layer of a Photoshop document, which goes along with them. */
  text?: PsdOrigin['text'];
  /** The latest transform and resampling, which `end` draws into the layer; a warp replaces the matrix. */
  matrix: Projective;
  warp?: Warp;
  interpolation: 'smooth' | 'pixels';
  /** The selection whose pixels are transformed; the whole layer's without it. */
  selection?: SelectionMask;
  /** The layer's linked mask, which moves with its pixels, its tiles as the document has them and loaded. */
  mask?: { id: string; outside: number; original: ReadonlyMap<string, TileData>; tiles: Map<string, Uint8Array> };
  /** The pixels as that mask shows them, while it is enabled: what floats, and what a copy is made of. */
  shown?: TransformRaster;
  preparation?: ReturnType<typeof prepareTransform>;
};

/** Whole layers in the hand, how far they are from their place, and their new pixels once these were made ahead of time. */
type CarrySession = {
  carried: readonly string[]; by: Point; preparation?: ReturnType<typeof prepareTransform>;
  /** The shapes that go with them, and the tiles in which their layer shows otherwise meanwhile. */
  shapes?: CarriedShapes & { keys?: readonly string[] };
};
type CarriedShapes = Parameters<typeof carriedShapes>[1];

/** Takes up whole layers. Nothing of them is read before they are put down. */
function takeUp(context: DocumentEditContext, layers: readonly string[], shapes?: CarriedShapes): DocumentEditResult {
  const area = tilesArea(carriedNodes(context.nodes, layers).flatMap((node) => (node.kind === 'group' ? [] : [node.tiles])));
  if (!area) {
    throw new Error('There is nothing on this layer to move.');
  }

  context.carried.show(layers);
  context.state.set({ carried: layers, by: { x: 0, y: 0 }, ...(shapes && { shapes }) } satisfies CarrySession);
  const { minX: left, minY: top, maxX: right, maxY: bottom } = area;
  return { changes: [], reply: { bounds: { left, top, right, bottom } satisfies TransformBounds } };
}

async function carry(
  context: DocumentEditContext, session: CarrySession, command: Exclude<TransformCommand, { phase: 'begin' }>
): Promise<DocumentEditResult> {
  if (command.phase === 'stamp') {
    throw new Error('Whole layers leave no copies as they move.');
  }

  if (command.phase === 'update') {
    const by = integerOffset(command);
    if (!by) {
      throw new Error('Whole layers move by whole pixels only.');
    }

    session.preparation?.cancel();
    const current = context.carried.move(by);
    const nodes = carriedNodes(context.nodes, session.carried);
    // Strokes are painted by the renderer, which nothing but the command under way may use.
    const strokes = nodes.some((node) => node.kind !== 'group' && node.strokes);
    const shapes = session.shapes && { ...session.shapes, keys: await carriedShapes(context, session.shapes).show(by, session.shapes.keys) };
    context.state.set({
      carried: session.carried, by, ...(shapes && { shapes }),
      ...((by.x || by.y) && !strokes && {
        preparation: prepareTransform(context, (check) => {
          // What does not fit in memory goes to storage as they are put down.
          const retain = resultBudget(new Map());
          return movedLayers(context, nodes, by, { stage: async (pixels) => retain(pixels), check });
        }, current)
      })
    } satisfies CarrySession);
    return { changes: [] };
  }

  context.state.set(undefined);
  context.preview.clear();
  await context.carried.clear();
  const { by, preparation, shapes } = session;
  if (command.phase === 'cancel' || (!by.x && !by.y)) {
    preparation?.cancel();
    return command.phase === 'cancel' ? { changes: [] } : { changes: [], noopReason: 'The layers are where they were.' };
  }

  const moved = (await preparation?.take(context.revision)) ??
    (await movedLayers(context, carriedNodes(context.nodes, session.carried), by, { stage: stagedBeyondBudget(context) }));
  if (!shapes) {
    return moved;
  }

  const placed = await carriedShapes(context, shapes).put(by);
  return { ...moved, changes: [...moved.changes, ...placed.changes], content: [...contentsOf(moved), placed.content] };
}

function contentsOf({ content }: DocumentEditResult): readonly LayerContent[] {
  return !content ? [] : 'layerId' in content ? [content] : content;
}

/** Captures the pixels of the selection, or the whole active layer, and their bounds. */
async function begin(context: DocumentEditContext): Promise<TransformSession> {
  const selection = isSelected(context.selection) ? context.selection : undefined;
  const linked = !selection && context.active?.mask?.linked ? context.active.mask : undefined;
  if (context.mask && !linked) {
    throw new Error(
      selection
        ? 'Selected parts of a mask cannot move yet. Tap the layer’s pixels to move those.'
        : 'This mask is not linked to its layer and cannot move by itself yet. Link it to move both.'
    );
  }

  const whole = !selection && (context.active?.shapes || context.active?.smartObject) && !context.mask;
  const layer = linked || whole ? context.active! : editedLayer(context);
  if (layer.adjustment) {
    throw new Error('An adjustment has no pixels to move. Choose the layer it recolors.');
  }

  if (!layer.visible) {
    throw new Error('Show the active layer before transforming it.');
  }

  const source =
    selection && selection.tiles.size
      ? (await captureSelection(layer, selection, { read: context.readTile, write: async (pixels) => pixels })).tiles
      : layer.tiles;
  const tiles = new Map<string, Uint8Array>();
  const pause = workYield();
  for (const [key, data] of source) {
    tiles.set(key, data instanceof Uint8Array ? data : packTile(await context.readTile(data)));
    await pause();
  }

  const raster = await transformRaster(tiles, 4);
  if (!raster) {
    throw new Error(selection ? 'The selection contains no pixels on the active layer.' : 'The active layer is empty.');
  }

  const mask = linked && (await capturedMask(context, linked));
  return {
    layerId: layer.id,
    copyInfo: {
      name: `${layer.name} copy`,
      visible: true,
      opacity: layer.opacity,
      blend: layer.blend,
      ...(layer.fill !== undefined && { fill: layer.fill }),
      ...(layer.clipping && { clipping: true }),
      ...(layer.clipsApart && { clipsApart: true }),
      ...(layer.alphaFills && { alphaFills: true }),
      ...(layer.effects && { effects: layer.effects }),
      ...(layer.shapeLook && { shapeLook: layer.shapeLook }),
      ...(layer.strokes && { strokes: true })
    },
    original: new Map(layer.tiles),
    ...(layer.shapes && { shapes: layer.shapes }),
    ...(layer.smartObject && { smartObject: openPicture(context, layer.smartObject) }),
    ...(!selection && layer.psd?.content === 'text' && layer.psd.text && { text: layer.psd.text }),
    ...raster,
    matrix: identity,
    interpolation: 'smooth',
    ...(selection ? { selection } : {}),
    ...(mask && { mask, ...(linked.enabled && { shown: await maskedRaster(raster, linked, mask.tiles) }) })
  };
}

/** The picture of a smart object, read and decoded the first time it is asked for. */
function openPicture(context: DocumentEditContext, source: SmartObject): NonNullable<TransformSession['smartObject']> {
  let decoded: Promise<ImageBitmap> | undefined;
  return {
    source,
    bitmap: () => (decoded ??= context.openPicture!(source)),
    release: () => void decoded?.then((bitmap) => bitmap.close(), () => undefined)
  };
}

/** The tiles of a linked `mask`, loaded. */
async function capturedMask(context: DocumentEditContext, mask: LayerMask): Promise<NonNullable<TransformSession['mask']>> {
  const tiles = new Map<string, Uint8Array>();
  const pause = workYield();
  for (const key of mask.tiles.keys()) {
    tiles.set(key, packMaskTile(await context.readCoverage(mask, key)));
    await pause();
  }

  return { id: mask.id, outside: mask.outside, original: new Map(mask.tiles), tiles };
}

/** `raster` as `mask`, of the loaded `tiles`, shows it. It takes the same room, which a warp bends. */
async function maskedRaster(
  raster: TransformRaster,
  { outside, inverted }: Pick<LayerMask, 'outside' | 'inverted'>,
  tiles: ReadonlyMap<string, Uint8Array>
): Promise<TransformRaster> {
  const shown = new Map<string, Uint8Array>();
  const pause = workYield();
  for (const [key, pixels] of raster.tiles) {
    const coverage = tiles.get(key);
    if (coverage) {
      shown.set(key, packTile(maskPixels(unpackTile(pixels), maskCoverage(coverage, outside), inverted)));
    } else if (effectiveCoverage(outside, inverted) === 255) {
      shown.set(key, pixels);
    } else if (effectiveCoverage(outside, inverted) > 0) {
      shown.set(key, packTile(maskPixels(unpackTile(pixels), maskCoverage(undefined, outside), inverted)));
    }

    await pause();
  }

  const drawn = await transformRaster(shown, 4);
  return { tiles: shown, areas: drawn?.areas ?? [], bounds: raster.bounds, channels: 4 };
}

/** Whether the pixels lie where they were lifted, or a copy where it was last stamped. */
function unchanged({ matrix, warp, stamped }: TransformSession) {
  return warp === stamped?.warp && matrix.every((value, index) => value === (stamped?.matrix ?? identity)[index]);
}

/**
 * The pixels where they are now, as changes of their own layer, or for a copy those of a new layer above, which takes
 * the prepared result if it is still current.
 */
async function place(context: DocumentEditContext, session: TransformSession): Promise<DocumentEditResult> {
  const layer = sourceLayer(context, session);
  const placed: DocumentEditResult =
    (await session.preparation?.take(context.revision)) ?? (await materialize(context, layer, session));
  if (!session.stamped || !placed.changes.length) {
    return placed;
  }

  const id = context.allocateId!();
  const { content, ...pixels } = placed;
  return {
    ...pixels,
    changes: placed.changes.map((change) => ({ ...change, layerId: id })),
    layer: {
      id, ...session.copyInfo,
      ...(content && 'shapes' in content && { shapes: content.shapes }),
      ...(content && 'smartObject' in content && { smartObject: content.smartObject })
    }
  };
}

function sourceLayer(context: DocumentEditContext, session: TransformSession) {
  const layer = context.layers.find((candidate) => candidate.id === session.layerId);
  if (!layer) {
    throw new Error('The transformed layer was deleted.');
  }
  return layer;
}

/** Whether `matrix` keeps parallel lines parallel. */
function isAffine([, , , , , , g, h, i]: Projective) {
  return !g && !h && i !== 0;
}

/** Only a whole-pixel move can bypass the resampling pass without changing the result. */
function integerOffset({ matrix, warp }: { matrix: Projective; warp?: unknown }): Point | undefined {
  const [a, b, x, d, e, y, g, h, i] = matrix;
  if (
    !warp &&
    a === 1 &&
    !b &&
    !d &&
    e === 1 &&
    !g &&
    !h &&
    i === 1 &&
    Number.isSafeInteger(x) &&
    Number.isSafeInteger(y)
  ) {
    return { x, y };
  }
}

/**
 * The pixels of the selection moved by whole ones. A selected portion uses cut/paste so it composites feathered edges
 * over the remaining pixels without interpolation.
 */
async function translated(
  context: DocumentEditContext,
  current: ReturnType<typeof sourceLayer>,
  session: TransformSession,
  offset: Point,
  check?: () => void
): Promise<TileChange[]> {
  const { layerId, tiles, original, selection } = session;
  const retain = resultBudget(original);
  checkReach(tiles.keys(), offset);
  if (!selection?.tiles.size) {
    // What the drawing has of a tile serves for one moved whole. A copy has only what was lifted.
    const own = new Map([...tiles].map(([key, pixels]) => [key, original.get(key) ?? pixels]));
    const lifted = new Map([...own].map(([key, tile]) => [tile, tiles.get(key)!]));
    return shiftedTiles(context, { layerId, original, tiles: own }, offset, { stage: async (pixels) => retain(pixels), lifted, check });
  }

  const layer = { ...current, tiles: new Map(original) };
  return editSelection({
    selection: { mask: selection, tiles },
    source: layer,
    destination: layer,
    offset,
    storage: {
      read(data) {
        check?.();
        return context.readTile(data);
      },
      write: async (pixels) => retain(pixels)
    }
  });
}

/** The whole layer moved by whole pixels, from the pixels that were lifted off it. */
function translatedLayer(context: DocumentEditContext, session: TransformSession, offset: Point, check?: () => void) {
  const { layerId, tiles, original, mask } = session;
  const node = context.nodes.find(({ id }) => id === layerId) as Exclude<DocumentNode, { kind: 'group' }>;
  // Tiles that turned out to have nothing in them were not lifted and stay where they are.
  const own = new Map([...tiles.keys()].map((key) => [key, original.get(key)!]));
  const lifted = new Map([
    ...[...own].map(([key, tile]) => [tile, tiles.get(key)!] as const),
    ...[...(mask?.original ?? [])].map(([key, tile]) => [tile, mask!.tiles.get(key)!] as const)
  ]);
  const retain = resultBudget(original);
  return movedLayers(context, [{ ...node, tiles: own }], offset, { stage: async (pixels) => retain(pixels), lifted, check });
}

/**
 * Wait out the stream of handle moves, then compute into private tiles. No edit is published until
 * end takes the matching result. A new placement can interrupt at a yield or the next GPU readback.
 */
function prepareTransform(
  context: DocumentEditContext, work: (check: () => void) => Promise<DocumentEditResult>, current: () => boolean
) {
  let canceled = false;
  const check = () => {
    if (canceled || !current()) {
      throw new Error('Transform preview superseded.');
    }
  };
  const prepare = () => attempt(() => work(check));
  let pending: ReturnType<typeof prepare> | undefined;
  const timer = setTimeout(() => {
    if (current()) {
      pending = prepare();
    }
  }, 80);

  return {
    cancel() {
      clearTimeout(timer);
      canceled = true;
      pending = undefined;
    },
    async take(revision: number) {
      clearTimeout(timer);
      if (revision !== context.revision || !current()) {
        canceled = true;
        return undefined;
      }

      const result = await pending;
      // A failed speculative pass must not prevent a regular apply, e.g. after renderer recovery.
      return result?.ok && current() ? result.value : undefined;
    }
  };
}

/** Materializes pixels and selection together so the runtime can commit a single undo step. */
async function materialize(
  context: DocumentEditContext,
  layer: ReturnType<typeof sourceLayer>,
  session: TransformSession,
  check?: () => void
): Promise<DocumentEditResult> {
  const offset = integerOffset(session);
  if (offset && !session.stamped && !session.selection) {
    return translatedLayer(context, session, offset, check);
  }

  if (session.shapes) {
    return placedShapes(context, session, session.shapes, check);
  }

  // A copy goes to an empty layer, where nothing was lifted from and nothing is selected.
  const copy = session.stamped && {
    ...session, ...session.shown, original: new Map<string, TileData>(), selection: undefined
  };
  // A copy shows what the linked mask leaves of its picture, which no picture file has.
  const smart = copy && session.shown ? undefined : session.smartObject;
  const drawn = offset
    ? await translated(context, layer, copy ?? session, offset, check)
    : smart
      ? await redrawnPicture(context, copy ?? session, smart, check)
      : await transformed(context, copy ?? session, check);
  const changes = copy ? drawn.filter(({ after }) => after) : drawn;
  const moved = !copy && session.mask ? await resampledMask(context, session, session.mask, check) : [];
  check?.();

  if (session.selection) {
    const selection = offset
      ? translateSelection(session.selection, offset)
      : await transformedSelection(context, session, session.selection, check);
    return { changes, selection };
  }

  // Text that was bent is a picture from then on.
  const content: Pick<DocumentEditResult, 'content'> = smart
    ? { content: { layerId: session.layerId, smartObject: placedAt(smart.source, session.matrix) } }
    : session.text && !copy && !session.warp && isAffine(session.matrix)
    ? { content: { layerId: session.layerId, text: movePsdText(session.text, shapeMatrix(session.matrix)) } }
    : {};
  if (context.floating.prepareOverview && !copy && changes.length >= 16) {
    const overview = await context.floating.prepareOverview(session.layerId, changes, check);
    return { changes: [...changes, ...moved], ...(overview && { overviews: [overview] }), ...content };
  }

  return { changes: [...changes, ...moved], ...content };
}

/**
 * The rectangle around the whole picture of a smart object, transparent margins included. Its pixels lie on whole
 * places, and a box around those would be off by as much as the picture is made larger again.
 */
function pictureBounds(source: SmartObject): TransformBounds {
  const corners = cornersOf(source);
  const xs = corners.filter((_, index) => index % 2 === 0);
  const ys = corners.filter((_, index) => index % 2 === 1);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}

/** The picture of a smart object drawn where the transform puts it, as changes of its layer. */
async function redrawnPicture(
  context: DocumentEditContext, { layerId, original, matrix, interpolation }: TransformSession,
  { source, bitmap }: NonNullable<TransformSession['smartObject']>, check?: () => void
): Promise<TileChange[]> {
  const picture = await bitmap();
  check?.();
  const { resampleTiles } = context.floating;
  return replacedTiles(layerId, original, await smartObjectTiles(picture, placedAt(source, matrix), { interpolation, resampleTiles, check }));
}

/** An affine `matrix` as shapes have it. */
function shapeMatrix([a, c, e, b, d, f, , , w]: Projective): ShapeMatrix {
  return [a / w, b / w, c / w, d / w, e / w, f / w];
}

/** The shapes of a vector layer where the transform puts them, or for a copy those of a new layer, drawn there. */
async function placedShapes(
  context: DocumentEditContext, session: TransformSession, shapes: readonly VectorShape[], check?: () => void
): Promise<DocumentEditResult> {
  const { layerId, matrix, original, stamped } = session;
  const placement = shapeMatrix(matrix);
  const placed = shapes.map((shape) => transformShape(shape, placement));
  const retain = resultBudget(original);
  const changes: TileChange[] = [];
  const before = stamped ? [] : shapes;
  const pause = workYield(check);
  const drawn = session.copyInfo.strokes
    ? stamped
      ? await context.paintStrokes!({ shapes: before, tiles: new Map() }, placed)
      : await context.placeStrokes!({ shapes, tiles: original }, placed, new Set(shapes.map(({ id }) => id)), placement)
    : { shapes: placed, tiles: redrawnTiles(before, placed, session.copyInfo.shapeLook?.hard) };
  for (const [key, draw] of drawn.tiles) {
    const after = typeof draw === 'function' ? draw() : draw;
    const tile = stamped ? undefined : original.get(key);
    if (after || tile) {
      changes.push({ layerId, key, before: tile, after: after instanceof Uint8Array ? retain(after) : after });
    }

    await pause();
  }

  const moved = !stamped && session.mask ? await resampledMask(context, session, session.mask, check) : [];
  check?.();
  return { changes: [...changes, ...moved], content: { layerId, shapes: drawn.shapes } };
}

/**
 * The linked mask where its pixels went, as changes of its tiles. Its coverage is resampled as the difference from
 * `outside`, which it has everywhere else and keeps: what hides more and what shows more, each a plane that is empty
 * there. A warp bends the part over the layer's pixels; beyond them there was nothing to cover.
 */
async function resampledMask(
  context: DocumentEditContext,
  session: TransformSession,
  { id, outside, original, tiles }: NonNullable<TransformSession['mask']>,
  check?: () => void
): Promise<TileChange[]> {
  const placed = new Map<string, Float32Array>();
  for (const sign of [1, -1]) {
    const plane = new Map<string, Uint8Array>();
    for (const [key, tile] of tiles) {
      plane.set(key, maskCoverage(tile, outside).map((value) => Math.max(0, sign * (value - outside))));
    }

    const raster = await transformRaster(plane, 1, check);
    if (!raster) {
      continue;
    }

    if (session.warp) {
      raster.bent = session.bounds;
    }

    await resampledCoverage(context, session, raster, check, (key, part) => {
      const sum = placed.get(key) ?? new Float32Array(MASK_TILE_PIXELS);
      part.forEach((value, index) => { sum[index]! += sign * value; });
      placed.set(key, sum);
    });
  }

  const after = new Map<string, TileData>();
  for (const [key, difference] of placed) {
    const tile = coverageTile(
      Uint8Array.from(difference, (value) => Math.min(255, Math.max(0, outside + value))),
      outside
    );
    if (tile) {
      after.set(key, tile);
    }
  }

  return [...new Set([...original.keys(), ...after.keys()])].map((key) => ({
    layerId: id, key, before: original.get(key), after: after.get(key)
  }));
}

/** Cut the source and resample only affected destination tiles, packing each before the next allocation. */
async function transformed(context: DocumentEditContext, session: TransformSession, check?: () => void) {
  const placement = await placeRaster(session, session, check);
  const retain = resultBudget(session.original);
  const keys = new Set([...session.tiles.keys(), ...placement.targets.keys()]);
  const changes: TileChange[] = [];

  // Areas with retained background need a single source-over blend before rounding. Keep these on the CPU.
  const resample = gpuSampler(context, session, placement.targets.size);
  if (resample) {
    const targets = new Map(placement.targets);
    if (session.selection) {
      for (const key of targets.keys()) {
        if (
          session.original.has(key) &&
          (!session.tiles.has(key) || tileCoverage(session.selection, ...tileCoordinates(key)).kind !== 'inside')
        ) {
          targets.delete(key);
        }
      }
    }

    if (targets.size) {
      await resample(session, placement.mapping, targets, (key, pixels) => {
        check?.();
        keys.delete(key);
        const after = tileHasAlpha(pixels) ? retain(packTileCopy(pixels)) : undefined;
        if (after || session.tiles.has(key)) {
          changes.push({ layerId: session.layerId, key, before: session.original.get(key), after });
        }
      });
    }
  }

  const pause = workYield(check);
  for (const key of keys) {
    const before = session.original.get(key);
    const lifted = session.tiles.get(key);
    const result = new Uint8Array(TILE_BYTES);
    if (before && session.selection) {
      const [tx, ty] = tileCoordinates(key);
      const coverage = tileCoverage(session.selection, tx, ty);
      if (!lifted || coverage.kind !== 'inside') {
        result.set(await context.readTile(before));
      }

      if (lifted && coverage.kind === 'partial') {
        const pixels = unpackTile(lifted);
        for (let i = 0; i < result.length; i += 4) {
          if (pixels[i + 3]) {
            const kept = 255 - coverage.coverage[i / 4]!;
            for (let c = 0; c < 4; c++) {
              result[i + c] = Math.round((result[i + c]! * kept) / 255);
            }
          }
        }
      }
    }

    if ((await placement.draw(key, result)) || lifted) {
      changes.push({
        layerId: session.layerId,
        key,
        before,
        after: tileHasAlpha(result) ? retain(packTile(result)) : undefined
      });
    }

    await pause();
  }

  return changes;
}

/**
 * Resample coverage directly, including selected tiles without paint. For an inverted selection transform
 * its finite holes so the infinite background stays implicit. Warp coordinates refer to the lifted bounds.
 */
async function transformedSelection(
  context: DocumentEditContext,
  session: TransformSession,
  selection: SelectionMask,
  check?: () => void
): Promise<SelectionMask> {
  const finite = selection.outside ? invertSelection(selection) : selection;
  const raster = await transformRaster(new Map(finite.tiles), 1, check);
  if (!raster) {
    return selection;
  }

  if (session.warp) {
    raster.bounds = session.bounds;
  }

  const tiles = new Map<string, Uint8Array>();
  await resampledCoverage(context, session, raster, check, (key, coverage) => tiles.set(key, coverage));
  const moved = { outside: 0 as const, tiles };
  return selection.outside ? invertSelection(moved) : moved;
}

/** Resamples one channel of coverage where the transform puts it, tile by tile, leaving out tiles without any. */
async function resampledCoverage(
  context: DocumentEditContext,
  session: TransformSession,
  raster: TransformRaster,
  check: (() => void) | undefined,
  receive: (key: string, coverage: Uint8Array) => void
) {
  const placement = await placeRaster(raster, session, check);
  const retain = resultBudget(raster.tiles);
  const pause = workYield(check);
  // The GPU samples nothing beyond what a warp bends, which would fade the coverage at that edge.
  const resample = raster.bent ? undefined : gpuSampler(context, session, placement.targets.size);
  const applied =
    resample &&
    (await resample(raster, placement.mapping, placement.targets, (key, pixels) => {
      check?.();
      const coverage = new Uint8Array(TILE_SIZE * TILE_SIZE);
      for (let i = 0; i < coverage.length; i++) {
        coverage[i] = pixels[i * 4]!;
      }
      if (coverage.some((value) => value !== 0)) {
        receive(key, retain(coverage));
      }
    }));
  if (!applied) {
    for (const key of placement.targets.keys()) {
      const tile = new Uint8Array(TILE_SIZE * TILE_SIZE);
      if (await placement.draw(key, tile)) {
        receive(key, retain(tile));
      }

      await pause();
    }
  }
}

/** Small marks are cheaper on the CPU. Larger smooth placements amortize GPU upload and readback. */
function gpuSampler(context: DocumentEditContext, session: TransformSession, count: number) {
  return count >= 16 && session.interpolation === 'smooth' ? context.floating.resampleTiles : undefined;
}

/** The transform that changes nothing. */
const identity: Projective = [1, 0, 0, 0, 1, 0, 0, 0, 1];
