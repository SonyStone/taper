import { blendModes, isBasicBlend } from '@taperpaint/gpu/blendModes';
import type { RendererToolState } from '@taperpaint/abr-paint/gpu/toolState';
import { z } from 'zod';
import { adjustmentSettingsSchema } from './adjustments';
import { layerEffectSchema } from './layerEffects';
import { TILE_SIZE } from './brush';
import type { Camera } from './camera';
import { checkFrames, layerFrameSchema, MAX_FRAMES } from './frame';
import {
  checkMasks,
  MAX_DOCUMENT_BYTES,
  MAX_DOCUMENT_TILES,
  MAX_LAYERS,
  TILE_BYTES,
  type DocumentHistory,
  type DocumentNode,
  type Layer,
  type LayerGroup,
  type PsdDocumentIdentity,
  type OpenContents,
  type PsdSource
} from './document';
import { coverageTile, unpackMaskTile, type LayerMask } from './layerMask';
import { blendsWithClipped, clipBases, MAX_FOLDERS, orderLayerTree } from './layerTree';
import { packTile, unpackTile, type TileData, type TileReference } from './tilePixels';
import type { BrushImage } from './brushImages';
import { pieceCount, type PictureFile, type SmartContents } from './smartObject';
import { psdTextSchema } from './psdText';
import { hasArt, hasDashes, hasGradient, hasOwnFinish, hasOwnFont, hasOwnWidths, isMixedText, isSpacedText, isTextOnLine, hasSoftEdges, vectorShapesSchema } from './vectorShapes';

/**
 * Versioned on-disk format. Tile pixels remain premultiplied; no lossy image conversion occurs. Versions 1 and 2 are
 * portable JSON with the pixels inline, version 3 a checkpoint whose pixels are stored tile versions; all three hold a
 * flat list of raster layers, which open at the root. Version 4 holds the layer tree: every entry of `layers` is a
 * node marked by `kind`, a raster with its tiles or a folder without, in canonical order (see `layerTree`); its pixels
 * are inline or stored versions. A folder's opacity and blend mode are its own (see `LayerGroup`); builds before
 * isolated folders refuse a folder with others than full opacity and Pass Through.
 *
 * Version 5 has the same shape; in it a clipped layer whose clipping base is a folder clips to that folder, while in
 * version 4 it shows unclipped, as before folders could be clipping bases. `snapshotDocument` writes version 5 only
 * for a drawing with such a layer, so builds that would show it unclipped refuse it, and every other drawing stays
 * version 4.
 *
 * Version 6 adds masks: a node may carry `mask`, its properties and its coverage tiles as a list, like a raster's
 * pixels (see `LayerMask`), and `activeMask` says the active node's mask is the paint target. It has the meaning of
 * version 5 otherwise. `snapshotDocument` writes it only for a drawing with a mask, so a build before masks refuses
 * such a drawing rather than open it without them, which would show what they hide.
 *
 * Version 7 has the shape of version 6 with all of `blendModes`, Fill, `clipsApart`, `alphaFills`, adjustments, layer effects, and
 * what an opened Photoshop document keeps: each node's `psd` and `psdSource`, whose pieces are saved as tiles are. In it a clipping base blends as
 * one with the layers clipped to it (see `blendsWithClipped`); before it each clipped layer blended by itself, so older
 * versions open with `clipsApart` set on every base. Written only for a drawing that looks different in older builds.
 *
 * Version 8 has the shape of version 7 with frames, a folder's `frame` (see `LayerFrame`), written only for a drawing
 * with one. Before it, frames were the data of a document feature and named rectangles over the whole drawing: such a
 * frame opens as one without layers that hides nothing, so the drawing shows as it did.
 *
 * Version 9 has the shape of version 8 with vector layers, a raster's `shapes`, written only for a drawing with one: an
 * older build would show it alike, but save it without them.
 *
 * Version 10 has the shape of version 9 with text among the shapes, written only for a drawing with some.
 *
 * Version 11 has the shape of version 10 with text in other fonts and weights (see `hasOwnFont`), written only for a
 * drawing with some.
 *
 * Version 12 has the shape of version 11 with text that looks different in places (see `isMixedText`), written only for
 * a drawing with some.
 *
 * Version 13 has the shape of version 12 with text whose letters are spaced (see `isSpacedText`), written only for a
 * drawing with some.
 *
 * Version 14 has the shape of version 13 with corners that are rounded or cut apart from their points, lines whose
 * ends or joins are not round, and shapes that let through (see `hasOwnFinish`), written only for a drawing with some.
 *
 * Version 15 has the shape of version 14 with lines whose width changes on their way (see `hasOwnWidths`), written only
 * for a drawing with some.
 *
 * Version 16 has the shape of version 15 with vector layers that show their pixels or have hard edges (see `ShapeLook`),
 * written only for a drawing with one.
 *
 * Version 17 has the shape of version 16 with shapes that are painted with gradients, written only for a drawing with some.
 *
 * Version 18 has the shape of version 17 with layers of strokes, a raster's `strokes`, and `brushImages`, the images of
 * their brushes, whose pieces are saved as tiles are. Written only for a drawing with such a layer.
 *
 * Version 19 has the shape of version 18 with lines made of dashes, written only for a drawing with some.
 *
 * Version 20 has the shape of version 19 with smart objects, a raster's `smartObject`, and `pictures`, the files they
 * show, whose pieces are saved as tiles are. Written only for a drawing with such a layer.
 *
 * Version 21 has the shape of version 20 with smart objects whose file is in `psdSource`, written only for a drawing
 * with one.
 *
 * Version 22 has the shape of version 21 with text that stands on lines, written only for a drawing with some.
 *
 * Version 23 has the shape of version 22 with smart objects that hold layers, the `contents` of a picture, whose tiles
 * and `psdSource` are saved as those of the drawing are, and with the contents that were `opened`, each in the one
 * before. Written only for a drawing with such.
 *
 * Version 24 has the shape of version 23 with lines made of a drawing (see `LineArt`), written only for a drawing with
 * some, in itself or in what smart objects hold.
 *
 * Version 25 has the shape of version 24 with shapes that have soft edges, written only for a drawing with some, in
 * itself or in what smart objects hold.
 */
