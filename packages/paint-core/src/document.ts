import type { LayerAction, LayerPlace } from './operations/layerAction';
import type { BlendMode } from '@taperpaint/gpu/blendModes';
import type { PsdNewDocumentContext, PsdText } from '@taperpaint/psd';
import type { AdjustmentSettings } from './adjustments';
import type { ColorTable } from './colorTable';
import { checkFrames, enclosingFrame, layerFrameSchema, nextFrameName, type LayerFrame } from './frame';
import {
  coverageTile,
  isMaskTile,
  MASK_TILE_PIXELS,
  maskInfo,
  newMask,
  unpackMaskTile,
  type LayerMask,
  type MaskInfo,
  type MaskPatch
} from './layerMask';
import {
  blendsWithClipped,
  editLayerTree,
  MAX_FOLDERS,
  orderLayerTree,
  shownLayers,
  siblingBelow,
  subtreeIds,
  withParent,
  type EffectCoverage,
  type ShownLayer
} from './layerTree';
import { orderEffects, type LayerEffect } from './layerEffects';
import { isRough, packTile, type TileData } from './tilePixels';
import { movePsdText } from './psdText';
import { sameValue } from './sameValue';
import { moveShapeBy, type VectorShape } from './vectorShapes';
import type { BrushImage } from './brushImages';
import type { Camera } from './camera';
import { cameraWithin, sizedAs, type PictureFile, type SmartContents, type SmartObject } from './smartObject';
import { canonicalJson, snapshotFeatures } from './documentFeatures';
export type { BlendMode } from '@taperpaint/gpu/blendModes';
export type { LayerAction } from './operations/layerAction';
export type { LayerFrame } from './frame';
export type { LayerMask, MaskInfo, MaskPatch } from './layerMask';
export { TILE_BYTES } from './tilePixels';

/** A raster layer. Immutable tiles store raw or losslessly packed premultiplied sRGB RGBA8. */
export type Layer = {
  /** Marks a raster layer where saved nodes need it; the document's own rasters leave it out. */
  kind?: 'raster';
  id: string;
  /** The folder the layer is in; absent at the root. See `layerTree`. */
  parentId?: string;
  name: string;
  visible: boolean;
  opacity: number;
  blend: BlendMode;
  /**
   * Fill, from 0 to 1; absent when full. It fades the layer as opacity does, except in the modes `fillShapesBlend`
   * names, where it acts inside the blend.
   */
  fill?: number;
  /** As a clipping base, it blends apart from the layers clipped to it; see `blendsWithClipped`. */
  clipsApart?: true;
  /**
   * Transparency joins Fill inside the blend, in the modes `fillShapesBlend` names, instead of fading its result:
   * Photoshop's "Transparency Shapes Layer" switched off, as it reads Color Dodge, Color Burn and Difference layers of
   * old files.
   */
  alphaFills?: true;
  /**
   * Makes the layer an adjustment: it has no pixels, nothing paints on it but its mask, and it recolors what is below
   * through the table, within its mask, clipping and opacity.
   */
  adjustment?: ColorTable;
  /** What `adjustment` was made of, for the adjustments Paint can edit; see `setAdjustment` of {@link createDocument}. */
  adjustmentSettings?: AdjustmentSettings;
  /**
   * Makes the layer a vector one: the shapes its pixels are drawn from, bottom to top. Its pixels change only with them;
   * see `commit` of {@link createDocument}. Whatever else changes the pixels drops the shapes, and undo brings them back.
   */
  shapes?: readonly VectorShape[];
  /**
   * Makes the layer a smart object: its pixels are drawn from a picture the drawing keeps as it came. As with `shapes`,
   * whatever else changes the pixels drops it, and undo brings it back.
   */
  smartObject?: SmartObject;
  /** How a vector layer shows its shapes; absent for sharp ones with smooth edges. It goes with the shapes. */
  shapeLook?: ShapeLook;
  /**
   * Makes the shapes of the layer strokes that brushes paint one over the other, erasers among them, as they would on a
   * layer of pixels (see `BrushStroke`). Painting on the layer adds strokes to it. It goes with the shapes.
   */
  strokes?: true;
  /**
   * The layer effects Paint draws, bottom first, on the shape the layer has: around it and over its pixels, before its
   * opacity. The pixels do not have them, and an adjustment shows none.
   */
  effects?: readonly LayerEffect[];
  /** What the layer is in the Photoshop document it was opened from; see `PsdOrigin`. */
  psd?: PsdOrigin;
  /** Painting keeps the alpha of the layer's pixels: it recolors them and leaves transparent pixels transparent. */
  alphaLock?: boolean;
  /**
   * The layer shows only within the shape of its clipping base, the nearest unclipped layer below: it colors the
   * base's pixels and leaves their alpha. The base and its clipped layers then blend as one, with the base's mode and
   * opacity (see `blendsWithClipped`, which also names the bases that work otherwise). A hidden base hides its clipped
   * layers; a clipped layer with no layer below shows as an ordinary layer.
   */
  clipping?: boolean;
  /** The layer's raster mask, if it has one; see `LayerMask`. */
  mask?: LayerMask;
  tiles: Map<string, TileData>;
};
/**
 * How a vector layer shows its shapes. With `pixels` a view shows the pixels they paint at one per document pixel, as
 * exports and other layers' tools have them, instead of drawing the shapes as sharp as the screen is. `hard` leaves the
 * shades along their edges out of both, so that a pixel is painted or not.
 */
export type ShapeLook = { pixels?: true; hard?: true };

/** Whether views draw `layer` from its shapes rather than from its pixels, which only brushes make for strokes. */
export function drawsShapes(layer: Pick<Layer, 'shapes' | 'shapeLook' | 'strokes'>): layer is Layer & { shapes: readonly VectorShape[] } {
  return !!layer.shapes && !layer.shapeLook?.pixels && !layer.strokes;
}

/** Whether something else than painting makes the pixels of `layer`: its shapes, or the picture of a smart object. */
export function drawnFromContent(layer: Pick<Layer, 'shapes' | 'strokes' | 'smartObject'>): boolean {
  return !!layer.smartObject || (!!layer.shapes && !layer.strokes);
}

/**
 * A folder of the layer tree. It owns no pixels, and hiding it hides everything inside it. A new folder is Pass
 * Through at full strength: it shows its layers as they are, so wrapping layers in a visible folder changes nothing
 * on the canvas. With another blend mode it composites isolated: its layers are composited together on their own,
 * then the result is blended into what is below once, with the folder's blend mode and opacity. Pass Through below
 * full opacity fades: its layers composite onto what is below as they are, and the folder's opacity interpolates
 * between what was below and that result (see `groupMode`). A folder can be the clipping base of the clipped layers
 * right above it (see `clipBases`); it cannot be clipped itself, so `clipping` is always absent.
 */
export type LayerGroup = {
  kind: 'group';
  id: string;
  /** The folder the folder is in; absent at the root. */
  parentId?: string;
  name: string;
  /** Hides the folder and everything inside it, whatever their own visibility. */
  visible: boolean;
  /** From 0 to 1; see {@link LayerGroup} for how it applies in each mode. */
  opacity: number;
  blend: GroupBlendMode;
  /**
   * Fill, from 0 to 1; absent when full. It fades the layer as opacity does, except in the modes `fillShapesBlend`
   * names, where it acts inside the blend.
   */
  fill?: number;
  /** As a clipping base, it blends apart from the layers clipped to it; see `blendsWithClipped`. */
  clipsApart?: true;
  /**
   * Transparency joins Fill inside the blend, in the modes `fillShapesBlend` names, instead of fading its result:
   * Photoshop's "Transparency Shapes Layer" switched off, as it reads Color Dodge, Color Burn and Difference layers of
   * old files.
   */
  alphaFills?: true;
  /**
   * The layer effects Paint draws, bottom first, on the shape of what is inside: around it and over it, before its
   * opacity. A Pass Through folder with effects composites as a Normal one.
   */
  effects?: readonly LayerEffect[];
  /** What the folder is in the Photoshop document it was opened from; see `PsdOrigin`. */
  psd?: PsdOrigin;
  /** Always absent: a folder cannot be clipped. */
  clipping?: boolean;
  /**
   * The folder's raster mask, if it has one; it scales the folder's composite (see `LayerMask`). A Pass Through folder
   * with an enabled mask fades, by its opacity times the mask (see `groupMode`).
   */
  mask?: LayerMask;
  /**
   * Makes the folder a frame: its layers are those of this rectangle, and show only within it when it clips. New layers
   * go into the frame of the active node.
   */
  frame?: LayerFrame;
};
/**
 * What a layer or folder is in the Photoshop document the drawing was opened from (`PsdSource`), beyond what Paint
 * edits. It stays with the node, its copies included, so that saving a PSD puts it back.
 */
export type PsdOrigin = {
  /** The node's record in the source. */
  record: number;
  /**
   * What makes the layer's pixels, which show it as Photoshop last drew it. Painting on the layer drops this, and
   * with it the text, smart object, shape or fill in a saved PSD; undo brings it back.
   */
  content?: 'text' | 'smart-object' | 'shape' | 'fill' | 'adjustment';
  /**
   * What text says and how it looks, unless it has settings of Photoshop's own. Its `transform` leads to the drawing.
   * With the text tool it becomes a shape, and what the pixels show stays until it is changed.
   */
  text?: PsdText;
  /** The pixels and the text were moved, turned or scaled together since the source has them. */
  placed?: true;
  /** An adjustment's name, such as Curves. */
  label?: string;
  /** Layer effects the canvas does not show; a saved PSD keeps them. */
  effects?: readonly string[];
  /** Other settings the canvas does not show; a saved PSD keeps them. */
  hidden?: readonly ('blend-if' | 'knockout' | 'channels' | 'artboard' | 'artboard-background' | 'clipped-folder' | 'blend-mode' | 'adjustment')[];
};

/**
 * The Photoshop document the drawing was opened from, without its colors (`PsdLayeredDocument.source`), cut into
 * pieces of `TILE_BYTES` bytes, the last one padded, that are stored and saved like tiles.
 */
export type PsdSource = {
  /** Its canvas, whose top-left corner is the drawing's origin. */
  width: number;
  height: number;
  /** Bytes of the source. */
  length: number;
  pieces: readonly TileData[];
};

/** How a folder blends: Pass Through, or one of the raster blend modes, which isolates it; see {@link LayerGroup}. */
export type GroupBlendMode = 'pass-through' | BlendMode;
/** A node of the layer tree: a raster layer or a folder. */
export type DocumentNode = Layer | LayerGroup;
/** The serializable user-visible properties of a raster layer, its mask's without the mask's tiles. */
export type RasterInfo = Omit<Layer, 'tiles' | 'mask'> & { mask?: MaskInfo };
/** The serializable user-visible properties of a folder, its mask's without the mask's tiles. */
export type GroupInfo = Omit<LayerGroup, 'mask'> & { mask?: MaskInfo };
/** The serializable user-visible properties of a node: a raster layer's or a folder's. */
export type LayerInfo = RasterInfo | GroupInfo;
/**
 * Before/after tile snapshots for one user action. Undefined means the tile did not exist. `layerId` names the plane
 * the tile belongs to: a raster layer's id for its colour pixels (premultiplied RGBA8, `packTile`), or a mask's id for
 * that mask's stored coverage (`packMaskTile`). Mask ids never collide with node ids.
 */
