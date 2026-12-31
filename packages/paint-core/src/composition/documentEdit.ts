import type { ShapeMatrix, VectorShape } from '../vectorShapes';
import type { Point } from '../camera';
import type { DocumentNode, HistoryStep, Layer, LayerContent, LayerInfo, LayerMask, RasterInfo, TileChange } from '../document';
import type { FloatingPixels } from '../gpu/floatingPixels';
import type { ResampleTiles } from '../gpu/resampleTiles';
import type { ShownLayer } from '../layerTree';
import type { PreviewModal } from '../operations/modalPolicy';
import type { SelectionMask } from '../selectionMask';
import type { PictureFile, SmartObject } from '../smartObject';
import type { TileData } from '../tilePixels';
import type { PreparedOverview, prepareLayerOverview } from '../virtualPages';

/**
 * Defines a feature module's pixel edit, such as a bucket fill or a placed image: it reads the document and returns
 * the tile changes, and the runtime commits them as one undo step, updates the renderer and saves. Commands arrive as
 * `{ type: 'edit', edit: id, command, requestId? }`; the edit ends the stroke in progress first. A thrown error leaves
 * the document unchanged; it is reported as an error event, or with `requestId` in the `edited` reply, which also
 * carries the result's `reply`. A new edit needs no change to the runtime or its protocol.
 *
 * Interactive edits keep data between commands in `context.state`. They can update their own undo step with `amend`,
 * so the finished edit is one undo step however often it changed, or, like a transform, show their progress with
 * `context.floating` and commit only the result. An edit that changes pixels in place, such as returning part of a
 * layer to an earlier state, shows its progress with `context.preview` and reads past states from `context.history`.
 *
 * Edits run in the engine's realm, a worker or the main thread, so they must not use the DOM.
 */
export function defineDocumentEdit<const Id extends string, Command>(definition: {
  id: Id;
  /** Identifies a modal preview owner or an outline-only selection change. */
  modal?: DocumentEdit['modal'];
  /** Validates the untrusted command payload. */
  parse: (input: unknown) => Command;
  /** Computes the edit. Return no changes to leave the document and its history unchanged. */
  run: (context: DocumentEditContext, command: Command) => Promise<DocumentEditResult>;
}) {
  if (!definition.id.trim()) throw new Error('A document edit needs a nonempty ID.');
  const edit: DocumentEdit = {
    id: definition.id,
    modal: definition.modal,
    run: (context, command) => definition.run(context, definition.parse(command))
  };

  return {
    ...edit,
    id: definition.id,
    /** A command for this edit, validated before it is sent; with `requestId`, the engine replies with `edited`. */
    command(command: Command, requestId?: string) {
      return {
        type: 'edit' as const,
        edit: definition.id,
        command: definition.parse(command),
        ...(requestId === undefined ? {} : { requestId })
      };
    }
  };
}

/**
 * The active layer of `context`, for an edit that changes or reads its pixels. Throws, asking the user to select a
 * layer, while a folder is active: a folder has no pixels of its own; for a vector layer, whose shapes paint its pixels;
 * and while a mask is the paint target, which an edit that reads this changes nothing of (an edit that can change a mask
 * reads `context.mask` first). A smart object has pixels only for an edit that says it just `reads` them.
 */
export function editedLayer(context: Pick<DocumentEditContext, 'active' | 'mask'>, { reads = false } = {}): Layer {
  if (context.mask) {
    throw new Error('This tool cannot change a mask yet. Tap the layer’s pixels to use it.');
  }

  if (!context.active) {
    throw new Error('Select a layer with pixels: folders and adjustments have none of their own to edit.');
  }

  if (context.active.smartObject && !reads) {
    throw new Error(smartObjectRefusal);
  }

  if (context.active.shapes) {
    throw new Error(`This layer holds ${context.active.strokes ? 'strokes' : 'shapes'}. Turn them into pixels to change those, or use another layer.`);
  }

  return context.active;
}

/** Why the pixels of a smart object are not changed by themselves. */
export const smartObjectRefusal = 'This layer is a smart object. Turn it into pixels to change those, or use another layer.';