export type SavedDocument = ReturnType<typeof snapshotDocument>;

/**
 * Copies metadata while sharing immutable committed tile snapshots. `nodes` is the layer tree, as `createDocument`'s
 * `nodes` has it; a flat list of raster layers is a tree without folders. `features` holds document feature data by
 * feature ID, including data of features this runtime does not have. Optional PSD identity survives subsequent
 * exports.
 */
export function snapshotDocument(
  nodes: readonly DocumentNode[],
  activeId: string,
  camera: Camera,
  features: Readonly<Record<string, unknown>> = {},
  linearBlending = true,
  psdIdentity?: PsdDocumentIdentity,
  maskTarget = false,
  psdSource?: PsdSource,
  brushImages: ReadonlyMap<string, BrushImage> = new Map(),
  pictures: ReadonlyMap<string, PictureFile> = new Map(),
  /** The contents that are open, the outermost first, each in a smart object of the one before; the rest is the drawing. */
  opened: readonly { open: OpenContents; contents: SmartContents }[] = []
) {
  const clipsToFolder = [...clipBases(nodes).values()].some((base) => base.kind === 'group');
  const masked = nodes.some((node) => node.mask);
  const bases = [...clipBases(nodes).values()];
  const blendsAnew =
    !!psdSource ||
    bases.some(blendsWithClipped) ||
    nodes.some(
      (node) =>
        (node.fill ?? 1) < 1 ||
        node.alphaFills ||
        node.effects?.length ||
        node.psd ||
        (node.kind !== 'group' && node.adjustment) ||
        (node.blend !== 'pass-through' && !isBasicBlend(blendModes.indexOf(node.blend)))
    );
  const framed = nodes.some((node) => node.kind === 'group' && node.frame);
  const drawn = nodes.some((node) => node.kind !== 'group' && node.shapes);
  const written = nodes.some((node) => node.kind !== 'group' && node.shapes?.some(({ geometry }) => geometry.kind === 'text'));
  const spaced = nodes.some((node) => node.kind !== 'group' && node.shapes?.some(isSpacedText));
  const mixed = nodes.some((node) => node.kind !== 'group' && node.shapes?.some(isMixedText));
  const lettered = nodes.some((node) => node.kind !== 'group' && node.shapes?.some(hasOwnFont));
  const finished = nodes.some((node) => node.kind !== 'group' && node.shapes?.some(hasOwnFinish));
  const tapered = nodes.some((node) => node.kind !== 'group' && node.shapes?.some(hasOwnWidths));
  const dashed = nodes.some((node) => node.kind !== 'group' && node.shapes?.some(hasDashes));
  const bent = nodes.some((node) => node.kind !== 'group' && node.shapes?.some(isTextOnLine));
  const looked = nodes.some((node) => node.kind !== 'group' && node.shapeLook);
  const brushed = nodes.some((node) => node.kind !== 'group' && node.strokes);
  const images = [...brushImages].map(([id, image]) => ({ id, ...image }));
  const smart = nodes.some((node) => node.kind !== 'group' && node.smartObject);
  const linked = nodes.some((node) => node.kind !== 'group' && node.smartObject?.linked);
  const files = [...pictures].map(([id, { contents, ...picture }]) => ({ id, ...picture, ...(contents && { contents: savedContents(contents) }) }));
  const layered = opened.length > 0 || files.some(({ contents }) => contents);
  const every = [nodes, ...opened.map(({ contents }) => contents.nodes), ...[...pictures.values()].map(({ contents }) => contents?.nodes ?? [])];
  const soft = every.flat().some((node) => node.kind !== 'group' && node.shapes?.some(hasSoftEdges));
  const ornate = every.flat().some((node) => node.kind !== 'group' && node.shapes?.some(hasArt));
  const shaded = nodes.some((node) => node.kind !== 'group' && node.shapes?.some(hasGradient));
  return {
    version: (soft ? 25 : ornate ? 24 : layered ? 23 : bent ? 22 : linked ? 21 : smart || files.length ? 20 : dashed ? 19 : brushed ? 18 : shaded ? 17 : looked ? 16 : tapered ? 15 : finished ? 14 : spaced ? 13 : mixed ? 12 : lettered ? 11 : written ? 10 : drawn ? 9 : framed ? 8 : blendsAnew ? 7 : masked ? 6 : clipsToFolder ? 5 : 4) as 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25,
    ...(psdIdentity ? { psdIdentity: structuredClone(psdIdentity) } : {}),
    tileSize: TILE_SIZE,
    activeId,
    ...(masked && maskTarget ? { activeMask: true } : {}),
    blending: linearBlending ? ('linear' as const) : ('classic' as const),
    camera: { ...camera },
    features: { ...features },
    ...(psdSource ? { psdSource } : {}),
    ...(images.length ? { brushImages: images } : {}),
    ...(files.length ? { pictures: files } : {}),
    ...(opened.length ? { opened: opened.map(({ open: { layerId, camera, changed }, contents }) => ({ layerId, camera, ...(changed && { changed }), contents: savedContents(contents) })) } : {}),
    layers: nodes.map(savedNode)
  };
}

