import type { Point } from '@taperpaint/core/camera';
import { defineDocumentEdit, type DocumentEditContext, type DocumentEditResult, type LinedStrokes } from '@taperpaint/core/composition/documentEdit';
import { drawsShapes, type Layer, type LayerContent, type TileChange } from '@taperpaint/core/document';
import { isBrushStroke } from '@taperpaint/core/lineStrokes';
import type { TileData } from '@taperpaint/core/tilePixels';
import { pictureBounds } from '@taperpaint/core/strokePrint';
import { blocksToMake } from '@taperpaint/core/vectorSoft';
import { maxShapes, moveShapeBy, transformShape, vectorShapeSchema, type ShapeMatrix, type VectorShape } from '@taperpaint/core/vectorShapes';
import { redrawnTiles } from '@taperpaint/core/vectorTiles';
import { z } from 'zod';

/**
 * The engine half of the shape tool: changes the shapes of a vector layer and draws the tiles they reach anew, as one
 * undo step. `add` puts a shape on top of the active vector layer, or into a new one above where another layer is active;
 * strokes of brushes and other shapes each go to layers of their own kind (see `Layer.strokes`);
 * `add-layer` puts shapes into a new layer above the active one, whatever that is;
 * `replace` puts shapes where the topmost of some others was, which go, or on top where there are none to go; one
 * that keeps its id keeps its place. `insert` puts one at a place among the others, counted from the bottom.
 * `order` puts all shapes of a layer in the order of `ids`, bottom to top.
 * `split` puts several shapes in the place of each of some others.
 * `look` changes how a layer shows its shapes (see `ShapeLook`). `preview` shows shapes changed, or `parts` in place of
 * some, without changing the drawing, until `put` or `split` keeps them or `cancel` drops them. Soft edges that would take
 * long to make for each step of a drag show sharp, unless it `rests`. Runs in the drawing engine's realm.
 *
 * A type layer of an opened Photoshop document is a vector layer whose one shape it does not have yet: `put` gives it
 * that, in place of the pixels Photoshop drew.
 */