/** What an edit reads: the document's layers and a reader for their tiles. */
export type DocumentEditContext = {
  /** Supplies the ID of a new layer created by this edit. */
  allocateId?: () => string;
  /** The layer tree in canonical order, folders and hidden layers included, as the drawing keeps it. */
  nodes: readonly DocumentNode[];
  /**
   * Current raster layers, bottom to top, as they show on the canvas (see `createDocument`'s `layers`), with the
   * folders around them that composite on their own; `composeStack` composites them. Tiles are immutable; replace
   * them through the returned changes.
   */
  layers: readonly ShownLayer[];
  /**
   * The selected layer, among `layers`; undefined while a folder is selected, which has no pixels: an edit that
   * changes or reads the active layer's pixels then throws, telling the user to select a layer.
   */
  active: Layer | undefined;
  /**
   * The active node's mask while it is the paint target, with its stored coverage tiles; see `LayerMask`. An edit that
   * paints writes the mask's coverage then, through changes whose `layerId` is the mask's id; one that cannot change a
   * mask refuses, as `editedLayer` does for it.
   */
  mask?: LayerMask;
  /**
   * The effective coverage an edit paints into `mask`: 255 for Reveal, 0 for Hide (the runtime's `mask-paint`
   * setting); 255 when absent.
   */
  maskGoal?: number;
  /** Paints strokes of a layer of them (see `Layer.strokes`); it changes nothing of the drawing. */
  paintStrokes?: PaintStrokes;
  /** Does so roughly and fast, for a preview: strokes over those that change are not painted anew. */
  sketchStrokes?: PaintStrokes;
  /**
   * Shows several strokes that change as plain lines over the rest of the layer, where their brushes would not keep up
   * with a pen. Undefined for a change that `sketchStrokes` has painted in time.
   */
  sketchLines?: (...change: Parameters<PaintStrokes>) => Promise<LinedStrokes | undefined>;
  /**
   * The same with the stroke `id` painted in place of its line, for a pen that rests. Undefined where nothing comes of
   * it: the drawing or the change is another one by now, the stroke is painted already, or has no paint of its own.
   */
  paintLine?: (layer: Parameters<PaintStrokes>[0], id: string) => Promise<LinedStrokes | undefined>;
  /** The strokes `ids` of a layer as a picture, the same one until more is known of them. */
  strokePicture?: (layer: Parameters<PaintStrokes>[0], ids: ReadonlySet<string>) => Promise<StrokePicture>;
  /**
   * Does what `paintStrokes` does where the strokes `ids` were all put elsewhere together, as `matrix` puts the points of
   * the drawing, without a brush going along any of them.
   */
  placeStrokes?: (
    layer: Parameters<PaintStrokes>[0], next: readonly VectorShape[], ids: ReadonlySet<string>, matrix: ShapeMatrix
  ) => ReturnType<PaintStrokes>;
  /** Unpacked premultiplied sRGB RGBA8 pixels of a tile, reading paged-out tiles from storage. */
  readTile: (pixels: TileData) => Promise<Uint8Array>;
  /**
   * Puts the pixels of a tile, or the coverage of a mask, into storage, so that an edit of many of them need not hold all:
   * a change may have what this resolves to in their place. What the drawing does not take is collected later.
   */
  stageTile: (pixels: Uint8Array) => Promise<TileData>;
  /** Decodes the picture that a smart object shows; the caller closes it. */
  openPicture?: (smartObject: SmartObject) => Promise<ImageBitmap>;
  /** The stored coverage of `mask` at tile `key`, one byte per pixel, `outside` where it has no tile. */
  readCoverage: (mask: LayerMask, key: string) => Promise<Uint8Array>;
  /** Whether the document blends its layers in linear light; see `mergeTilePixels`. */
  linearBlending: boolean;
  /**
   * The selection when the edit runs; edits that paint stay inside it in proportion to its coverage, as brushes do.
   * Nothing selected leaves the whole canvas to the edit.
   */
  selection: SelectionMask;
  /**
   * This edit's data kept between its commands, for example the pixels a transform started from. It lasts while the
   * runtime runs and is cleared when a document is imported.
   */
  state: { get: () => unknown; set: (value: unknown) => void };
  /**
   * Pixels lifted off a layer and shown moved while the edit is in progress, drawn by the renderer each frame; see
   * `FloatingPixels`. They never enter the document, its history or saved files, so the edit commits its result
   * itself. Importing a document clears them.
   */
  floating: {
    /** Optional GPU acceleration for full-resolution affine and warped results. */
    resampleTiles?: ResampleTiles;
    /** Can precompute the coarse image for a whole-layer replacement without changing visible pixels. */
    prepareOverview?: typeof prepareLayerOverview;
    /** Shows lifted pixels, replacing any shown before, and redraws. */
    show(pixels: FloatingPixels): void;
    /**
     * Moves the shown pixels and redraws. A warp bends them instead of the matrix.
     * When supplied, the returned predicate stays true only while this placement and renderer are current.
     */
    move(
      matrix: FloatingPixels['matrix'],
      interpolation: FloatingPixels['interpolation'],
      warp?: FloatingPixels['warp']
    ): void | (() => boolean);
    /**
     * Stops showing the pixels once this command's changes are committed. Draws pending moves first, and with
     * changes keeps that frame on screen until the changed pixels have loaded, so they replace the floating pixels
     * without a blurred interim.
     */
    clear(): Promise<void>;
  };
  /**
   * Whole layers shown away from their place while the edit is in progress, however large they are at once: views draw
   * them from the pixels they have. They go with the masks linked to them and with their effects; see `CarriedLayers`.
   * The edit commits their new place itself. An edit has either these or `floating` pixels in the hand.
   */
  carried: {
    /**
     * Takes up the layers and folders `ids`, still where they are. Throws for what `carriedNodes` does not accept.
     */
    show(ids: readonly string[]): void;
    /** Shows them this many whole pixels from their place. The returned predicate stays true while they are there. */
    move(by: Point): () => boolean;
    /** Stops showing them there once this command's changes are committed, as `clear` of `floating` does. */
    clear(): Promise<void>;
  };
  /**
   * The undoable steps, newest first, with their tile changes; see `HistoryStep`. Read their pixels with `readTile`.
   * Read only: an edit changes the document through its result. Unlike `selectHistorySource`, which picks the state
   * Erase to History paints from for the whole editor, reading it changes nothing.
   */
  history: readonly HistoryStep[];
  /**
   * Identifies the current layer state, including changes outside undo history such as choosing a layer or changing
   * Smooth color. Changes to persisted features such as symmetry and frames leave this revision alone.
   */
  revision: number;
  /**
   * Tiles shown in place of a layer's own while the edit is in progress, such as a layer part returned to an earlier
   * state. They replace the layer's pixels, transparent ones included, which `floating` cannot: its cut-out removes the
   * layer only where the floating pixels have alpha, so a transparent past would not hide the current paint. Display
   * only: they never enter the document, its history, autosaves or exports, and tools that read the document see its
   * own pixels.
   *
   * The preview describes the layer state it was made for. The runtime drops it when `revision` changes outside
   * this edit or before a stroke begins. An edit whose session lives in its preview should end the session then too.
   * A replacement renderer shows it again.
   */
  preview: {
    /**
     * Shows `tiles` instead of the same tiles of their layers, replacing any shown before, and redraws. A layer can have
     * `lines` drawn over its pixels, as sharp as the view is.
     */
    show(tiles: readonly PreviewTile[], lines?: { layerId: string; shapes: readonly VectorShape[] }): void;
    /** The same for the shapes of a vector layer that views draw from them (see `drawsShapes`), which need no tiles. */
    showShapes(layerId: string, shapes: readonly VectorShape[]): void;
    /** Stops showing the preview; committed changes of the same command replace it without a blank interim. */
    clear(): void;
  };
};