export type TileChange = {
  layerId: string;
  key: string;
  before: TileData | undefined;
  after: TileData | undefined;
};
/**
 * What makes the pixels of layer `layerId` from now on: the shapes of a vector layer, the picture of a smart object, or
 * the text of a Photoshop document that went where its pixels did. See `commit` of {@link createDocument}.
 */
export type LayerContent = { layerId: string } & (
  | { shapes: readonly VectorShape[]; /** How they show from now on, if that changes. */ look?: ShapeLook }
  | { smartObject: SmartObject }
  | { text: PsdText }
);
/** One undoable step as edits read it; see `undoSteps` of {@link createDocument}. */
export type HistoryStep = { readonly id: number; readonly changes: readonly Readonly<TileChange>[] };
type HistoryEntry = {
  id: number;
  before: LayerInfo[];
  after: LayerInfo[];
  activeBefore: string;
  activeAfter: string;
  /** Whether the active node's mask was the paint target before and after; absent in older handoffs, read as false. */
  maskBefore?: boolean;
  maskAfter?: boolean;
  tiles: TileChange[];
  bytes: number;
};

/** A smart object whose contents are the drawing being worked on, and the one it is in the drawing around them. */
export type OpenContents = Pick<SmartContents, 'name' | 'width' | 'height'> & {
  /** The smart object's layer in the drawing around. */
  layerId: string;
  /** What the view showed of that drawing as the contents were opened. */
  camera: Camera;
  /** They are not what the smart object shows any more, whatever the history here says. */
  changed?: true;
};

/** Whether `contents`, open as `open` says, are not what the smart object shows any more. */
function wereChanged(open: OpenContents, contents: Pick<Level, 'undo' | 'baseHistoryId'>) {
  return !!open.changed || contents.undo.length > 0 || contents.baseHistoryId > 0;
}

/** One of the drawings of a document: that of its contents worked on, or one around it, which waits. */
type Level = {
  nodes: DocumentNode[];
  active: string;
  maskTarget: boolean;
  psdSource?: PsdSource;
  linearBlending: boolean;
  features: Readonly<Record<string, unknown>>;
  undo: HistoryEntry[];
  redo: HistoryEntry[];
  historyBytes: number;
  nextHistoryId: number;
  baseHistoryId: number;
  historySource: HistorySource;
  effectCoverage: EffectCoverage;
};

/** Creation identity and allocated layer IDs retained in Paint checkpoints and portable drawings. */
export type PsdDocumentIdentity = {
  /** Original Paint creation facts; opening a legacy/imported drawing starts a new Paint identity. */
  creation: PsdNewDocumentContext['creation'];
  /** Monotonic allocation prevents reusing deleted layer IDs. */
  nextLayerId: number;
  /** Includes deleted layers so undo can reuse their identities. Times are Unix seconds. */
  layers: Record<string, { id: number; time: number }>;
};

/**
 * Owns the layer tree, persisted features and bounded tile history. GPU resources cache committed tile versions.
 *
 * The tree is one list of nodes, raster layers and folders, in canonical order (see `layerTree`). Every command that
 * changes it, or a node's properties, is one undo step that records the whole list before and after; history replays
 * those lists, so undoing restores structure and pixels together.
 *
 * While the contents of a smart object are open (`enter`), they are what all of this is about: they have a tree, features
 * and history of their own, and the drawing around them waits until `leave`. Contents may have smart objects to open again.
 */