/** The contents of a smart object as `snapshotDocument` saves them. */
function savedContents({ nodes, ...contents }: SmartContents) {
  return { ...contents, layers: nodes.map(savedNode) };
}

type SavedContents = ReturnType<typeof savedContents>;

/**
 * A node as `snapshotDocument` saves it: a folder as it is, a raster with `kind` and its tiles as a list, and a mask
 * with its tiles as a list.
 */
function savedNode(node: DocumentNode) {
  const mask = node.mask && savedMask(node.mask);
  if (node.kind === 'group') {
    const { mask: _mask, ...group } = node;
    return { ...group, ...(mask ? { mask } : {}) };
  }

  const { tiles, mask: _mask, ...layer } = node;
  return {
    ...layer,
    kind: 'raster' as const,
    tiles: tileList(tiles),
    ...(mask ? { mask } : {})
  };
}

/** A mask as `snapshotDocument` saves it. */
function savedMask({ tiles, ...mask }: LayerMask) {
  return { ...mask, tiles: tileList(tiles) };
}

function tileList(tiles: ReadonlyMap<string, TileData>) {
  return [...tiles].map(([key, pixels]) => ({ key, pixels }));
}

/** `node` with `change` applied to its pixel tiles, if a raster, and to its mask's tiles, if it has a mask. */
function mapSavedTiles<T extends SavedNode, P>(
  node: T,
  change: (tiles: readonly { key: string; pixels: TileData }[]) => { key: string; pixels: P }[]
) {
  const mask = node.mask && { ...node.mask, tiles: change(node.mask.tiles) };
  const tiles = node.kind === 'group' ? {} : { tiles: change(node.tiles) };
  return { ...node, ...tiles, ...(mask ? { mask } : {}) } as Omit<T, 'tiles' | 'mask'> & {
    tiles?: { key: string; pixels: P }[];
    mask?: Omit<NonNullable<T['mask']>, 'tiles'> & { tiles: { key: string; pixels: P }[] };
  };
}

/** A node of a {@link SavedDocument}. */
export type SavedNode = SavedDocument['layers'][number];

/**
 * The checkpoint of `snapshot` that storage keeps: the same document, each tile's pixels replaced by
 * the stored version `capture` names, so it holds no pixels.
 */
export function checkpointDocument(snapshot: SavedDocument, capture: (pixels: TileData) => TileReference) {
  const { psdSource, brushImages, pictures, opened } = snapshot;
  const captured = <Cut extends { pieces: readonly TileData[] }>(cut: Cut) => ({ ...cut, pieces: cut.pieces.map(capture) });
  const nodes = (layers: readonly SavedNode[]) => layers.map(
    (node) =>
      mapSavedTiles(node, (tiles) =>
        tiles.map((tile) => ({ ...tile, pixels: capture(tile.pixels) as TileData }))
      ) as typeof node
  );
  const contentsOf = ({ psdSource, layers, ...contents }: SavedContents) => ({
    ...contents, ...(psdSource ? { psdSource: captured(psdSource) } : {}), layers: nodes(layers)
  });
  return {
    ...snapshot,
    ...(psdSource ? { psdSource: captured(psdSource) } : {}),
    ...(brushImages ? { brushImages: brushImages.map(captured) } : {}),
    ...(pictures ? {
      pictures: pictures.map(({ contents, ...picture }) => ({ ...captured(picture), ...(contents ? { contents: contentsOf(contents) } : {}) }))
    } : {}),
    ...(opened ? { opened: opened.map(({ contents, ...at }) => ({ ...at, contents: contentsOf(contents) })) } : {}),
    layers: nodes(snapshot.layers)
  };
}

/**
 * The tile pixels or stored versions a saved document of any version refers to, from data read back from storage:
 * the pixels of its layers and the coverage of its masks.
 */