/**
 * Paints what it takes to have a layer of strokes hold `next` in place of the strokes it has, `before`, whose tiles are
 * what those left. Resolves to the strokes to keep, `next` with where each paints written down, and the tiles that
 * change, undefined where nothing is painted any more. Rejects for a shape that is no stroke, or whose brush cannot
 * paint here. A stroke is the same as long as its object is.
 */
export type PaintStrokes = (
  before: { shapes: readonly VectorShape[]; tiles: ReadonlyMap<string, TileData> }, next: readonly VectorShape[]
) => Promise<{ shapes: readonly VectorShape[]; tiles: Map<string, TileData | undefined> }>;

/** What a layer shows while strokes of it are lines: the `tiles` that differ, unpacked, the same ones until they change, and the lines over them. */
export type LinedStrokes = { tiles: ReadonlyMap<string, Uint8Array | undefined>; lines: readonly VectorShape[] };

/**
 * Several strokes of a layer painted by themselves, in tiles, and the `rest` of the layer on the tiles they reach, without
 * them; undefined while that is not known, as in a drawing that was just opened, where the picture may lack some of them.
 */
export type StrokePicture = { tiles: ReadonlyMap<string, Uint8Array>; rest: ReadonlyMap<string, TileData | undefined> | undefined };

/** A tile shown by `DocumentEditContext.preview`: unpacked RGBA8 pixels, or `undefined` for a transparent tile. */
export type PreviewTile = { layerId: string; key: string; pixels: Uint8Array | undefined };

/**
 * The changes of an edit. `layer` adds a new layer right above the active one, or the active folder, in the same folder,
 * and selects it; changes may then refer to its
 * id. A change's `after` holds unpacked RGBA8 pixels, or `undefined` to clear the tile. `selection` replaces the
 * selection, as selection tools and a transform of selected pixels do; it is not part of the undo step.
 *
 * `amend` replaces the undo step that this edit's previous command committed, which must still be the latest one:
 * that step is reverted first, so `before` of the changes is the state before it, and no changes remove the step.
 * `reply` is sent back to a command that carried a `requestId`.
 */
export type DocumentEditResult = {
  changes: TileChange[];
  /** Optional coarse images of layers. The runtime checks every tile identity before using them. */
  overviews?: readonly PreparedOverview[];
  layer?: RasterInfo;
  /** Adds several layers and folders in place of `layer`, their masks included; see `commit` of the document. */
  layers?: readonly LayerInfo[];
  /** The layer that `layer` stands in for, which no longer shows, in the same step. */
  hides?: string;
  /** Files for the smart objects this edit adds, by id; see the document's `pictures`. */
  pictures?: ReadonlyMap<string, PictureFile>;
  /** The next shapes of a vector layer or place of a smart object, with `changes` of the pixels they paint; see `commit` of the document. */
  content?: LayerContent | readonly LayerContent[];
  amend?: boolean;
  /** A successful no-op, such as confirming an unchanged preview. Ignored if the edit actually changed anything. */
  noopReason?: string;
  reply?: unknown;
  selection?: SelectionMask;
};

/** A document edit as the runtime sees it, with an untyped command; see {@link defineDocumentEdit}. */
export type DocumentEdit = {
  /** Identifies a modal preview owner or an outline-only selection change. */
  modal?: PreviewModal | 'selection-outline';
  id: string;
  run: (context: DocumentEditContext, command: unknown) => Promise<DocumentEditResult>;
};