export function createDocument({ paged, allocateId = () => crypto.randomUUID(), features: initialFeatures }: {
  paged?: boolean;
  /** Supplies new layer and mask IDs. Defaults to random UUIDs in a normal document. */
  allocateId?: () => string;
  /** The registered features' initial persisted values. */
  features?: Readonly<Record<string, unknown>>;
} = {}) {
  let nodes: DocumentNode[] = [newLayer('layer-1', 'Layer 1')];
  let active = 'layer-1';
  /** Whether strokes and pixel edits change the active node's mask rather than its pixels; see `activeTarget`. */
  let maskTarget = false;
  let psdIdentity = newPsdIdentity();
  /** See the document's `psdSource`. */
  let psdSource: PsdSource | undefined;
  /** See the document's `brushImages`. */
  let brushImages: ReadonlyMap<string, BrushImage> = new Map();
  /** See the document's `pictures`. */
  let pictures: ReadonlyMap<string, PictureFile> = new Map();
  /** Layers blend in linear light ("Smooth color") rather than in encoded sRGB, for every blend mode. */
  let linearBlending = true;
  let features = snapshotFeatures(initialFeatures ?? {});
  let revision = 0;
  let layerRevision = 0;
  const advanceLayers = () => {
    layerRevision = ++revision;
  };
  let nextHistoryId = 0,
    baseHistoryId = 0;
  let historySource: HistorySource = { id: 0, label: 'Opened document', layers: cloneLayers(rasters(nodes)) };
  const undo: HistoryEntry[] = [],
    redo: HistoryEntry[] = [];
  let historyBytes = 0;
  let effectCoverage: EffectCoverage = new Map();
  /** The drawings around the open contents, the outermost first, each with the contents that are open in it. */
  let outer: (Level & { open: OpenContents })[] = [];
  const level = (): Level => ({
    nodes, active, maskTarget, ...(psdSource && { psdSource }), linearBlending, features, undo: [...undo], redo: [...redo],
    historyBytes, nextHistoryId, baseHistoryId, historySource, effectCoverage
  });
  const resume = (next: Level) => {
    ({ nodes, active, maskTarget, linearBlending, features, historyBytes, nextHistoryId, baseHistoryId, historySource, effectCoverage } = next);
    psdSource = next.psdSource;
    undo.splice(0, undo.length, ...next.undo);
    redo.splice(0, redo.length, ...next.redo);
    advanceLayers();
  };
  /** Every list of nodes that a state of some level has, or that undo or redo brings back. */
  const nodeLists = () => [level(), ...outer].flatMap(({ nodes, undo, redo }) => [
    nodes as readonly (DocumentNode | LayerInfo)[], ...[...undo, ...redo].flatMap(({ before, after }) => [before, after])
  ]);
  /** `shownLayers` of `nodes`, made again whenever a change replaces `nodes` or the coverage of effects. */
  let shown = { nodes, layers: shownLayers(nodes) };
  const shownNow = () => {
    if (shown.nodes !== nodes) {
      shown = { nodes, layers: shownLayers(nodes, effectCoverage) };
    }

    return shown.layers;
  };
  const info = (): LayerInfo[] => nodes.map(nodeInfo);
  const apply = (entry: HistoryEntry, direction: 'before' | 'after', touch = true) => {
    nodes = withTiles(entry[direction], nodes);
    const byPlane = planes(nodes);
    for (const change of entry.tiles) {
      const tiles = byPlane.get(change.layerId);
      const pixels = change[direction];
      if (pixels) tiles?.set(change.key, pixels);
      else tiles?.delete(change.key);
    }
    active = direction === 'before' ? entry.activeBefore : entry.activeAfter;
    maskTarget = !!(direction === 'before' ? entry.maskBefore : entry.maskAfter) && !!node(active)?.mask;
    if (touch) {
      touchPsdLayers(psdIdentity, entry);
    }
  };
  const record = (value: Omit<HistoryEntry, 'id'>) => {
    touchPsdLayers(psdIdentity, value);
    const entry = { ...value, id: ++nextHistoryId };
    for (const entry of redo) historyBytes -= entry.bytes;
    redo.length = 0;
    undo.push(entry);
    historyBytes += entry.bytes;
    while (undo.length > 1 && (historyBytes > (paged ? 1024 * 1048576 : HISTORY_BYTES) || undo.length > 100)) {
      const removed = undo.shift()!;
      historyBytes -= removed.bytes;
      baseHistoryId = removed.id;
    }
    advanceLayers();
  };
  const node = (id: string) => nodes.find((candidate) => candidate.id === id);
  const activeLayer = () => shownNow().find((layer) => layer.id === active && !layer.adjustment);
  /** The topmost raster layer, which becomes active when the active node goes. */
  const topLayer = () => rasters(nodes).at(-1)!.id;
  const pixelBytes = (source = nodes) => {
    let total = 0;
    for (const tiles of planes(source).values()) {
      for (const tile of tiles.values()) {
        total += tile.byteLength;
      }
    }
    return total;
  };
  const tileCount = () => [...planes(nodes).values()].reduce((n, tiles) => n + tiles.size, 0);
  /** The paint target; see `activeTarget`. */
  const target = (): ActiveTarget => {
    const current = node(active);
    if (maskTarget && current?.mask) {
      return { type: 'mask', id: current.mask.id };
    }

    return current?.kind === 'group' || current?.adjustment || (current && drawnFromContent(current)) ? { type: 'none' } : { type: 'pixels' };
  };
  /** Where a new node goes that names no place: the top of the frame the active node is in, or else of the root. */
  const defaultPlace = (): LayerPlace => ({ parentId: enclosingFrame(nodes, active)?.id ?? null, side: 'above' });
  /** Records a change of the tree whose infos were `before`, the active node `activeBefore`, and its tile changes. */
  const recordChange = (before: LayerInfo[], activeBefore: string, maskBefore: boolean, tiles: TileChange[]) => {
    record({
      before,
      after: info(),
      activeBefore,
      activeAfter: active,
      maskBefore,
      maskAfter: maskTarget,
      tiles,
      bytes: tileBytes(tiles)
    });
  };
  return {
    /** Selects a retained history state without changing current pixels or undo/redo position.
     * Selected immutable versions stay pinned even if their undo entry is pruned or branched away.
     */
    selectHistorySource(id: number) {
      if (id === historySource.id) return;
      const states = [baseHistoryId, ...undo.map((entry) => entry.id), ...[...redo].reverse().map((entry) => entry.id)];
      const target = states.indexOf(id);
      if (target < 0) throw new Error('This history state is no longer available.');
      let snapshot = cloneLayers(historyLayers(nodes));
      for (let index = undo.length; index > target; index--)
        snapshot = projectHistory(snapshot, undo[index - 1]!, 'before');
      for (let index = undo.length; index < target; index++)
        snapshot = projectHistory(snapshot, redo[redo.length - 1 - (index - undo.length)]!, 'after');
      historySource = { id, label: id === 0 ? 'Opened document' : `State ${id}`, layers: snapshot };
      advanceLayers();
    },
    /** Borrowed read-only source for the active tool; an absent layer cannot be restored from that state. */
    historySourceLayer(id: string) {
      return historySource.layers.find((layer) => layer.id === id);
    },
    /** Structured-cloneable session handoff; tile versions also participate in persist/GC. */
    historySourceSnapshot(): HistorySource {
      return { ...historySource, layers: cloneLayers(historySource.layers) };
    },
    /** Restores a process-owned handoff after document loading, not data from an imported paint file. */
    restoreHistorySource(source: HistorySource) {
      historySource = { ...source, layers: cloneLayers(source.layers) };
      nextHistoryId = Math.max(nextHistoryId, source.id) + 1;
      baseHistoryId = nextHistoryId;
      advanceLayers();
    },
    /** Replaces resident snapshots with immutable disk references, including history. */
    persist(capture: (pixels: TileData) => TileData) {
      const captureAll = (tiles: Map<string, TileData>) => {
        for (const [key, pixels] of tiles) tiles.set(key, capture(pixels));
      };
      const captured = <Cut extends { pieces: readonly TileData[] }>(cut: Cut) => ({ ...cut, pieces: cut.pieces.map(capture) });
      for (const { nodes, historySource, undo, redo } of [level(), ...outer]) {
        [...planes(nodes).values(), ...historySource.layers.map((layer) => layer.tiles)].forEach(captureAll);
        for (const entry of [...undo, ...redo])
          for (const tile of entry.tiles) {
            if (tile.before) tile.before = capture(tile.before);
            if (tile.after) tile.after = capture(tile.after);
          }
      }

      psdSource = psdSource && captured(psdSource);
      outer = outer.map((level) => ({ ...level, ...(level.psdSource && { psdSource: captured(level.psdSource) }) }));
      brushImages = new Map([...brushImages].map(([id, image]) => [id, captured(image)]));
      pictures = new Map([...pictures].map(([id, { contents, ...picture }]) => {
        [...planes(contents?.nodes ?? []).values()].forEach(captureAll);
        return [id, {
          ...captured(picture),
          ...(contents && { contents: { ...contents, ...(contents.psdSource && { psdSource: captured(contents.psdSource) }) } })
        }];
      }));
    },
    /**
     * Puts the tiles `to` in place of `from`, which only showed about the same (see `isRough`), in the layer and in every
     * step that brings them back; undefined where nothing is painted. `shapes` does so with the list of its strokes, which say
     * where they paint now. The drawing stays as it is, so there is no step for it.
     */
    settleTiles(
      layerId: string, settled: readonly { key: string; from: TileData | undefined; to: TileData | undefined }[],
      shapes?: { from: readonly VectorShape[]; to: readonly VectorShape[] }
    ) {
      const byKey = new Map(settled.map((tile) => [tile.key, tile]));
      const is = (tile: TileData | undefined, from: TileData | undefined) => tile === from || (!!tile && !!from && !(tile instanceof Uint8Array) && !(from instanceof Uint8Array) && tile.storageId === from.storageId);
      nodes = nodes.map((node) => {
        if (node.id !== layerId || node.kind === 'group') {
          return node;
        }

        const tiles = new Map(node.tiles);
        for (const { key, from, to } of settled) {
          if (is(tiles.get(key), from)) {
            if (to) {
              tiles.set(key, to);
            } else {
              tiles.delete(key);
            }
          }
        }

        return { ...node, tiles, ...(shapes && node.shapes === shapes.from && { shapes: shapes.to }) };
      });
      const named = (infos: LayerInfo[]) => infos.map((info) => (
        shapes && info.id === layerId && info.kind !== 'group' && info.shapes === shapes.from ? { ...info, shapes: shapes.to } : info
      ));
      // One that was not changed before is part of the latest step now, which takes it back too.
      const latest = undo.at(-1);
      for (const { key, from, to } of settled) {
        if (latest && !(from && isRough(from))) {
          const own = latest.tiles.find((change) => change.layerId === layerId && change.key === key);
          if (own) {
            own.after = to;
          } else {
            latest.tiles.push({ layerId, key, before: from, after: to });
          }
        }
      }

      for (const entry of [...undo, ...redo]) {
        for (const change of entry.tiles) {
          const settling = change.layerId === layerId ? byKey.get(change.key) : undefined;
          const own = settling?.from && isRough(settling.from) ? settling : undefined;
          for (const side of ['before', 'after'] as const) {
            if (own && is(change[side], own.from)) {
              change[side] = own.to;
            }
          }
        }

        entry.before = named(entry.before);
        entry.after = named(entry.after);
        const bytes = tileBytes(entry.tiles);
        historyBytes += bytes - entry.bytes;
        entry.bytes = bytes;
      }

      advanceLayers();
    },
    /** Current, undoable and selected-source versions that must survive storage garbage collection. */
    *snapshots(): Generator<TileData> {
      for (const { nodes, historySource, undo, redo, psdSource } of [level(), ...outer]) {
        for (const tiles of [...planes(nodes).values(), ...historySource.layers.map((layer) => layer.tiles)])
          yield* tiles.values();
        for (const entry of [...undo, ...redo])
          for (const tile of entry.tiles) {
            if (tile.before) yield tile.before;
            if (tile.after) yield tile.after;
          }
        yield* psdSource?.pieces ?? [];
      }

      for (const { pieces } of [...brushImages.values(), ...pictures.values()]) {
        yield* pieces;
      }

      for (const { contents } of pictures.values()) {
        for (const tiles of planes(contents?.nodes ?? []).values()) {
          yield* tiles.values();
        }

        yield* contents?.psdSource?.pieces ?? [];
      }
    },
    /**
     * The layer tree: raster layers and folders in canonical order (see `layerTree`), each with its own properties.
     * Read-only; change it through `changeLayer`, `commit` and `mergeDown`.
     */
    get nodes(): readonly DocumentNode[] {
      return nodes;
    },
    /**
     * The raster layers bottom to top, in compositing order, as they show on the canvas (see `shownLayers`): a layer
     * inside a hidden folder reads as hidden, a clipped one without a clipping base among its siblings as unclipped,
     * and each names the folders around it that composite on their own. What renders, exports and samples the drawing
     * reads; a layer's own properties are in `nodes`. Without folders, the same objects as `nodes`.
     */
    get layers(): ShownLayer[] {
      return shownNow() as ShownLayer[];
    },
    /**
     * Gives the layers where their effects paint, as `createEffectCoverage` derives it from `nodes`; effects without
     * coverage do not show. Not a change of the drawing. Returns whether `coverage` is another map than before.
     */
    setEffectCoverage(coverage: EffectCoverage) {
      if (coverage === effectCoverage) {
        return false;
      }

      effectCoverage = coverage;
      shown = { nodes, layers: shownLayers(nodes, coverage) };
      return true;
    },
    /** Where the effects of nodes paint, as `setEffectCoverage` last gave it. */
    get effectCoverage() {
      return effectCoverage;
    },
    /** Changes when committed layer state or persisted features change. Preview stamps leave it alone. */
    get revision() {
      return revision;
    },
    /** Revision of the layer state used by pixel edits, previews and live sync. */
    get layerRevision() {
      return layerRevision;
    },
    /** Resumes the source's revision numbers after loading an isolated intent checkpoint. */
    restoreRevisions(next: { document: number; layer: number }) {
      revision = next.document;
      layerRevision = next.layer;
    },
    /** Immutable persisted feature values, including features this runtime does not register. */
    get features(): Readonly<Record<string, unknown>> {
      return features;
    },
    /** Versions a feature change without adding an undo step or invalidating the pixel preview. */
    setFeature(id: string, next: unknown, legacy = false) {
      const serialize = legacy ? JSON.stringify : canonicalJson;
      if (Object.hasOwn(features, id) && serialize(features[id]) === serialize(next)) {
        return false;
      }

      features = Object.freeze({ ...features, ...snapshotFeatures({ [id]: next }) });
      // Version 1 tapes used unversioned feature changes. Their selection commands refer to those revisions.
      if (!legacy) {
        revision++;
      }
      return true;
    },
    /** Id of the active node: the raster layer strokes paint on, or a folder, which nothing paints on. */
    get activeId() {
      return active;
    },
    /** The active node, raster layer or folder, with its own properties. */
    get activeNode(): DocumentNode {
      return node(active)!;
    },
    /** The active raster layer as it shows (see `layers`), or undefined while a folder is active. */
    get activeLayer(): Layer | undefined {
      return activeLayer();
    },
    /**
     * What strokes and pixel edits change: the active raster layer's `pixels`, the active node's `mask` (by mask id),
     * or `none` while a folder without its mask as the target is active. `select` with a `target` chooses it; a node
     * that loses its mask goes back to its pixels.
     */
    get activeTarget(): ActiveTarget {
      return target();
    },
    /** The active node's mask while it is the paint target (see `activeTarget`), with its tiles. */
    get activeMask(): LayerMask | undefined {
      return maskTarget ? node(active)?.mask : undefined;
    },
    /**
     * The active raster layer as it shows (see `layers`). Throws while a folder is active: code that may run then
     * reads `activeLayer`.
     */
    get active(): Layer {
      const layer = activeLayer();
      if (!layer) {
        throw new Error(
          node(active)?.kind === 'group'
            ? 'A folder is selected; select a layer to paint on.'
            : 'An adjustment is selected; select a layer with pixels to paint on.'
        );
      }

      return layer;
    },
    /** Node `id` with its own properties, if the drawing has it. */
    node,
    get historyBytes() {
      return historyBytes;
    },
    /** Returns a lightweight snapshot for the UI; never sends pixels over this interface. */
    state() {
      const layer = activeLayer();
      return {
        revision,
        layerRevision,
        historySource: { id: historySource.id, label: historySource.label },
        historyCurrentId: undo.at(-1)?.id ?? baseHistoryId,
        historyStates: [
          { id: baseHistoryId, label: baseHistoryId === 0 ? 'Opened document' : `State ${baseHistoryId}` },
          ...[...undo, ...[...redo].reverse()].map((entry) => ({ id: entry.id, label: `State ${entry.id}` }))
        ],
        /**
         * The raster layers bottom to top, in compositing order, each with its own properties, `parentId` naming its
         * folder; `tileCount` is the number of tiles holding paint, 0 for an empty layer. Folders are in `nodes`.
         */
        layers: rasters(nodes).map((raster) => {
          const { kind: _kind, ...state } = nodeState(raster) as RasterState;
          return state;
        }),
        /**
         * The layer tree in canonical order (see `layerTree`): raster layers and folders, told apart by `kind`. A node
         * with a mask carries its properties and `tileCount`, never its tiles.
         */
        nodes: nodes.map(nodeState),
        /** The active node: a raster layer, or a folder, which strokes and pixel edits cannot change. */
        activeId: active,
        /** What strokes and pixel edits change; see the document's `activeTarget`. */
        activeTarget: target(),
        /**
         * Whether strokes and pixel edits can change the paint target: the pixels of a raster layer that shows, itself
         * and every folder it is in visible, or the mask of a node that shows. Strokes on anything else are ignored,
         * and pixel edits refused.
         */
        activePaintable: maskTarget ? nodeShows(nodes, active) : !!layer?.visible && !drawnFromContent(layer),
        /**
         * The contents of a smart object that are open, which all of this is about, whether the view shows them in their
         * place in the drawing around them, and how many levels deep they are.
         */
        ...(outer.length && { contents: { ...outer.at(-1)!.open, inPlace: !!cameraWithin(outer.at(-1)!.open.camera, this.openObject!), depth: outer.length } }),
        /** Layers blend in linear light ("Smooth color") rather than in encoded sRGB; see `setLinearBlending`. */
        linearBlending,
        canUndo: undo.length > 0,
        canRedo: redo.length > 0,
        pixelBytes: pixelBytes(),
        tileCount: tileCount()
      };
    },
    /**
     * Commits pixels and an optional new raster layer, which goes right above the active node in the same folder, or
     * into the active frame, as one atomic history entry. `content` gives a layer its next shapes, whose pixels `tiles`
     * has, or says where the text of a Photoshop document went with them; pixels without it make it an ordinary layer.
     * Several say so of a layer each.
     * `hides` is a layer that no longer shows, as the added one stands in for it.
     *
     * Several layers and folders may be added at once, with their masks: the first goes where one would, and any other
     * is in a folder before it, on top of those that are there already. The topmost raster layer becomes the active one.
     */
    commit(tiles: TileChange[], added?: RasterInfo | readonly LayerInfo[], content?: LayerContent | readonly LayerContent[], hides?: string) {
      const contents = new Map((Array.isArray(content) ? content as readonly LayerContent[] : content ? [content as LayerContent] : []).map((content) => [content.layerId, content]));
      if (!tiles.length && !contents.size) return;
      const addedNodes: readonly LayerInfo[] = !added ? [] : isList(added) ? added : [unmasked(added)];
      if (addedNodes.length && (rasters(nodes).length + rasters(addedNodes).length > MAX_LAYERS || addedNodes.some(({ id }) => node(id))))
        throw new Error(`Cannot add this layer. A drawing can contain at most ${MAX_LAYERS} unique layers.`);
      const masks = maskOwners([...nodes.map(nodeInfo), ...addedNodes]);
      tiles = tiles.map((tile) => {
        const mask = masks.get(tile.layerId)?.mask;
        return {
          ...tile,
          after: mask
            ? maskTile(tile.after, mask.outside)
            : tile.after instanceof Uint8Array
              ? packTile(tile.after)
              : tile.after
        };
      });
      // Paged documents only limit tile count. A single stroke must not scan every stored version.
      const count =
        tileCount() + tiles.reduce((n, tile) => n + Number(Boolean(tile.after)) - Number(Boolean(tile.before)), 0);
      const exceedsBytes = !paged &&
        pixelBytes() + tiles.reduce((n, tile) => n + (tile.after?.byteLength ?? 0) - (tile.before?.byteLength ?? 0), 0) >
          MAX_DOCUMENT_BYTES;
      if (count > MAX_DOCUMENT_TILES || exceedsBytes) {
        throw new Error(
          'The drawing reached its storage budget. The last stroke was not added. Save your drawing before freeing space.'
        );
      }

      const entry: Omit<HistoryEntry, 'id'> = {
        before: info(),
        after: info(),
        activeBefore: active,
        activeAfter: active,
        maskBefore: maskTarget,
        maskAfter: maskTarget,
        tiles,
        bytes: tileBytes(tiles)
      };
      const painted = new Set(tiles.map(({ layerId }) => layerId));
      entry.after = entry.after.map((info) => {
        const next = painted.has(info.id) ? withoutContent(info) : info;
        const content = contents.get(info.id);
        if (!content) {
          return next;
        }

        return ('shapes' in content
          ? withLook(
              { ...withoutOriginal(next), shapes: content.shapes, ...((info as Layer).strokes && { strokes: true }) } as Layer,
              content.look ?? (info as Layer).shapeLook
            )
          : 'smartObject' in content
            ? { ...withoutContent(next), smartObject: content.smartObject }
            : { ...next, psd: { ...info.psd, content: 'text', text: content.text, placed: true } }) as LayerInfo;
      }).map((info) => (info.id === hides ? { ...info, visible: false } : info));
      if (addedNodes.length) {
        const anchor = node(active)!;
        const tree = editLayerTree(entry.after);
        addedNodes.forEach((one, index) => tree.insert(
          one,
          index
            ? { parentId: one.parentId ?? null, side: 'above' }
            : anchor.kind === 'group' && anchor.frame
              ? { parentId: anchor.id, side: 'above' }
              : { parentId: anchor.parentId ?? null, anchorId: anchor.id, side: 'above' }
        ));
        entry.after = tree.result();
        checkMasks(entry.after);
        checkFrames(entry.after);
        entry.activeAfter = (rasters(addedNodes).at(-1) ?? addedNodes[0]!).id;
        entry.maskAfter = false;
      }
      apply({ ...entry, id: nextHistoryId + 1 }, 'after');
      record(entry);
    },
    /**
     * Changes the layer tree or a node's properties as a single undoable action; see {@link LayerAction}. Validates
     * before changing anything: a command that cannot apply throws, or does nothing where `LayerAction` says so, and
     * then records no undo step. Selection itself is not history.
     */
    changeLayer(action: LayerAction) {
      if (action.type === 'select') {
        const selected = node(action.id);
        if (selected) {
          active = action.id;
          maskTarget = action.target === 'mask' && !!selected.mask;
          advanceLayers();
        }
        return;
      }
      const before = info(),
        activeBefore = active,
        maskBefore = maskTarget;
      const tiles: TileChange[] = [];
      let next: DocumentNode[] = nodes;
      switch (action.type) {
        case 'add':
        case 'add-group': {
          const created =
            action.type === 'add'
              ? newLayer(allocateId(), `Layer ${rasters(nodes).length + 1}`)
              : newGroup(allocateId(), `Group ${folders(nodes).length + 1}`);
          if (action.type === 'add' && action.patch) {
            const { strokes, ...patch } = action.patch;
            checkPatch(created, patch);
            Object.assign(created, patch, strokes && { strokes, shapes: [], name: `Strokes ${rasters(nodes).length + 1}` });
          }
          checkCapacity(nodes, created.kind === 'group' ? 0 : 1, created.kind === 'group' ? 1 : 0);
          const tree = editLayerTree(nodes);
          tree.insert(created, action.place ?? defaultPlace());
          next = tree.result();
          active = created.id;
          break;
        }
        case 'update': {
          const current = node(action.id);
          if (!current) return;
          checkPatch(current, action.patch);
          const patch = action.patch.effects
            ? { ...action.patch, effects: orderEffects(action.patch.effects) }
            : action.patch;
          next = nodes.map((node) => (node.id === action.id ? ({ ...node, ...patch } as DocumentNode) : node));
          break;
        }
        case 'merge-down':
          throw new Error('Merge layers through the runtime, which reads their pixels.');
        case 'duplicate': {
          const ids = subtreeIds(nodes, action.id);
          if (!ids.length) return;
          const copied = ids.map((id) => node(id)!);
          checkCapacity(nodes, rasters(copied).length, folders(copied).filter((folder) => !folder.frame).length);
          const copiedPlanes = [...planes(copied).values()];
          const copiedTiles = copiedPlanes.reduce((n, tiles) => n + tiles.size, 0);
          if (
            tileCount() + copiedTiles > MAX_DOCUMENT_TILES ||
            (!paged && pixelBytes() + pixelBytes(copied) > MAX_DOCUMENT_BYTES)
          ) {
            throw new Error('The drawing reached its storage budget. The layer was not duplicated.');
          }

          const fresh = new Map(ids.map((id) => [id, allocateId()]));
          // Tile versions are immutable, so the copies share them until either layer is painted.
          const copies = copied.map((source): DocumentNode => {
            const top = source.id === action.id;
            const placed = withParent(
              { ...source, id: fresh.get(source.id)!, name: top ? `${source.name} copy` : source.name },
              top ? source.parentId : fresh.get(source.parentId!)
            );
            const mask = placed.mask && { ...placed.mask, id: allocateId(), tiles: new Map(placed.mask.tiles) };
            const copy = mask ? { ...placed, mask } : placed;
            return copy.kind === 'group' ? copy : { ...copy, tiles: new Map(copy.tiles) };
          });
          for (const [layerId, planeTiles] of planes(copies))
            for (const [key, after] of planeTiles) tiles.push({ layerId, key, before: undefined, after });
          // Right after the source's subtree, which ends with the source, the copy is its sibling right above it.
          const end = nodes.findIndex((node) => node.id === action.id) + 1;
          next = [...nodes.slice(0, end), ...copies, ...nodes.slice(end)];
          active = fresh.get(action.id)!;
          break;
        }
        case 'move': {
          const current = node(action.id);
          if (!current) return;
          const tree = editLayerTree(nodes);
          const parentId = current.parentId ?? null;
          const siblings = tree.children(parentId);
          const anchorId = siblings[siblings.indexOf(action.id) + action.direction];
          if (anchorId === undefined) return;
          tree.move(action.id, { parentId, anchorId, side: action.direction > 0 ? 'above' : 'below' });
          next = tree.result();
          break;
        }
        case 'reorder': {
          const current = node(action.id);
          if (!current || !Number.isInteger(action.index)) return;
          const tree = editLayerTree(nodes);
          const parentId = current.parentId ?? null;
          const siblings = tree.children(parentId);
          const index = siblings.indexOf(action.id);
          if (index === action.index || action.index < 0 || action.index >= siblings.length) return;
          // Past its old place, the layer lands above the sibling now at `index`; otherwise below it.
          const anchorId = siblings[action.index]!;
          tree.move(action.id, { parentId, anchorId, side: action.index > index ? 'above' : 'below' });
          next = tree.result();
          break;
        }
        case 'relocate': {
          const current = node(action.id);
          if (!current) return;
          if (action.clipping !== undefined) checkPatch(current, { clipping: action.clipping });
          const tree = editLayerTree(nodes);
          tree.move(action.id, { parentId: action.parentId, anchorId: action.anchorId, side: action.side });
          next = tree.result();
          if (action.clipping !== undefined && !!current.clipping !== action.clipping) {
            next = next.map((node) =>
              node.id === action.id ? ({ ...node, clipping: action.clipping } as DocumentNode) : node
            );
          }
          break;
        }
        case 'group': {
          const members = outermost(nodes, action.ids);
          if (!members.length) return;
          checkCapacity(nodes, 0, 1);
          const top = node(members.at(-1)!)!;
          const group = newGroup(allocateId(), `Group ${folders(nodes).length + 1}`);
          const tree = editLayerTree(nodes);
          tree.insert(group, { parentId: top.parentId ?? null, anchorId: top.id, side: 'above' });
          // Bottom first, each member goes on top of the ones before it, keeping their order.
          for (const id of members) tree.move(id, { parentId: group.id, side: 'above' });
          next = tree.result();
          active = group.id;
          break;
        }
        case 'add-frame': {
          const members = outermost(nodes, action.ids ?? []);
          if (action.ids && !members.length) return;
          const layer = members.length ? undefined : newLayer(allocateId(), `Layer ${rasters(nodes).length + 1}`);
          if (layer) checkCapacity(nodes, 1, 0);
          // What a frame holds composites on its own, so that nothing in it reaches the drawing around the frame.
          const frame: LayerGroup = {
            ...newGroup(allocateId(), action.name ?? nextFrameName(nodes)),
            blend: 'normal',
            frame: layerFrameSchema.parse(action.frame)
          };
          const tree = editLayerTree(nodes);
          const top = members.length ? ancestors(nodes, members.at(-1)!).at(-1)! : undefined;
          tree.insert(frame, { parentId: null, ...(top ? { anchorId: top.id } : {}), side: 'above' });
          if (layer) tree.insert(layer, { parentId: frame.id, side: 'above' });
          for (const id of members) tree.move(id, { parentId: frame.id, side: 'above' });
          next = tree.result();
          // The frame is worked in at once, on the active layer when that is one of its own.
          if (!subtreeIds(next, frame.id).includes(active)) active = layer?.id ?? members.at(-1)!;
          break;
        }
        case 'move-frame':
          throw new Error('Move a frame through the runtime, which reads its pixels.');
        case 'ungroup': {
          const groups = ('ids' in action ? action.ids : [action.id]).map(node);
          const tree = editLayerTree(nodes);
          for (const group of groups) {
            if (group?.kind !== 'group') return;
            const children = [...tree.children(group.id)];
            // Bottom first, each child goes right below the folder, so they keep their order in its place.
            for (const id of children)
              tree.move(id, { parentId: group.parentId ?? null, anchorId: group.id, side: 'below' });
            tree.remove(group.id);
            // The folder's mask goes with it; its tiles stay in the step, so undo brings it back.
            if (group.mask) removedTiles(group.mask.id, group.mask.tiles, tiles);
            if (active === group.id) active = children.at(-1) ?? '';
          }
          next = tree.result();
          break;
        }
        case 'clip-frames': {
          const ids = new Set(action.ids);
          next = nodes.map((node) => (
            node.kind === 'group' && node.frame && ids.has(node.id) ? { ...node, frame: { ...node.frame, clips: action.clips } } : node
          ));
          break;
        }
        case 'delete': {
          const roots = outermost(nodes, 'ids' in action ? action.ids : [action.id]);
          const removed = new Set(roots.flatMap((id) => subtreeIds(nodes, id)));
          next = nodes.filter((node) => !removed.has(node.id));
          // A drawing keeps at least one raster layer.
          if (!removed.size || !rasters(next).length) return;
          for (const [layerId, planeTiles] of planes(nodes.filter((node) => removed.has(node.id))))
            removedTiles(layerId, planeTiles, tiles);
          break;
        }
        case 'add-mask': {
          const current = node(action.id);
          if (!current) return;
          if (current.mask) throw new Error('This layer already has a mask.');
          const mask = newMask(allocateId());
          next = nodes.map((node) => (node.id === action.id ? ({ ...node, mask } as DocumentNode) : node));
          active = action.id;
          maskTarget = true;
          break;
        }
        case 'update-mask': {
          const current = node(action.id);
          if (!current?.mask) throw new Error('This layer has no mask.');
          checkMaskPatch(action.patch);
          const mask = { ...current.mask, ...action.patch };
          next = nodes.map((node) => (node.id === action.id ? ({ ...node, mask } as DocumentNode) : node));
          break;
        }
        case 'delete-mask': {
          const current = node(action.id);
          if (!current?.mask) return;
          removedTiles(current.mask.id, current.mask.tiles, tiles);
          next = nodes.map((node) => (node.id === action.id ? withoutMask(node) : node));
          break;
        }
        case 'rasterize': {
          const current = node(action.id);
          if (!current || current.kind === 'group' || !(current.shapes || current.smartObject)) return;
          next = nodes.map((node) => (node.id === action.id ? withoutContent(node) : node));
          break;
        }
        case 'apply-mask':
          throw new Error('Apply a mask through the runtime, which reads its pixels.');
        case 'add-adjustment':
        case 'adjust':
          throw new Error('Change adjustments through the runtime, which makes their colors.');
      }
      try {
        checkFrames(next);
      } catch (error) {
        maskTarget = maskBefore;
        active = activeBefore;
        throw error;
      }

      if (next === nodes || sameNodes(next, nodes)) {
        maskTarget = maskBefore;
        active = activeBefore;
        return;
      }
      nodes = next;
      if (!node(active)) active = topLayer();
      if (!node(active)?.mask) maskTarget = false;
      recordChange(before, activeBefore, maskBefore, tiles);
    },
    /**
     * Applies the mask of raster layer `id` as one undoable change: `masked` holds the layer's new pixels for every
     * tile whose pixels the mask changes (`maskPixels`; `undefined` removes the tile), and the mask is removed. The
     * layer stays active and goes back to painting its pixels. Throws for a folder or a layer without a mask.
     */
    applyMask(id: string, masked: ReadonlyMap<string, TileData | undefined>) {
      const layer = node(id);
      if (layer?.kind === 'group' || !layer?.mask) throw new Error('Only a raster layer with a mask can apply it.');
      const before = info(),
        activeBefore = active,
        maskBefore = maskTarget;
      const tiles: TileChange[] = [];
      for (const [key, pixels] of masked) {
        tiles.push({ layerId: id, key, before: layer.tiles.get(key), after: pixels instanceof Uint8Array ? packTile(pixels) : pixels });
      }

      removedTiles(layer.mask.id, layer.mask.tiles, tiles);
      for (const change of tiles) {
        if (change.layerId !== id) continue;
        if (change.after) layer.tiles.set(change.key, change.after);
        else layer.tiles.delete(change.key);
      }

      nodes = nodes.map((node) => (node.id === id ? withoutContent(withoutMask(node)) : node));
      if (active === id) maskTarget = false;
      recordChange(before, activeBefore, maskBefore, tiles);
    },
    /**
     * Adds an adjustment layer named `name`, recoloring what is below through `table`, made of `settings`, and makes it
     * active, as one undo step. It goes to `place`, or to the top of the active frame or the root, and is clipped to the layer or folder
     * below it with `clipping`.
     */
    addAdjustment(
      { name, settings, table }: { name: string; settings: AdjustmentSettings; table: ColorTable },
      place?: LayerPlace,
      clipping?: boolean
    ) {
      checkCapacity(nodes, 1, 0);
      const before = info(),
        activeBefore = active,
        maskBefore = maskTarget;
      const layer: Layer = {
        ...newLayer(allocateId(), name),
        ...(clipping ? { clipping } : {}),
        adjustment: table,
        adjustmentSettings: settings
      };
      const tree = editLayerTree(nodes);
      tree.insert(layer, place ?? defaultPlace());
      nodes = tree.result();
      active = layer.id;
      maskTarget = false;
      recordChange(before, activeBefore, maskBefore, []);
    },
    /**
     * Gives adjustment layer `id` the colors `table`, made of `settings`, as one undo step. Throws for a layer that is
     * no adjustment.
     */
    setAdjustment(id: string, settings: AdjustmentSettings, table: ColorTable) {
      const layer = node(id);
      if (!layer || layer.kind === 'group' || !layer.adjustment) throw new Error('Only an adjustment has settings.');
      const before = info();
      nodes = nodes.map((node) =>
        node.id === id ? ({ ...node, adjustment: table, adjustmentSettings: settings } as DocumentNode) : node
      );
      recordChange(before, active, maskTarget, []);
    },
    /**
     * Merges the raster layer `upperId` into the raster layer right below it in the same folder as one undoable
     * change. `merged` holds the lower layer's new pixels for every tile that changes (`mergeTilePixels`; `undefined`
     * removes the tile): every tile the upper layer covers and, when the lower layer has an enabled mask, every tile of
     * the lower layer, since the merge bakes enabled masks into the pixels. Both layers' masks go, enabled or not; their
     * tiles stay in the step for undo. The lower layer keeps its name, visibility and blend mode and becomes active,
     * painting its pixels. Its opacity, Fill and effects are in the merged pixels, so they reset, except that a base
     * merged with a layer that blends as one with it (`blendsWithClipped`) keeps its opacity and Fill. Throws when no raster sibling
     * is right below, as for the bottom layer of a folder or a folder below.
     */
    mergeDown(upperId: string, merged: ReadonlyMap<string, TileData | undefined>) {
      const upper = node(upperId),
        lower = siblingBelow(nodes, upperId);
      if (!upper || upper.kind === 'group' || !lower || lower.kind === 'group' || lower.adjustment)
        throw new Error('There is no layer below to merge into.');
      const keeps = !!upper.clipping && !lower.clipping && blendsWithClipped(lower);
      const before = info(),
        activeBefore = active,
        maskBefore = maskTarget;
      const tiles: TileChange[] = [];
      for (const [key, pixels] of merged) {
        tiles.push({ layerId: lower.id, key, before: lower.tiles.get(key), after: pixels instanceof Uint8Array ? packTile(pixels) : pixels });
      }

      for (const [key, pixels] of upper.tiles) tiles.push({ layerId: upper.id, key, before: pixels, after: undefined });
      if (upper.mask) removedTiles(upper.mask.id, upper.mask.tiles, tiles);
      if (lower.mask) removedTiles(lower.mask.id, lower.mask.tiles, tiles);
      for (const change of tiles) {
        if (change.layerId !== lower.id) continue;
        if (change.after) lower.tiles.set(change.key, change.after);
        else lower.tiles.delete(change.key);
      }

      nodes = nodes
        .filter((node) => node.id !== upperId)
        .map((node) => {
          if (node.id !== lower.id) {
            return node;
          }

          const { fill, effects: _effects, ...kept } = withoutContent(withoutMask(node));
          return (keeps ? { ...kept, ...(fill === undefined ? {} : { fill }) } : { ...kept, opacity: 1 }) as DocumentNode;
        });
      active = lower.id;
      maskTarget = false;
      recordChange(before, activeBefore, maskBefore, tiles);
    },
    /**
     * Moves frames, each by its `dx` and `dy` whole pixels, as one undoable change. `moved` holds, by plane id (see
     * `planes`), all tiles that the pixels and masks in the frame have in their new place (`shiftTiles`). Returns the
     * changed tiles. Throws for a node that is no frame and for a move the drawing's storage cannot hold.
     */
    moveFrame(
      moves: readonly { id: string; dx: number; dy: number }[],
      moved: ReadonlyMap<string, ReadonlyMap<string, TileData>>
    ): readonly TileChange[] {
      const before = info();
      const next = new Map<string, LayerFrame>();
      /** The frame that each node that moves is in, or is, and how far that goes. */
      const inside = new Map<string, { frame: LayerFrame; dx: number; dy: number }>();
      for (const { id, dx, dy } of moves) {
        const shifted = ({ left, top }: { left: number; top: number }) => ({ left: left + dx, top: top + dy });
        const target = node(id);
        if (target?.kind !== 'group' || !target.frame) throw new Error('Only a frame can move with its layers.');
        const { frame } = target;
        next.set(id, layerFrameSchema.parse({
          ...frame,
          ...shifted(frame),
          ...(frame.psdCorner ? { psdCorner: shifted(frame.psdCorner) } : {})
        }));
        for (const own of subtreeIds(nodes, id)) inside.set(own, { frame, dx, dy });
      }

      const tiles: TileChange[] = [];
      const byPlane = planes(nodes);
      for (const [layerId, after] of moved) {
        const current = byPlane.get(layerId)!;
        for (const key of new Set([...current.keys(), ...after.keys()])) {
          if (current.get(key) !== after.get(key)) {
            tiles.push({ layerId, key, before: current.get(key), after: after.get(key) });
          }
        }
      }

      const added = tiles.reduce((count, { before, after }) => count + Number(!!after) - Number(!!before), 0);
      if (tileCount() + added > MAX_DOCUMENT_TILES) {
        throw new Error('The drawing reached its storage budget. The frame was not moved.');
      }

      for (const { layerId, key, after } of tiles) {
        const current = byPlane.get(layerId)!;
        if (after) current.set(key, after);
        else current.delete(key);
      }

      nodes = nodes.map((node) => {
        if (next.has(node.id)) {
          return { ...node, frame: next.get(node.id) } as LayerGroup;
        }

        const own = inside.get(node.id);
        if (!own) {
          return node;
        }

        const { frame, dx, dy } = own;

        // Text and the like keep their place in the Photoshop document only in the frame that has its canvas.
        const moved = frame.psdCorner ? node : withoutOriginal(node);
        if (moved.psd?.text) {
          return { ...moved, psd: { ...moved.psd, text: movePsdText(moved.psd.text, [1, 0, 0, 1, dx, dy]) } };
        }

        if (moved.kind !== 'group' && moved.smartObject) {
          const [a, b, c, d, e, f, g, h, i] = moved.smartObject.matrix;
          return { ...moved, smartObject: { ...moved.smartObject, matrix: [a + dx * g, b + dx * h, c + dx * i, d + dy * g, e + dy * h, f + dy * i, g, h, i] as const } };
        }

        return moved.kind !== 'group' && moved.shapes
          ? { ...moved, shapes: moved.shapes.map((shape) => moveShapeBy(shape, dx, dy)) }
          : moved;
      });
      recordChange(before, active, maskTarget, tiles);
      return tiles;
    },
    /** Restores exact snapshots, avoiding nondeterministic GPU replay during undo.
     * Returns the replaced tiles so pixel caches can reload only those, or undefined when nothing was undone.
     */
    undo(): readonly TileChange[] | undefined {
      const entry = undo.pop();
      if (entry) {
        apply(entry, 'before');
        redo.push(entry);
        advanceLayers();
      }

      return entry?.tiles;
    },
    /**
     * Replaces an interactive edit's latest step, or removes it when the replacement is empty.
     * A rejected replacement preserves the original pixels, selection, history and revision.
     */
    amendLatest(
      id: number, tiles: TileChange[], layer?: RasterInfo, content?: LayerContent | readonly LayerContent[]
    ): readonly TileChange[] {
      const entry = undo.at(-1);
      if (!entry || entry.id !== id) {
        throw new Error('The drawing changed while this edit was in progress.');
      }

      const selected = active;
      const paintingMask = maskTarget;
      undo.pop();
      historyBytes -= entry.bytes;
      apply(entry, 'before', false);
      try {
        if (tiles.length || content) {
          this.commit(tiles, layer, content);
        } else {
          touchPsdLayers(psdIdentity, entry);
          advanceLayers();
        }
      } catch (error) {
        apply(entry, 'after', false);
        active = selected;
        maskTarget = paintingMask;
        undo.push(entry);
        historyBytes += entry.bytes;
        throw error;
      }

      return entry.tiles;
    },
    /** Id of the latest undoable entry, or `undefined` when there is none. */
    get latestHistoryId(): number | undefined {
      return undo.at(-1)?.id;
    },
    /**
     * The undoable steps, newest first, as read-only views of their tile changes; redo steps are not included. A step
     * that changed only layer properties or order has no changes. Tile data may be paged out: read it through storage.
     */
    undoSteps(): readonly HistoryStep[] {
      return undo.map((entry) => ({ id: entry.id, changes: entry.tiles })).reverse();
    },
    /** Reapplies the same snapshots that were originally committed; returns them like {@link undo}. */
    redo(): readonly TileChange[] | undefined {
      const entry = redo.pop();
      if (entry) {
        apply(entry, 'after');
        undo.push(entry);
        advanceLayers();
      }

      return entry?.tiles;
    },
    /**
     * Copies creation facts and stable layer identities in the document model. Each export adds only current save
     * facts; the flat initializer does not accumulate earlier PSD saved events. Legacy imports get a new identity.
     */
    psdIdentity(): PsdDocumentIdentity {
      for (const layer of rasters(nodes)) {
        if (!Object.hasOwn(psdIdentity.layers, layer.id)) {
          Object.defineProperty(psdIdentity.layers, layer.id, {
            value: { id: psdIdentity.nextLayerId++, time: Date.parse(psdIdentity.creation.when) / 1000 },
            writable: true,
            enumerable: true,
            configurable: true
          });
        }
      }

      return structuredClone(psdIdentity);
    },
    /** The Photoshop document the drawing was opened from, which the nodes' `psd` refers to; none for other drawings. */
    get psdSource(): PsdSource | undefined {
      return psdSource;
    },
    /**
     * The images of the brushes that strokes of the drawing are painted with, by the ids the strokes name them with.
     * Those that no stroke names any more stay until {@link neededBrushImages} leaves them out.
     */
    get brushImages(): ReadonlyMap<string, BrushImage> {
      return brushImages;
    },
    /** Those that strokes of the drawing name, or of a state that undo or redo brings back, for a checkpoint. */
    neededBrushImages(): ReadonlyMap<string, BrushImage> {
      const contents = [...this.neededPictures().values()].flatMap(({ contents }) => (contents ? [contents.nodes] : []));
      const lists = new Set([...nodeLists(), ...contents]
        .flatMap((nodes) => nodes.flatMap((node) => (node.kind !== 'group' && node.strokes ? [node.shapes!] : []))));
      const strokes = new Set([...lists].flatMap((shapes) => shapes));
      const named = new Set([...strokes].flatMap(({ stroke }) => stroke?.brush?.images ?? []));
      return new Map([...brushImages].filter(([id]) => named.has(id)));
    },
    /** Adds `images` to those. It is no step of its own: the strokes that need them are. */
    keepBrushImages(images: ReadonlyMap<string, BrushImage>) {
      brushImages = new Map([...brushImages, ...images]);
    },
    /**
     * The files of the pictures that smart objects show, by the ids those name them with. Those that none names any more
     * stay until {@link neededPictures} leaves them out.
     */
    get pictures(): ReadonlyMap<string, PictureFile> {
      return pictures;
    },
    /**
     * Those that smart objects of the drawing name, or of a state that undo or redo brings back, for a checkpoint, and
     * those that the contents of these name in turn.
     */
    neededPictures(): ReadonlyMap<string, PictureFile> {
      const needed = new Map<string, PictureFile>();
      const visit = (nodes: readonly (DocumentNode | LayerInfo)[]) => {
        for (const node of nodes) {
          const file = node.kind === 'group' ? undefined : node.smartObject?.file;
          const picture = file === undefined || needed.has(file) ? undefined : pictures.get(file);
          if (picture) {
            needed.set(file!, picture);
            visit(picture.contents?.nodes ?? []);
          }
        }
      };
      nodeLists().forEach(visit);
      return needed;
    },
    /** The contents that are open, if any: what this document is about then; see {@link createDocument}. */
    get openContents(): OpenContents | undefined {
      return outer.at(-1)?.open;
    },
    /** Where the smart object whose contents are open lies in the drawing around them, in pixels of the contents. */
    get openObject(): SmartObject | undefined {
      const around = outer.at(-1);
      const layer = around?.nodes.find((node): node is Layer => node.id === around.open.layerId);
      return layer && sizedAs(layer.smartObject!, around!.open);
    },
    /** What shows of the drawing around the open contents, without the smart object itself, and how it blends. */
    get around(): { layers: ShownLayer[]; linearBlending: boolean } | undefined {
      const around = outer.at(-1);
      return around && {
        layers: [...shownLayers(around.nodes.filter(({ id }) => id !== around.open.layerId), around.effectCoverage)],
        linearBlending: around.linearBlending
      };
    },
    /** The whole drawing, whatever is open in it: its nodes, how they show and blend, and the active one. */
    get whole(): { nodes: readonly DocumentNode[]; layers: ShownLayer[]; activeId: string; linearBlending: boolean } {
      const [first] = outer;
      return first
        ? { nodes: first.nodes, layers: [...shownLayers(first.nodes, first.effectCoverage)], activeId: first.active, linearBlending: first.linearBlending }
        : { nodes, layers: [...shownNow()], activeId: active, linearBlending };
    },
    /**
     * Makes the `contents` of smart object `layerId` what is worked on, with an empty history, until `leave`. Not a change
     * of the drawing. `changed` ones are not what the object shows, as they were changed before they were saved. Throws for a layer that is no smart object, and for contents that `replace` would refuse.
     */
    enter(layerId: string, contents: SmartContents, camera: Camera, changed = false) {
      const object = node(layerId);
      if (!object || object.kind === 'group' || !object.smartObject) {
        throw new Error('This layer is no smart object.');
      }

      const inside = orderLayerTree(contents.nodes);
      if (!rasters(inside).length || !inside.some(({ id }) => id === contents.activeId)) {
        throw new Error('Invalid layer identifiers.');
      }

      checkMasks(inside);
      checkFrames(inside);
      const { name, width, height, activeId, psdSource } = contents;
      outer.push({ ...level(), open: { layerId, name, width, height, camera, ...(changed && { changed }) } });
      // The tiles of the stored contents stay as they are: undo may bring them back.
      const copied = inside.map((node): DocumentNode => {
        const mask = node.mask && { mask: { ...node.mask, tiles: new Map(node.mask.tiles) } };
        return node.kind === 'group' ? { ...node, ...mask } : { ...node, ...mask, tiles: new Map(node.tiles) };
      });
      resume({
        nodes: copied, active: activeId, maskTarget: false, ...(psdSource && { psdSource }), linearBlending: contents.linearBlending,
        features: snapshotFeatures(initialFeatures ?? {}), undo: [], redo: [], historyBytes: 0, nextHistoryId: 0, baseHistoryId: 0,
        historySource: { id: 0, label: 'Opened document', layers: cloneLayers(rasters(copied)) }, effectCoverage: new Map()
      });
    },
    /** Whether the open contents are not what the smart object shows any more. */
    get contentsChanged() {
      return outer.length > 0 && wereChanged(outer.at(-1)!.open, { undo, baseHistoryId });
    },
    /**
     * Goes back to the drawing around the open contents, which stays as it was. Returns them as they are now, and `undo`,
     * which opens them again with their history while the drawing is still as it was.
     */
    leave(): { contents: SmartContents; open: OpenContents; undo: () => void } {
      const around = outer.pop();
      if (!around) {
        throw new Error('No contents are open.');
      }

      const { open } = around;
      const { name, width, height } = open;
      const contents: SmartContents = { name, width, height, nodes, activeId: active, linearBlending, ...(psdSource && { psdSource }) };
      const inside = level();
      resume(around);
      return {
        contents, open,
        undo() {
          outer.push(around);
          resume(inside);
        }
      };
    },
    /** All levels for a checkpoint, the whole drawing first, then each of the open contents in the one before. */
    levels(): { nodes: readonly DocumentNode[]; activeId: string; maskTarget: boolean; psdSource?: PsdSource; linearBlending: boolean; features: Readonly<Record<string, unknown>>; opened?: OpenContents }[] {
      return [...outer, level()].map(({ nodes, active, maskTarget, psdSource, linearBlending, features, undo, baseHistoryId }, index) => ({
        nodes, activeId: active, maskTarget: maskTarget && !!nodes.find(({ id }) => id === active)?.mask, ...(psdSource && { psdSource }), linearBlending, features,
        ...(index && { opened: { ...outer[index - 1]!.open, ...(wereChanged(outer[index - 1]!.open, { undo, baseHistoryId }) && { changed: true as const }) } })
      }));
    },
    /** Adds `files` to those. It is no step of its own: the smart objects that need them are. */
    keepPictures(files: ReadonlyMap<string, PictureFile>) {
      pictures = new Map([...files, ...pictures]);
    },
    /** Whether layers blend in linear light ("Smooth color") rather than in encoded sRGB, for every blend mode. */
    linearBlending: () => linearBlending,
    /**
     * Makes every layer blend in linear light, as Photoshop's "Blend RGB colors using gamma 1.0", or in encoded sRGB.
     * A setting of the document, saved with it, outside the undo history.
     */
    setLinearBlending(linear: boolean) {
      if (linear !== linearBlending) {
        linearBlending = linear;
        if (outer.length) {
          outer.at(-1)!.open.changed = true;
        }

        advanceLayers();
      }
    },
    /**
     * Replaces the drawing with `next`, a validated one whose node `selected` becomes active, painting its mask with
     * `paintMask` when it has one, and clears undo history. Missing identity starts new Paint creation facts. Live
     * updates carry only layers and omit `nextFeatures`. Imports supply the complete persisted feature values, and
     * `source`, `images` and `files` for a drawing whose nodes refer to such. Throws,
     * changing nothing, for a tree `orderLayerTree` refuses, one without a raster layer, a `selected` it does not have,
     * or masks `checkMasks` or frames `checkFrames` refuse; puts the nodes in canonical order.
     */
    replace(
      next: readonly DocumentNode[],
      selected: string,
      linear = true,
      identity?: PsdDocumentIdentity,
      paintMask = false,
      nextFeatures?: Readonly<Record<string, unknown>>,
      source?: PsdSource,
      images: ReadonlyMap<string, BrushImage> = new Map(),
      files: ReadonlyMap<string, PictureFile> = new Map()
    ) {
      const ordered = orderLayerTree(next);
      if (!rasters(ordered).length || !ordered.some((node) => node.id === selected)) {
        throw new Error('Invalid layer identifiers.');
      }

      checkMasks(ordered);
      checkFrames(ordered);
      const restoredFeatures = nextFeatures === undefined ? features : snapshotFeatures(nextFeatures);
      const restoredIdentity = identity ? structuredClone(identity) : newPsdIdentity();
      nodes = ordered;
      features = restoredFeatures;
      psdIdentity = restoredIdentity;
      psdSource = source;
      brushImages = images;
      pictures = files;
      active = selected;
      maskTarget = paintMask && !!node(selected)?.mask;
      linearBlending = linear;
      outer = [];
      undo.length = redo.length = 0;
      historyBytes = 0;
      nextHistoryId = baseHistoryId = 0;
      historySource = { id: 0, label: 'Opened document', layers: cloneLayers(rasters(nodes)) };
      advanceLayers();
    },
    /**
     * The session's undo history and Erase to History source, for a document that continues this session elsewhere,
     * such as Paint in a new tab; see `restoreHistory`. Call `persist` first, so that it refers to stored tile versions
     * rather than pixels. Structured-cloneable; shares the immutable tile versions.
     */
    history(): DocumentHistory {
      return { ...historyOf(level()), ...(outer.length && { around: outer.map(historyOf) }) };
    },
    /**
     * Continues the session `history` came from, on the document it ended with, as loaded after `replace`. Throws,
     * changing nothing, when the current layers are not the ones its latest step ended with.
     */
    restoreHistory(next: DocumentHistory) {
      const { around = [] } = next;
      if (around.length !== outer.length) {
        throw new Error('This history belongs to another drawing.');
      }

      checkHistory(next, nodes);
      around.forEach((history, index) => checkHistory(history, outer[index]!.nodes));
      outer = outer.map((level, index) => ({ ...level, ...levelHistory(around[index]!) }));
      resume({ ...level(), ...levelHistory(next) });
    }
  };
}