export function* savedTiles(saved: unknown): Generator<unknown> {
  const { layers, psdSource, brushImages, pictures, opened } = (saved ?? {}) as {
    layers?: unknown; psdSource?: { pieces?: unknown }; brushImages?: unknown; pictures?: unknown; opened?: unknown;
  };
  for (const list of [pictures, opened]) {
    for (const { contents } of Array.isArray(list) ? (list as { contents?: unknown }[]) : []) {
      yield* savedTiles(contents);
    }
  }

  for (const cut of [psdSource, ...[brushImages, pictures].flatMap((list) => (Array.isArray(list) ? (list as { pieces?: unknown }[]) : []))]) {
    if (Array.isArray(cut?.pieces)) {
      yield* cut.pieces;
    }
  }

  for (const layer of Array.isArray(layers) ? (layers as { tiles?: unknown; mask?: { tiles?: unknown } }[]) : []) {
    for (const tiles of [layer?.tiles, layer?.mask?.tiles]) {
      for (const tile of Array.isArray(tiles) ? (tiles as { pixels?: unknown }[]) : []) {
        yield tile?.pixels;
      }
    }
  }
}

/**
 * Validates imported/local data before replacing the current document. Feature data is returned unvalidated; each
 * feature validates its own. Documents saved before features existed store paint symmetry at the top level; it is
 * returned as the `symmetry` feature's data.
 *
 * Returns the layer tree in canonical order as `nodes`, and its raster layers, the same objects, as `layers`; a
 * document saved before folders opens with its layers at the root, a version 4 layer clipped to a folder opens
 * unclipped, as it showed, and the frames of the former `frames` feature open as frames of the tree. Throws for a tree
 * `orderLayerTree` or frames `checkFrames` refuse, one without a raster layer, more than `MAX_LAYERS` layers or
 * `MAX_FOLDERS` folders, and a clipped folder. A `portable` document, one read from a file
 * rather than storage, must hold its pixels inline and stay within the import budget.
 */