export const vectorEdit = defineDocumentEdit({
  id: 'vector',
  parse: (input: unknown) => vectorCommandSchema.parse(input),
  async run(context, command): Promise<DocumentEditResult> {
    switch (command.action) {
      case 'add': {
        const { shape, name } = command;
        const active = context.mask ? undefined : context.active;
        if (active?.shapes && !!active.strokes === isBrushStroke(shape)) {
          const layer = editable(active);
          return { ...(await changed(context, layer, [...layer.shapes, shape])), reply: { layerId: layer.id } };
        }

        return addedLayer(context, name, [shape]);
      }
      case 'add-layer': {
        const { shapes, name } = command;
        return addedLayer(context, name, shapes);
      }
      case 'preview': {
        const layer = shapedLayer(context, command.layerId);
        const asked = divided(replaced(layer, command.shapes), command.parts ?? []);
        const next = command.rests || layer.strokes ? asked : quickly(asked, layer.shapes);
        const { keys } = (context.state.get() ?? {}) as { keys?: string[] };
        context.state.set({ keys: await previewShapes(context, layer, next, keys) });
        return { changes: [] };
      }
      case 'paint-line': {
        const layer = strokeLayer(context, command.layerId);
        const lined = await context.paintLine!(layer, command.id);
        if (lined) {
          context.state.set({ keys: showLines(context, layer, lined) });
        }

        return { changes: [] };
      }
      case 'show-placed': {
        const layer = strokeLayer(context, command.layerId);
        const { matrix: [a, b, c, d, e, f] } = command;
        const picture = await context.strokePicture!(layer, new Set(command.ids));
        const bounds = pictureBounds(picture.tiles);
        const placement = [a, c, e, b, d, f, 0, 0, 1] as const;
        if ((context.state.get() as { picture?: unknown } | undefined)?.picture === picture) {
          context.floating.move(placement, 'smooth');
          return { changes: [] };
        }

        context.state.set({ picture });
        if (bounds) {
          context.floating.show({ layerId: layer.id, bounds, tiles: new Map(picture.tiles), matrix: placement, interpolation: 'smooth', copy: true });
        }

        if (picture.rest) {
          context.preview.show(await Promise.all([...picture.rest].map(async ([key, data]) => ({
            layerId: layer.id, key, pixels: data && (await context.readTile(data))
          }))));
        }

        return { changes: [] };
      }
      case 'place': {
        const layer = strokeLayer(context, command.layerId);
        const ids = new Set(command.ids);
        const placed = await placedStrokes(context, layer, ids, command.matrix);
        context.state.set(undefined);
        context.preview.clear();
        await context.floating.clear();
        return placed;
      }
      case 'cancel':
        context.state.set(undefined);
        context.preview.clear();
        await context.floating.clear();
        return { changes: [] };
      case 'look': {
        const layer = context.layers.find(({ id }) => id === command.layerId);
        if (!layer?.shapes || layer.strokes) {
          throw new Error('This layer has no shapes any more.');
        }

        const look = { ...(command.pixels && { pixels: true as const }), ...(command.hard && { hard: true as const }) };
        const redrawn = !!layer.shapeLook?.hard === !!command.hard ? [] : [...redrawnTiles([], layer.shapes, command.hard)];
        const changes = redrawn.map(([key, draw]): TileChange => ({ layerId: layer.id, key, before: layer.tiles.get(key), after: draw() }));
        return { changes: changes.filter(({ before, after }) => before || after), content: { layerId: layer.id, shapes: layer.shapes, look } };
      }
      case 'put': {
        const layer = shapedLayer(context, command.layerId);
        context.state.set(undefined);
        context.preview.clear();
        return changed(context, layer, replaced(layer, command.shapes));
      }
      case 'replace': {
        const layer = shapedLayer(context, command.layerId);
        const staying = new Map(command.shapes.map((shape) => [shape.id, shape]));
        const gone = new Set(command.ids.filter((id) => !staying.has(id)));
        const known = new Set(layer.shapes.map(({ id }) => id));
        const added = command.shapes.filter(({ id }) => !known.has(id));
        const top = layer.shapes.findLastIndex(({ id }) => command.ids.includes(id));
        const place = top < 0 ? layer.shapes.length : top + 1;
        const left = (shapes: readonly VectorShape[]) => shapes.filter(({ id }) => !gone.has(id)).map((shape) => staying.get(shape.id) ?? shape);
        return changed(context, layer, [...left(layer.shapes.slice(0, place)), ...added, ...left(layer.shapes.slice(place))]);
      }
      case 'insert': {
        const layer = shapedLayer(context, command.layerId);
        return changed(context, layer, layer.shapes.toSpliced(command.place, 0, command.shape));
      }
      case 'order': {
        const layer = shapedLayer(context, command.layerId);
        const byId = new Map(layer.shapes.map((shape) => [shape.id, shape]));
        const next = command.ids.flatMap((id) => byId.get(id) ?? []);
        if (command.ids.length !== layer.shapes.length || new Set(next).size !== layer.shapes.length) {
          throw new Error('The shapes of this layer are others by now.');
        }

        return changed(context, layer, next);
      }
      case 'split': {
        const layer = shapedLayer(context, command.layerId);
        const next = divided(layer.shapes, command.parts);
        context.state.set(undefined);
        context.preview.clear();
        if (next.length > maxShapes) {
          throw new Error('A layer has room for 5,000 shapes. Choose fewer at a time.');
        }

        return changed(context, layer, next);
      }
      case 'remove': {
        const layer = shapedLayer(context, command.layerId);
        const gone = new Set(command.ids);
        return changed(context, layer, layer.shapes.filter(({ id }) => !gone.has(id)));
      }
    }
  }
});

/** A command of the shape tool; see {@link vectorEdit}. */
export type VectorCommand = z.infer<typeof vectorCommandSchema>;

const finite = z.number().finite();
/** Shapes that take the place of the one called `id`. */
const parts = z.array(z.object({ id: z.string(), shapes: z.array(vectorShapeSchema) })).min(1).max(maxShapes);
const placement = z.tuple([finite, finite, finite, finite, finite, finite]);

/** What {@link vectorEdit} takes. */
export const vectorCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add'), shape: vectorShapeSchema, /** What a new layer is called. */ name: z.string().max(200) }),
  z.object({ action: z.literal('add-layer'), shapes: z.array(vectorShapeSchema).min(1).max(5_000), name: z.string().max(200) }),
  z.object({ action: z.literal('preview'), layerId: z.string(), shapes: z.array(vectorShapeSchema), parts: parts.optional(), rests: z.boolean().optional() }),
  /** Shows the strokes `ids` of a layer of them as `matrix` puts them together, or `place` keeps that. They get as thick as they get large. */
  z.object({ action: z.literal('show-placed'), layerId: z.string(), ids: z.array(z.string()).max(maxShapes), matrix: placement }),
  z.object({ action: z.literal('place'), layerId: z.string(), ids: z.array(z.string()).max(maxShapes), matrix: placement }),
  /** Where `preview` shows changed strokes as lines, has the brush of one go along it, for a pen that rests. */
  z.object({ action: z.literal('paint-line'), layerId: z.string(), id: z.string() }),
  z.object({ action: z.literal('cancel') }),
  z.object({ action: z.literal('put'), layerId: z.string(), shapes: z.array(vectorShapeSchema) }),
  z.object({ action: z.literal('replace'), layerId: z.string(), ids: z.array(z.string()), shapes: z.array(vectorShapeSchema) }),
  z.object({ action: z.literal('insert'), layerId: z.string(), place: z.number().int().nonnegative(), shape: vectorShapeSchema }),
  z.object({ action: z.literal('order'), layerId: z.string(), ids: z.array(z.string()).max(5_000) }),
  z.object({ action: z.literal('split'), layerId: z.string(), parts }),
  z.object({ action: z.literal('look'), layerId: z.string(), pixels: z.boolean(), hard: z.boolean() }),
  z.object({ action: z.literal('remove'), layerId: z.string(), ids: z.array(z.string()) })
]);