/** Undo history handed from one document to the next of the same session; see `history` of {@link createDocument}. */
export type DocumentHistory = {
  /** Tile versions at handoff, independent of the selected layer. Absent from older handoffs. */
  checkpoint?: Map<string, Map<string, TileData>>;
  /** Undoable steps, oldest first. */
  undo: HistoryEntry[];
  /** Redoable steps, the next one to redo last. */
  redo: HistoryEntry[];
  /** Id of the latest step recorded; the next one gets a higher id. */
  nextId: number;
  /** Id of the state before the oldest undoable step. */
  baseId: number;
  /** Tile bytes the steps hold, counted against the history budget. */
  bytes: number;
  source: HistorySource;
  /** Those of the drawings around open contents, the outermost first. */
  around?: Omit<DocumentHistory, 'around'>[];
};

/** The history of `level` with immutable tile versions, for `restoreHistory` of {@link createDocument}. */
function historyOf({ nodes, undo, redo, nextHistoryId, baseHistoryId, historyBytes, historySource }: Level): DocumentHistory {
  const copy = (entry: HistoryEntry) => ({ ...entry, tiles: entry.tiles.map((tile) => ({ ...tile })) });
  return {
    checkpoint: new Map(Array.from(planes(nodes), ([id, tiles]) => [id, new Map(tiles)])),
    undo: undo.map(copy),
    redo: redo.map(copy),
    nextId: nextHistoryId,
    baseId: baseHistoryId,
    bytes: historyBytes,
    source: { ...historySource, layers: cloneLayers(historySource.layers) }
  };
}