export function restoreDocument(
  value: unknown,
  portable = false
): {
  nodes: DocumentNode[];
  layers: Layer[];
  activeId: string;
  camera: Camera;
  features: Record<string, unknown>;
  linearBlending: boolean;
  psdIdentity?: PsdDocumentIdentity;
  /** The active node's mask is the paint target (`activeMask`, from version 6). */
  maskTarget?: boolean;
  psdSource?: PsdSource;
  brushImages?: ReadonlyMap<string, BrushImage>;
  pictures?: ReadonlyMap<string, PictureFile>;
  /** The contents that were open, the outermost first; see `snapshotDocument`. */
  opened?: { layerId: string; camera: Camera; changed?: true; contents: SmartContents }[];
} {
  const parsed = savedSchema.parse(value);
  if (
    new Set(parsed.layers.map((l) => l.id)).size !== parsed.layers.length ||
    !parsed.layers.some((l) => l.id === parsed.activeId)
  )
    throw new Error('Invalid layer identifiers.');
  const entries: (LegacyLayer | SavedRaster | SavedGroup)[] = parsed.layers;
  checkMasks(entries as { id: string; mask?: SavedMask }[]);
  const rasterEntries = entries.filter(
    (entry): entry is LegacyLayer | SavedRaster => !('kind' in entry) || entry.kind !== 'group'
  );
  if (!rasterEntries.length) throw new Error('A drawing needs at least one layer.');
  if (rasterEntries.length > MAX_LAYERS) throw new Error(`A drawing can contain at most ${MAX_LAYERS} layers.`);
  if (entries.filter((entry) => 'kind' in entry && entry.kind === 'group' && !('frame' in entry && entry.frame)).length > MAX_FOLDERS)
    throw new Error(`A drawing can contain at most ${MAX_FOLDERS} folders.`);
  /** Stored versions are allowed in checkpoints only; inline pixels count against the import budget. */
  const references = !portable && parsed.version >= 3;
  let bytes = 0,
    count = 0;
  /** The tiles of a layer's pixels, or with `outside` of a mask's coverage, validated and counted. */
  const restoreTiles = (saved: SavedRaster['tiles'], outside?: number) => {
    if (new Set(saved.map((t) => t.key)).size !== saved.length) throw new Error('Duplicate tile coordinates.');
    const tiles = new Map<string, TileData>();
    for (const tile of saved) {
      if (parsed.version === 1 && tile.pixels.byteLength !== TILE_BYTES) throw new Error('Invalid tile length.');
      if (!references && !(tile.pixels instanceof Uint8Array)) throw new Error('Unexpected external tile reference.');
      const pixels =
        tile.pixels instanceof Uint8Array
          ? outside === undefined
            ? packTile(unpackTile(tile.pixels))
            : coverageTile(unpackMaskTile(tile.pixels), outside)
          : tile.pixels;
      // A mask tile of only `outside` coverage needs no tile.
      if (!pixels) continue;
      bytes += pixels.byteLength;
      if (++count > MAX_DOCUMENT_TILES) throw new Error('Too many tiles in this document.');
      if (!references && bytes > MAX_DOCUMENT_BYTES) throw new Error('This document exceeds the 256 MiB import limit.');
      tiles.set(tile.key, pixels);
    }

    return tiles;
  };
  const source = 'psdSource' in parsed ? parsed.psdSource : undefined;
  const restorePieces = (cut: { pieces: SavedRaster['tiles'][number]['pixels'][] }) => [...restoreTiles(cut.pieces.map((pixels, index) => ({ key: `${index},0`, pixels }))).values()];
  const pieces = source && restorePieces(source);
  const images = 'brushImages' in parsed ? parsed.brushImages : undefined;
  const files = 'pictures' in parsed ? parsed.pictures : undefined;
  const restoreMask = (mask: SavedMask | undefined): { mask?: LayerMask } =>
    mask ? { mask: { ...mask, tiles: restoreTiles(mask.tiles, mask.outside) } } : {};
  const restoreNodes = (entries: readonly (LegacyLayer | SavedRaster | SavedGroup)[]) => entries.map((entry): DocumentNode => {
    if ('kind' in entry && entry.kind === 'group') {
      const { mask, ...group } = entry as SavedGroup & { mask?: SavedMask };
      return { ...group, ...restoreMask(mask) };
    }

    const { kind: _kind, mask, ...layer } = entry as SavedRaster & { mask?: SavedMask };
    const tiles = restoreTiles(layer.tiles);
    // Smooth color layers become Normal ones in a document that blends in linear light.
    return {
      ...layer,
      blend: layer.blend === 'linear' ? ('normal' as const) : layer.blend,
      tiles,
      ...restoreMask(mask)
    };
  });
  const nodes = restoreNodes(entries);
  const restoreContents = ({ layers, psdSource, ...contents }: SavedContentsData): SmartContents => {
    checkMasks(layers as { id: string; mask?: SavedMask }[]);
    const nodes = orderLayerTree(restoreNodes(layers as (SavedRaster | SavedGroup)[]));
    checkFrames(nodes);
    if (!nodes.some(({ kind }) => kind !== 'group') || !nodes.some(({ id }) => id === contents.activeId)) {
      throw new Error('Invalid layer identifiers.');
    }

    return { ...contents, nodes, ...(psdSource && { psdSource: { ...psdSource, pieces: restorePieces(psdSource) } }) };
  };
  const { frames, ...features } = parsed.features;
  let ordered = orderLayerTree([...nodes, ...featureFrames(frames)]);
  if (parsed.version === 4) {
    ordered = unclipFromFolders(ordered);
  }

  if (parsed.version < 7) {
    ordered = clipApart(ordered);
  }

  checkFrames(ordered);

  const legacy = parsed.symmetry === undefined ? {} : { symmetry: parsed.symmetry };
  // Documents saved before `blending` blend in linear light, unless no layer used Smooth color and one used Normal.
  const linearBlending =
    parsed.blending === undefined
      ? rasterEntries.some(({ blend }) => blend === 'linear') || !rasterEntries.some(({ blend }) => blend === 'normal')
      : parsed.blending === 'linear';
  return {
    nodes: ordered,
    layers: ordered.filter((node): node is Layer => node.kind !== 'group'),
    activeId: parsed.activeId,
    camera: parsed.camera,
    features: { ...legacy, ...features },
    psdIdentity: parsed.psdIdentity,
    linearBlending,
    maskTarget: 'activeMask' in parsed && !!parsed.activeMask,
    ...(source && pieces ? { psdSource: { ...source, pieces } } : {}),
    ...(images ? { brushImages: new Map(images.map(({ id, ...image }) => [id, { ...image, pieces: restorePieces(image) }])) } : {}),
    ...(files ? {
      pictures: new Map(files.map(({ id, contents, ...file }) => [id, {
        ...file, pieces: restorePieces(file), ...(contents && { contents: restoreContents(contents) })
      }]))
    } : {}),
    ...('opened' in parsed && parsed.opened ? {
      opened: parsed.opened.map(({ contents, ...at }) => ({ ...at, contents: restoreContents(contents) }))
    } : {})
  };
}

/**
 * `nodes` with every raster clipped to a folder unclipped, as version 4 shows it; the same objects where nothing
 * changes.
 */
function unclipFromFolders(nodes: DocumentNode[]): DocumentNode[] {
  const bases = clipBases(nodes);
  return nodes.map((node) =>
    node.kind !== 'group' && bases.get(node.id)?.kind === 'group' ? { ...node, clipping: false } : node
  );
}

/** The data of the former `frames` feature as frames without layers; none for data it would not have read. */
function featureFrames(value: unknown): LayerGroup[] {
  const parsed = featureFramesSchema.safeParse(value);
  if (!parsed.success) {
    return [];
  }

  return parsed.data.frames.map(({ id, name, picture, ...rect }) => {
    const left = Math.round(rect.left);
    const top = Math.round(rect.top);
    return {
      kind: 'group',
      id,
      name,
      visible: true,
      opacity: 1,
      blend: 'normal',
      frame: {
        left,
        top,
        width: Math.max(1, Math.round(rect.left + rect.width) - left),
        height: Math.max(1, Math.round(rect.top + rect.height) - top),
        clips: false,
        ...(picture ? { picture } : {})
      }
    };
  });
}