/** A layer that shapes paint; one without any yet has pixels that go with the first. */
type VectorLayer = Layer & { shapes: readonly VectorShape[]; original?: true };

function shapedLayer(context: DocumentEditContext, id: string): VectorLayer {
  const layer = context.layers.find((candidate) => candidate.id === id);
  if (layer?.psd?.content === 'text' && layer.psd.text) {
    return editable({ ...layer, shapes: [], original: true } as VectorLayer);
  }

  if (!layer?.shapes) {
    throw new Error('This layer has no shapes any more.');
  }

  return editable(layer);
}

/**
 * Shows `layer` with the shapes `next`. Returns the tiles it differs in, which the next preview takes as `keys`: what an
 * earlier one changed shows as it is in the drawing again.
 */
async function previewShapes(
  context: DocumentEditContext, layer: VectorLayer, next: readonly VectorShape[], keys: readonly string[] = []
): Promise<string[]> {
  if (drawsShapes(layer) && !layer.original) {
    context.preview.showShapes(layer.id, next);
    return [];
  }

  const lined = layer.strokes && await context.sketchLines!(layer, next);
  if (lined) {
    return showLines(context, layer, lined);
  }

  const { tiles: drawn } = await redrawn(context, layer, next, context.sketchStrokes);
  const tiles = new Map(keys.map((key) => [key, layer.tiles.get(key)] as const));
  drawn.forEach((draw, key) => tiles.set(key, draw()));
  context.preview.show(await Promise.all([...tiles].map(async ([key, data]) => ({
    layerId: layer.id, key, pixels: data && (await context.readTile(data))
  }))));
  return [...drawn.keys()];
}

/** Returns the tiles that differ. */
function showLines(context: DocumentEditContext, layer: VectorLayer, { tiles, lines }: LinedStrokes): string[] {
  context.preview.show([...tiles].map(([key, pixels]) => ({ layerId: layer.id, key, pixels })), { layerId: layer.id, shapes: lines });
  return [...tiles.keys()];
}

/** Shapes of a layer that move along with other layers, by whole pixels, for an edit of these. */
export function carriedShapes(context: DocumentEditContext, { layerId, ids }: { layerId: string; ids: readonly string[] }) {
  const layer = shapedLayer(context, layerId);
  const own = new Set(ids);
  return {
    /** Shows them moved and returns what the next call takes as `keys`; see `previewShapes`. */
    show: ({ x, y }: Point, keys?: readonly string[]) =>
      previewShapes(context, layer, layer.shapes.map((shape) => (own.has(shape.id) ? moveShapeBy(shape, x, y) : shape)), keys),
    /** The change that puts them there. */
    put: ({ x, y }: Point): Promise<ShapeStep> =>
      layer.strokes
        ? placedStrokes(context, layer, own, [1, 0, 0, 1, x, y])
        : changed(context, layer, layer.shapes.map((shape) => (own.has(shape.id) ? moveShapeBy(shape, x, y) : shape)))
  };
}

type ShapeStep = { changes: TileChange[]; content: LayerContent };

/** The step that puts the strokes `ids` of `layer` elsewhere together. */
async function placedStrokes(context: DocumentEditContext, layer: VectorLayer, ids: ReadonlySet<string>, matrix: ShapeMatrix): Promise<ShapeStep> {
  const next = layer.shapes.map((shape) => (ids.has(shape.id) ? transformShape(shape, matrix) : shape));
  const { shapes, tiles } = await context.placeStrokes!(layer, next, ids, matrix);
  const changes = [...tiles].map(([key, after]): TileChange => ({ layerId: layer.id, key, before: layer.tiles.get(key), after }));
  return { changes: changes.filter(({ before, after }) => before || after), content: { layerId: layer.id, shapes } };
}