/** What `history` gives a level. */
function levelHistory({ undo, redo, nextId, baseId, bytes, source }: DocumentHistory) {
  return {
    undo, redo, nextHistoryId: nextId, baseHistoryId: baseId, historyBytes: bytes,
    historySource: { ...source, layers: cloneLayers(source.layers) }
  };
}

/** Throws unless `history` ended with `nodes`. */
function checkHistory({ undo, checkpoint }: DocumentHistory, nodes: readonly DocumentNode[]) {
  const latest = undo.at(-1);
  const ids = (infos: readonly { id: string }[]) => infos.map((layer) => layer.id).join('\n');
  const masks = (infos: readonly { mask?: { id: string } }[]) => ids(infos.flatMap(({ mask }) => (mask ? [mask] : [])));
  if (
    (latest && (ids(latest.after) !== ids(nodes) || masks(latest.after) !== masks(nodes))) ||
    (checkpoint && !sameCheckpoint(checkpoint, planes(nodes)))
  ) {
    throw new Error('This history belongs to another drawing.');
  }
}

/** What strokes and pixel edits change; see `activeTarget` of {@link createDocument}. */
export type ActiveTarget = { type: 'pixels' } | { type: 'mask'; id: string } | { type: 'none' };

/** A drawing holds at most this many raster layers. */
export const MAX_LAYERS = 1000;