/** `nodes` with every clipping base that now blends with its clipped layers marked to blend apart, as it did before. */
function clipApart(nodes: DocumentNode[]): DocumentNode[] {
  const apart = new Set([...clipBases(nodes).values()].filter(blendsWithClipped).map(({ id }) => id));
  return nodes.map((node) => (apart.has(node.id) ? { ...node, clipsApart: true } : node));
}

/**
 * Camera-only record stored beside the checkpoint under the `view` key. Navigation rewrites only this small record;
 * a full checkpoint rewrites it too, so it always holds the newest camera. Older databases without it keep using the
 * checkpoint camera, and the checkpoint format (version 3) is unchanged.
 */
export function snapshotView(camera: Camera) {
  return { camera: { ...camera } };
}

/** Validates a stored view record. Missing or malformed records return undefined so the checkpoint camera is used. */
export function restoreView(value: unknown): Camera | undefined {
  const parsed = viewSchema.safeParse(value);
  return parsed.success ? parsed.data.camera : undefined;
}

/**
 * What a closing engine hands to the next engine of the same drawing, such as Paint in a new tab: the undo history,
 * referring to stored tile versions, and the renderer's tool state. Stored beside the checkpoint under the `handoff`
 * key, written in the same transaction; every other checkpoint removes it, so a stored handoff always continues the
 * stored drawing.
 *
 * The next engine may be of a newer Taper: an update hands the drawing over too. Raise `version`, here and in
 * `handoffSchema`, with a change of `DocumentHistory` that cannot read the steps an earlier Taper stored; those are then
 * left out and the drawing opens with an empty history. `handoffFormat.test.ts` keeps steps of the current version.
 */
export type EngineHandoff = { version: 1; history: DocumentHistory; tools?: RendererToolState };

/**
 * Validates a stored handoff record. Missing, older or malformed records return undefined, and the drawing opens with
 * an empty history. The record is this app's own data, so only its shape is checked.
 */
export function restoreHandoff(value: unknown): EngineHandoff | undefined {
  return handoffSchema.safeParse(value).success ? (value as EngineHandoff) : undefined;
}

/** Encodes a portable JSON document. Large tile arrays are stored as base64, not JSON numbers. */
export function encodeDocument(document: SavedDocument): string {
  for (const pixels of savedTiles(document)) {
    if (!(pixels instanceof Uint8Array)) throw new Error('Materialize tile references before exporting.');
  }

  return JSON.stringify(document, bytesAsText);
}

/** A `JSON.stringify` replacer that writes bytes, such as an adjustment's table, as the base64 `restoreDocument` reads. */
export function bytesAsText(_key: string, value: unknown) {
  return value instanceof Uint8Array ? toBase64(value) : value;
}

/** Decodes an external file and rejects malformed pixels and unsupported versions. */
export function decodeDocument(text: string): ReturnType<typeof restoreDocument> {
  if (text.length > MAX_DOCUMENT_BYTES * 1.5) throw new Error('The selected file is too large.');
  const decoded = (value: string) => {
    if (!value.length || value.length > Math.ceil(TILE_BYTES / 3) * 4) throw new Error('Invalid tile encoding.');
    return fromBase64(value);
  };
  const value: unknown = JSON.parse(text, (key, value: unknown) => {
    if (key === 'pieces' && Array.isArray(value)) {
      return value.map((piece: unknown) => (typeof piece === 'string' ? decoded(piece) : piece));
    }

    return key === 'pixels' && typeof value === 'string' ? decoded(value) : value;
  });
  if (typeof value === 'object' && value && 'version' in value && value.version === 3)
    throw new Error('Internal checkpoint format is not a portable drawing.');
  return restoreDocument(value, true);
}

/** Encodes bytes in chunks to stay within the JavaScript argument limit. */
export function toBase64(pixels: Uint8Array | Uint8ClampedArray): string {
  let text = '';
  for (let i = 0; i < pixels.length; i += 8192) text += String.fromCharCode(...pixels.subarray(i, i + 8192));
  return btoa(text);
}

/** The bytes {@link toBase64} encoded. */
export function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}