function strokeLayer(context: DocumentEditContext, id: string): VectorLayer {
  const layer = shapedLayer(context, id);
  if (!layer.strokes) {
    throw new Error('This layer has no strokes.');
  }

  return layer;
}

function editable(layer: Layer): VectorLayer {
  if (!layer.visible) {
    throw new Error('Show the layer before changing its shapes.');
  }

  return layer as VectorLayer;
}

/** The shapes of `layer` with `shapes` in place of those of the same id. */
function replaced(layer: VectorLayer, shapes: readonly VectorShape[]) {
  if (layer.original) {
    return [...shapes];
  }

  const byId = new Map(shapes.map((shape) => [shape.id, shape]));
  return layer.shapes.map((shape) => byId.get(shape.id) ?? shape);
}

/** `shapes` with those of `parts` in the places of the ones these name. */
function divided(shapes: readonly VectorShape[], parts: readonly { id: string; shapes: readonly VectorShape[] }[]) {
  const byId = new Map(parts.map(({ id, shapes }) => [id, shapes]));
  return parts.length ? shapes.flatMap((shape) => byId.get(shape.id) ?? [shape]) : shapes;
}

/** `shapes` with sharp edges for those that a drag changes from how they were `before`, where to make them soft takes longer than a step of it. */
function quickly(shapes: readonly VectorShape[], before: readonly VectorShape[]): readonly VectorShape[] {
  const known = new Map(before.map((shape) => [shape.id, shape]));
  // What is changed may be how soft they are, which is to show then.
  const changed = new Set(shapes.filter((shape) => shape.soft && known.get(shape.id) !== shape && (known.get(shape.id)?.soft ?? shape.soft) === shape.soft));
  const blocks = [...changed].reduce((sum, shape) => sum + blocksToMake(shape), 0);
  return blocks <= quickBlocks ? shapes : shapes.map((shape) => {
    const { soft: _, ...sharp } = shape;
    return changed.has(shape) ? sharp : shape;
  });
}

/** Blocks of `softParts` that a step of a drag has time for: some milliseconds on a tablet. */
const quickBlocks = 120;

/** The shapes to keep and the tiles that showing `next` on `layer` changes, each with what draws it. */
async function redrawn(
  context: DocumentEditContext, layer: VectorLayer, next: readonly VectorShape[], paintStrokes = context.paintStrokes
): Promise<{ shapes: readonly VectorShape[]; tiles: Map<string, () => TileData | undefined> }> {
  if (next.length > maxShapes) {
    throw new Error(`A layer has room for 5,000 ${layer.strokes ? 'strokes' : 'shapes'}. Use another one.`);
  }

  if (layer.strokes) {
    const { shapes, tiles } = await paintStrokes!(layer, next);
    return { shapes, tiles: new Map([...tiles].map(([key, pixels]) => [key, () => pixels] as const)) };
  }

  if (next.some(({ stroke }) => stroke?.brush)) {
    throw new Error('Only a layer of strokes holds lines that brushes paint.');
  }

  const tiles = redrawnTiles(layer.shapes, next, layer.shapeLook?.hard);
  return { shapes: next, tiles: layer.original ? new Map([...[...layer.tiles.keys()].map((key) => [key, () => undefined] as const), ...tiles]) : tiles };
}

/** The step that puts `shapes` into a new layer above the active one, one of strokes if they are such. */
async function addedLayer(context: DocumentEditContext, name: string, shapes: readonly VectorShape[]): Promise<DocumentEditResult> {
  const strokes = shapes.length > 0 && shapes.every(isBrushStroke);
  const layer = { id: context.allocateId!(), name, visible: true, opacity: 1, blend: 'normal' as const, shapes, ...(strokes && { strokes: true as const }) };
  const { changes, content } = await changed(context, { ...layer, shapes: [], tiles: new Map() }, shapes);
  // Its shapes make it a change even where they paint nothing yet, as a line that is only filled.
  return { changes, content, layer: { ...layer, shapes: content.shapes }, reply: { layerId: layer.id } };
}

/** The step that gives `layer` the shapes `next`. */
async function changed(context: DocumentEditContext, layer: VectorLayer, next: readonly VectorShape[]) {
  const { shapes, tiles } = await redrawn(context, layer, next);
  const changes: TileChange[] = [...tiles].map(([key, draw]) => ({
    layerId: layer.id, key, before: layer.tiles.get(key), after: draw()
  }));
  return { changes: changes.filter(({ before, after }) => before || after), content: { layerId: layer.id, shapes } satisfies LayerContent };
}