function newLayer(id: string, name: string): Layer {
  return { id, name, visible: true, opacity: 1, blend: 'normal', tiles: new Map() };
}

function newGroup(id: string, name: string): LayerGroup {
  return { kind: 'group', id, name, visible: true, opacity: 1, blend: 'pass-through' };
}

function isList(added: RasterInfo | readonly LayerInfo[]): added is readonly LayerInfo[] {
  return Array.isArray(added);
}

function unmasked({ mask: _, ...info }: RasterInfo): RasterInfo {
  return info;
}

/** The raster layers of `nodes`, in their order. */
function rasters<T extends { kind?: string }>(nodes: readonly T[]): Exclude<T, { kind: 'group' }>[] {
  return nodes.filter((node): node is Exclude<T, { kind: 'group' }> => node.kind !== 'group');
}

/** The folders of `nodes`, in their order. */
function folders<T extends { kind?: string }>(nodes: readonly T[]): Extract<T, { kind: 'group' }>[] {
  return nodes.filter((node): node is Extract<T, { kind: 'group' }> => node.kind === 'group');
}

/** A node's properties without its pixels, its mask's without the mask's tiles. */
function nodeInfo(node: DocumentNode): LayerInfo {
  const mask = node.mask && maskInfo(node.mask);
  if (node.kind === 'group') {
    return mask ? { ...node, mask } : { ...node };
  }

  const { tiles: _tiles, ...info } = node;
  return mask ? { ...info, mask } : (info as RasterInfo);
}