const finite = z.number().finite();
const featureFramesSchema = z.object({
  frames: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        name: z.string().max(64),
        left: finite,
        top: finite,
        width: finite.positive(),
        height: finite.positive(),
        picture: z.literal(true).optional()
      })
    )
    .max(MAX_FRAMES)
});
const unit = finite.min(0).max(1);
const cameraSchema = z.object({ x: finite, y: finite, zoom: finite.min(0.05).max(32), angle: finite, mirrored: z.boolean() });
const viewSchema = z.object({ camera: cameraSchema });
const handoffSchema = z.object({
  version: z.literal(1),
  history: z.object({
    undo: z.array(z.object({ id: z.number(), tiles: z.array(z.unknown()) })),
    redo: z.array(z.object({ id: z.number(), tiles: z.array(z.unknown()) })),
    nextId: z.number(),
    baseId: z.number(),
    bytes: z.number(),
    source: z.object({ id: z.number(), label: z.string(), layers: z.array(z.object({ tiles: z.instanceof(Map) })) })
  })
});
const psdIdentitySchema = z
  .object({
    creation: z.object({
      originalDocumentId: z.string().regex(/^xmp\.did:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
      instanceId: z.string().regex(/^xmp\.iid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
      when: z.iso.datetime({ offset: true }),
      creatorTool: z.literal('Paint')
    }),
    nextLayerId: z.number().int().min(2).max(2147483647),
    layers: z.record(z.string(), z.object({ id: z.number().int().positive().max(2147483647), time: finite.positive() }))
  })
  .refine((identity) => {
    const ids = Object.values(identity.layers).map((layer) => layer.id);
    return (
      new Set(ids).size === ids.length &&
      ids.every((id) => id < identity.nextLayerId) &&
      identity.creation.originalDocumentId.slice(8) === identity.creation.instanceId.slice(8)
    );
  }, 'Invalid PSD creation or layer identities.');
const tileData = z.union([
  z.instanceof(Uint8Array),
  z.object({ storageId: z.string().uuid(), byteLength: z.number().int().min(8).max(TILE_BYTES), rough: z.literal(true).optional() })
]);
const tileEntries = z
  .array(
    z.object({
      key: z.string().regex(/^-?\d{1,9},-?\d{1,9}$/),
      pixels: tileData
    })
  )
  .max(MAX_DOCUMENT_TILES);
const nodeId = z.string().min(1).max(100);
/** Bytes, which a portable drawing holds as base64 text. */
const bytes = (length: number) =>
  z
    .union([z.instanceof(Uint8Array), z.base64().transform(fromBase64)])
    .refine((value) => value.byteLength === length, { message: 'A color table has the wrong size.' });
const adjustmentSchema = z.object({
  ramp: bytes(256 * 4),
  cube: z
    .object({ side: z.number().int().min(2).max(64), colors: z.union([z.instanceof(Uint8Array), z.base64().transform(fromBase64)]) })
    .refine(({ side, colors }) => colors.byteLength === side ** 3 * 4, { message: 'A color table has the wrong size.' })
    .optional()
});
/** `PsdOrigin`. Names this build does not know are dropped rather than refused: they only describe. */
const psdOriginSchema = z.object({
  record: z.number().int().nonnegative(),
  content: z.enum(['text', 'smart-object', 'shape', 'fill', 'adjustment']).optional().catch(undefined),
  label: z.string().max(100).optional(),
  effects: z.array(z.string().max(100)).max(100).optional(),
  hidden: z
    .array(z.enum(['blend-if', 'knockout', 'channels', 'artboard', 'artboard-background', 'clipped-folder', 'blend-mode', 'adjustment']))
    .optional()
    .catch(undefined),
  text: psdTextSchema.optional().catch(undefined),
  placed: z.literal(true).optional().catch(undefined)
});
/** Unreadable effects are left out; a saved PSD still puts back the ones of its source. */
const effectsSchema = z.array(layerEffectSchema).max(100).optional().catch(undefined);
const rasterFields = {
  id: nodeId,
  name: z.string().max(200),
  visible: z.boolean(),
  opacity: unit,
  /** `linear`, Smooth color, was a blend mode before linear blending became the document's `blending`. */
  blend: z.enum([...blendModes, 'linear']),
  fill: unit.optional(),
  clipsApart: z.literal(true).optional(),
  alphaFills: z.literal(true).optional(),
  adjustment: adjustmentSchema.optional(),
  /** Unreadable settings leave an adjustment that shows as it did and cannot be edited. */
  adjustmentSettings: adjustmentSettingsSchema.optional().catch(undefined),
  effects: effectsSchema,
  /** From version 9. */
  shapes: vectorShapesSchema.optional(),
  /** From version 16. */
  shapeLook: z.object({ pixels: z.literal(true).optional(), hard: z.literal(true).optional() }).optional(),
  /** From version 18. */
  strokes: z.literal(true).optional(),
  /** From version 20. */
  smartObject: z.object({
    file: z.string().min(1).max(128),
    /** From version 21. */
    linked: z.literal(true).optional(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    matrix: z.tuple([
      z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite(),
      z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()
    ])
  }).optional(),
  psd: psdOriginSchema.optional(),
  alphaLock: z.boolean().optional(),
  clipping: z.boolean().optional(),
  tiles: tileEntries
};
/** A raster layer of a version 1–3 document, before folders; any other field is dropped, and it opens at the root. */
const legacyLayerSchema = z.object(rasterFields);
type LegacyLayer = z.infer<typeof legacyLayerSchema>;
const savedRasterSchema = z.object({ kind: z.literal('raster'), parentId: nodeId.optional(), ...rasterFields });
type SavedRaster = z.infer<typeof savedRasterSchema>;
const groupFields = {
  kind: z.literal('group'),
  id: nodeId,
  parentId: nodeId.optional(),
  name: z.string().max(200),
  visible: z.boolean(),
  opacity: unit,
  blend: z.enum(['pass-through', ...blendModes]),
  fill: unit.optional(),
  clipsApart: z.literal(true).optional(),
  alphaFills: z.literal(true).optional(),
  effects: effectsSchema,
  psd: psdOriginSchema.optional(),
  /** From version 8. */
  frame: layerFrameSchema.optional(),
  clipping: z.boolean().optional()
};
/** A folder cannot be clipped; one saved clipped would show wrongly, so it is refused. */
const unclipped = [
  (group: { clipping?: boolean }) => !group.clipping,
  { message: 'This drawing has clipped folders, which this version of Paint cannot show.' }
] as const;
const savedGroupSchema = z.object(groupFields).refine(...unclipped);
type SavedGroup = Omit<z.infer<typeof savedGroupSchema>, 'mask'> & Omit<LayerGroup, 'mask'>;
/** A mask of a version 6 node: its properties and its coverage tiles (see `LayerMask`). */
const savedMaskSchema = z.object({
  id: nodeId,
  outside: z.number().int().min(0).max(255),
  enabled: z.boolean(),
  linked: z.boolean(),
  inverted: z.boolean(),
  tiles: tileEntries
});
type SavedMask = z.infer<typeof savedMaskSchema>;
const maskedRasterSchema = savedRasterSchema.extend({ mask: savedMaskSchema.optional() });
const maskedGroupSchema = z.object({ ...groupFields, mask: savedMaskSchema.optional() }).refine(...unclipped);
const savedFields = {
  psdIdentity: psdIdentitySchema.optional(),
  tileSize: z.literal(TILE_SIZE),
  activeId: z.string(),
  /** Paint symmetry of documents saved before document features; see `restoreDocument`. */
  symmetry: z.unknown().optional(),
  features: z.record(z.string(), z.unknown()).default({}),
  /** Whether layers blend in linear light or encoded sRGB; see `restoreDocument` for documents without it. */
  blending: z.enum(['linear', 'classic']).optional(),
  camera: cameraSchema
};
const psdSourceSchema = z
  .object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    length: z.number().int().positive(),
    pieces: z.array(tileData).min(1).max(MAX_DOCUMENT_TILES)
  })
  .refine(({ length, pieces }) => Math.ceil(length / TILE_BYTES) === pieces.length, {
    message: 'The Photoshop data of this drawing is incomplete.'
  });
const maskedNodesSchema = z
  .array(z.discriminatedUnion('kind', [maskedRasterSchema, maskedGroupSchema]))
  .min(1)
  .max(MAX_LAYERS + MAX_FOLDERS + MAX_FRAMES);
/** `SmartContents`, from version 23. */
const contentsSchema = z.object({
  name: z.string().max(500),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  activeId: z.string(),
  linearBlending: z.boolean(),
  psdSource: psdSourceSchema.optional(),
  layers: maskedNodesSchema
});
type SavedContentsData = z.infer<typeof contentsSchema>;
const savedSchema = z.union([
  z.object({
    ...savedFields,
    version: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    layers: z.array(legacyLayerSchema).min(1).max(MAX_LAYERS)
  }),
  z.object({
    ...savedFields,
    version: z.union([z.literal(4), z.literal(5)]),
    layers: z
      .array(z.discriminatedUnion('kind', [savedRasterSchema, savedGroupSchema]))
      .min(1)
      .max(MAX_LAYERS + MAX_FOLDERS)
  }),
  z.object({
    ...savedFields,
    version: z.union([z.literal(6), z.literal(7), z.literal(8), z.literal(9), z.literal(10), z.literal(11), z.literal(12), z.literal(13), z.literal(14), z.literal(15), z.literal(16), z.literal(17), z.literal(18), z.literal(19), z.literal(20), z.literal(21), z.literal(22), z.literal(23), z.literal(24), z.literal(25)]),
    activeMask: z.boolean().optional(),
    psdSource: psdSourceSchema.optional(),
    brushImages: z
      .array(z.object({
        id: z.string().min(1).max(512),
        width: z.number().int().positive().max(16384),
        height: z.number().int().positive().max(16384),
        pieces: z.array(tileData).min(1).max(MAX_DOCUMENT_TILES)
      }).refine(({ width, height, pieces }) => Math.ceil((width * height) / TILE_BYTES) === pieces.length, {
        message: 'An image of a brush in this drawing is incomplete.'
      }))
      .optional(),
    pictures: z
      .array(z.object({
        id: z.string().min(1).max(128),
        name: z.string().max(500),
        type: z.string().max(200),
        length: z.number().int().positive(),
        pieces: z.array(tileData).min(1).max(MAX_DOCUMENT_TILES),
        contents: contentsSchema.optional()
      }).refine(({ length, pieces }) => pieceCount(length) === pieces.length, {
        message: 'A picture of this drawing is incomplete.'
      }))
      .optional(),
    opened: z.array(z.object({ layerId: nodeId, camera: cameraSchema, changed: z.literal(true).optional(), contents: contentsSchema })).optional(),
    layers: maskedNodesSchema
  })
]);