/** A mask as the UI state has it: its properties and the number of tiles it stores. */
export type MaskState = MaskInfo & { tileCount: number };

/** A raster as the UI state has it; see {@link nodeState}. */
type RasterState = Omit<RasterInfo, 'kind' | 'mask' | 'adjustment'> & {
  kind: 'raster';
  tileCount: number;
  mask?: MaskState;
  /** The layer is an adjustment, without pixels; its table stays in the engine. */
  isAdjustment?: true;
};

/**
 * A node as the UI state has it: a raster with its `kind` and the number of tiles it paints, or a folder; a mask with
 * its properties and tile count, never its tiles.
 */
function nodeState(node: DocumentNode): RasterState | (Omit<GroupInfo, 'mask'> & { mask?: MaskState }) {
  const mask = node.mask && { ...maskInfo(node.mask), tileCount: node.mask.tiles.size };
  if (node.kind === 'group') {
    return mask ? { ...node, mask } : { ...(node as Omit<LayerGroup, 'mask'>) };
  }

  const { tiles, mask: _mask, adjustment, ...layer } = node;
  return {
    ...layer,
    kind: 'raster' as const,
    tileCount: tiles.size,
    ...(adjustment ? { isAdjustment: true as const } : {}),
    ...(mask ? { mask } : {})
  };
}

/**
 * Nodes for `infos`, each raster keeping the tiles map it has among `current`, or an empty one, and each mask the
 * tiles map of the mask with its id among `current`.
 */
function withTiles(infos: readonly LayerInfo[], current: readonly DocumentNode[]): DocumentNode[] {
  const tiles = planes(current);
  return infos.map((info) => {
    const mask = info.mask && { ...info.mask, tiles: tiles.get(info.mask.id) ?? new Map<string, TileData>() };
    const node = mask ? { ...info, mask } : { ...info };
    return info.kind === 'group'
      ? (node as LayerGroup)
      : ({ ...node, tiles: tiles.get(info.id) ?? new Map<string, TileData>() } as Layer);
  });
}

/**
 * The tile maps of every plane of `nodes` by plane id (see `TileChange`): each raster layer's pixels, and each mask's
 * coverage, a folder's too.
 */
export function planes(nodes: readonly DocumentNode[]): Map<string, Map<string, TileData>> {
  const result = new Map<string, Map<string, TileData>>();
  for (const node of nodes) {
    if (node.kind !== 'group') {
      result.set(node.id, node.tiles);
    }

    if (node.mask) {
      result.set(node.mask.id, node.mask.tiles);
    }
  }

  return result;
}

/** The nodes of `nodes` that have a mask, by mask id. */
export function maskOwners<T extends { mask?: { id: string } }>(
  nodes: readonly T[]
): Map<string, T & { mask: NonNullable<T['mask']> }> {
  const owners = new Map<string, T & { mask: NonNullable<T['mask']> }>();
  for (const node of nodes) {
    if (node.mask) {
      owners.set(node.mask.id, node as T & { mask: NonNullable<T['mask']> });
    }
  }

  return owners;
}

/**
 * Throws, naming the problem, for masks of `nodes` that a drawing cannot hold: an empty id or one that is used twice
 * among the node and mask ids, or an `outside` that is not an integer from 0 to 255.
 */
export function checkMasks(nodes: readonly { id: string; mask?: Pick<MaskInfo, 'id' | 'outside'> }[]) {
  const ids = new Set(nodes.map((node) => node.id));
  for (const node of nodes) {
    if (!node.mask) {
      continue;
    }

    if (!node.mask.id || ids.has(node.mask.id)) {
      throw new Error('Invalid mask identifiers.');
    }

    ids.add(node.mask.id);
    if (!Number.isInteger(node.mask.outside) || node.mask.outside < 0 || node.mask.outside > 255) {
      throw new Error('A mask covers from 0 to 255.');
    }
  }
}

/**
 * A mask tile as a commit stores it: `after` packed (`packMaskTile`), from raw coverage or as it is, or undefined when
 * it is uniformly `outside`, which needs no tile. Throws for RGBA pixels.
 */
function maskTile(after: TileData | undefined, outside: number): TileData | undefined {
  if (!(after instanceof Uint8Array)) {
    return after;
  }

  if (after.byteLength === MASK_TILE_PIXELS) {
    return coverageTile(after, outside);
  }

  if (!isMaskTile(after)) {
    throw new Error('A mask tile holds one byte per pixel.');
  }

  return coverageTile(unpackMaskTile(after), outside) && after;
}

/** Appends, to `changes`, the removal of every tile of plane `layerId`, so undo can bring them back. */
function removedTiles(layerId: string, tiles: ReadonlyMap<string, TileData>, changes: TileChange[]) {
  for (const [key, before] of tiles) {
    changes.push({ layerId, key, before, after: undefined });
  }
}

/** `node` once its pixels are its own: no longer text, a smart object, a shape or a fill. */
function withoutContent<T extends LayerInfo | DocumentNode>(node: T): T {
  if (node.kind === 'group' || !(node.shapes || node.smartObject)) {
    return withoutOriginal(node);
  }

  const { shapes: _shapes, shapeLook: _look, strokes: _strokes, smartObject: _smartObject, ...pixels } = node;
  return withoutOriginal(pixels as unknown as T);
}

/** `layer` showing its shapes as `look` says. */
function withLook({ shapeLook: _, ...layer }: Layer, look: ShapeLook | undefined): Layer {
  return look?.pixels || look?.hard ? { ...layer, shapeLook: { ...(look.pixels && { pixels: true }), ...(look.hard && { hard: true }) } } : layer;
}

/** `node` without what made its pixels in Photoshop. */
function withoutOriginal<T extends LayerInfo | DocumentNode>(node: T): T {
  if (!node.psd?.content || node.psd.content === 'adjustment') {
    return node;
  }

  const { content: _content, text: _text, placed: _placed, ...psd } = node.psd;
  return { ...node, psd };
}

/** `node` without its mask. */
function withoutMask(node: DocumentNode): DocumentNode {
  const { mask: _mask, ...rest } = node;
  return rest as DocumentNode;
}

/** Throws for a mask patch with other than boolean values. */
function checkMaskPatch(patch: MaskPatch) {
  for (const key of ['enabled', 'linked', 'inverted'] as const) {
    if (patch[key] !== undefined && typeof patch[key] !== 'boolean') {
      throw new Error(`A mask is ${key} or not.`);
    }
  }
}

/** Whether node `id` of `nodes` shows: it and every folder it is in are visible. */
export function nodeShows(nodes: readonly { id: string; parentId?: string; visible: boolean }[], id: string): boolean {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (let current = byId.get(id); current; current = current.parentId ? byId.get(current.parentId) : undefined) {
    if (!current.visible) {
      return false;
    }
  }

  return byId.has(id);
}

/** Whether two node lists have the same nodes, order and properties; tiles are not compared. */
function sameNodes(a: readonly DocumentNode[], b: readonly DocumentNode[]) {
  return (
    a.length === b.length &&
    a.every((node, index) => sameValue(nodeInfo(node), nodeInfo(b[index]!)))
  );
}

/**
 * The ids among `ids` that the drawing has and that are not inside another of them, bottom first. In canonical order
 * subtrees do not interleave, so the order of the nodes themselves is their order on the canvas.
 */
function outermost(nodes: readonly DocumentNode[], ids: readonly string[]): string[] {
  const wanted = new Set(ids);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const inside = (node: DocumentNode) => {
    for (let parent = node.parentId; parent !== undefined; parent = byId.get(parent)?.parentId) {
      if (wanted.has(parent)) {
        return true;
      }
    }

    return false;
  };
  return nodes.filter((node) => wanted.has(node.id) && !inside(node)).map((node) => node.id);
}

/** Node `id` and the folders around it, the outermost last. */
function ancestors(nodes: readonly DocumentNode[], id: string): DocumentNode[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const chain: DocumentNode[] = [];
  for (let node = byId.get(id); node; node = byId.get(node.parentId ?? '')) {
    chain.push(node);
  }

  return chain;
}

/** Throws when adding `layers` raster layers and `groups` folders would exceed the drawing's limits. */
function checkCapacity(nodes: readonly DocumentNode[], layers: number, groups: number) {
  if (layers && rasters(nodes).length + layers > MAX_LAYERS) {
    throw new Error(`A drawing can contain at most ${MAX_LAYERS} layers.`);
  }

  if (groups && folders(nodes).filter((folder) => !folder.frame).length + groups > MAX_FOLDERS) {
    throw new Error(`A drawing can contain at most ${MAX_FOLDERS} folders.`);
  }
}

/**
 * Throws for a patch node `node` cannot take: an opacity outside 0–1, Pass Through or a frame on a raster layer, or
 * clipping or alpha lock on a folder.
 */
function checkPatch(node: DocumentNode, patch: Extract<LayerAction, { type: 'update' }>['patch']) {
  if (patch.opacity !== undefined && !(patch.opacity >= 0 && patch.opacity <= 1)) {
    throw new Error('Opacity runs from 0 to 1.');
  }

  if (patch.fill !== undefined && !(patch.fill >= 0 && patch.fill <= 1)) {
    throw new Error('Fill runs from 0 to 1.');
  }

  if (node.kind !== 'group') {
    if (patch.blend === 'pass-through') {
      throw new Error('Only a folder can be Pass Through.');
    }

    if (patch.frame) {
      throw new Error('Only a folder can be a frame.');
    }

    if (patch.effects?.length && node.adjustment) {
      throw new Error('An adjustment has no pixels for effects to follow.');
    }

    return;
  }

  if (patch.frame) {
    layerFrameSchema.parse(patch.frame);
  }

  if (patch.clipping || patch.alphaLock) {
    throw new Error('A folder cannot be clipped or alpha-locked: it has no pixels of its own.');
  }
}
/** Starts a Paint identity, independently of future save events and imported PSD provenance. */
function newPsdIdentity(): PsdDocumentIdentity {
  const uuid = crypto.randomUUID();
  return {
    creation: {
      originalDocumentId: `xmp.did:${uuid}`,
      instanceId: `xmp.iid:${uuid}`,
      when: new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00'),
      creatorTool: 'Paint'
    },
    nextLayerId: 2,
    layers: {}
  };
}

/** Compares the versions actually saved, including tiles restored by undo. */
function sameCheckpoint(expected: Map<string, Map<string, TileData>>, current: Map<string, Map<string, TileData>>) {
  if (expected.size !== current.size) {
    return false;
  }

  for (const [id, versions] of expected) {
    const tiles = current.get(id);
    if (!tiles || tiles.size !== versions.size) {
      return false;
    }

    for (const [key, version] of versions) {
      const actual = tiles.get(key);
      if (actual === version) {
        continue;
      }

      if (actual instanceof Uint8Array && version instanceof Uint8Array) {
        if (actual.length !== version.length || !actual.every((byte, index) => byte === version[index])) {
          return false;
        }
      } else if (!actual || actual instanceof Uint8Array || version instanceof Uint8Array || actual.storageId !== version.storageId) {
        return false;
      }
    }
  }

  return true;
}

function tileBytes(changes: TileChange[]): number {
  return changes.reduce((n, c) => n + (c.before?.byteLength ?? 0) + (c.after?.byteLength ?? 0), 0);
}
const HISTORY_BYTES = 64 * 1024 * 1024;
/** Budget counts stored tile bytes, not the empty area covered by a sparse stroke. */
export const MAX_DOCUMENT_BYTES = 256 * 1024 * 1024;
/** Separate metadata bound; spatial coordinates remain unrestricted. */
export const MAX_DOCUMENT_TILES = 65_536;

/** Session-only history source. Maps share immutable tile versions; they never alias live layer maps. */
export type HistorySource = { id: number; label: string; layers: Layer[] };

/** Copies of `layers` with their own tile maps; masks are left out, as the history source reads pixels only. */
function cloneLayers(layers: readonly Layer[]): Layer[] {
  return layers.map(({ mask: _mask, ...layer }) => ({ ...layer, tiles: new Map(layer.tiles) }));
}

/**
 * Records actual edit clocks only for raster layers whose metadata or committed pixels changed, including undo/redo;
 * folders are not PSD layers of their own (see `writePsdFile`).
 */
function touchPsdLayers(identity: PsdDocumentIdentity, entry: Pick<HistoryEntry, 'before' | 'after' | 'tiles'>) {
  // A raster's mask is part of the PSD layer it is written as; a folder's mask belongs to no layer of its own.
  const masks = maskOwners([...entry.before, ...entry.after]);
  const changed = new Set(
    entry.tiles.flatMap(({ layerId }) => {
      const owner = masks.get(layerId);
      return owner ? (owner.kind === 'group' ? [] : [owner.id]) : [layerId];
    })
  );
  const before = new Map(entry.before.map((layer) => [layer.id, layer]));
  for (const layer of rasters(entry.after)) {
    if (!sameValue(before.get(layer.id), layer)) {
      changed.add(layer.id);
    }
  }

  const time = Date.now() / 1000;
  for (const id of changed) {
    const allocated = Object.hasOwn(identity.layers, id) ? identity.layers[id]!.id : identity.nextLayerId++;
    Object.defineProperty(identity.layers, id, {
      value: { id: allocated, time },
      writable: true,
      enumerable: true,
      configurable: true
    });
  }
}

/** The raster layers whose pixels the Erase to History source keeps: the drawing's own, with their own properties. */
function historyLayers(nodes: readonly DocumentNode[]): Layer[] {
  return rasters(nodes);
}

/**
 * Applies one retained history delta to private snapshot maps, including deleted/recreated layers. Keeps raster
 * layers only: the source is read for pixels, by layer id.
 */
function projectHistory(layers: Layer[], entry: HistoryEntry, direction: 'before' | 'after'): Layer[] {
  const old = new Map(layers.map((layer) => [layer.id, layer]));
  const next = rasters(entry[direction]).map(({ mask: _mask, ...info }) => ({
    ...info,
    tiles: old.get(info.id)?.tiles ?? new Map<string, TileData>()
  }));
  for (const change of entry.tiles) {
    const layer = next.find((layer) => layer.id === change.layerId);
    const pixels = change[direction];
    if (pixels) layer?.tiles.set(change.key, pixels);
    else layer?.tiles.delete(change.key);
  }
  return next;
}
