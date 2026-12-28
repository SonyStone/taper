import { defineDocumentEdit, type DocumentEditContext, type DocumentEditResult } from '@taperpaint/core/composition/documentEdit';
import type { Layer, TileChange } from '@taperpaint/core/document';
import { vectorShapeSchema, type VectorShape } from '@taperpaint/core/vectorShapes';
import { redrawnTiles } from '@taperpaint/core/vectorTiles';
import { z } from 'zod';

/**
 * The engine half of the shape tool: changes the shapes of a vector layer and draws the tiles they reach anew, as one
 * undo step. `add` puts a shape on top of the active vector layer, or into a new one above where another layer is active.
 * `preview` shows shapes changed without changing the drawing, until `put` keeps them or `cancel` drops them. Runs in the
 * drawing engine's realm.
 */
export const vectorEdit = defineDocumentEdit({
  id: 'vector',
  parse: (input: unknown) => vectorCommandSchema.parse(input),
  async run(context, command): Promise<DocumentEditResult> {
    switch (command.action) {
      case 'add': {
        const { shape, name } = command;
        const active = context.mask ? undefined : context.active;
        if (active?.shapes) {
          const layer = editable(active);
          return { ...changed(layer, [...layer.shapes, shape]), reply: { layerId: layer.id } };
        }

        const layer = { id: context.allocateId!(), name, visible: true, opacity: 1, blend: 'normal' as const, shapes: [shape] };
        const { changes } = changed({ ...layer, shapes: [], tiles: new Map() }, layer.shapes);
        return { changes, layer, reply: { layerId: layer.id } };
      }
      case 'preview': {
        const layer = vectorLayer(context, command.layerId);
        const next = replaced(layer, command.shapes);
        // What an earlier preview changed shows as it is in the drawing again.
        const { keys = [] } = (context.state.get() ?? {}) as { keys?: string[] };
        const drawn = redrawnTiles(layer.shapes, next);
        const tiles = new Map(keys.map((key) => [key, layer.tiles.get(key)] as const));
        drawn.forEach((draw, key) => tiles.set(key, draw()));
        context.state.set({ keys: [...drawn.keys()] });
        context.preview.show(await Promise.all([...tiles].map(async ([key, data]) => ({
          layerId: layer.id, key, pixels: data && (await context.readTile(data))
        }))));
        return { changes: [] };
      }
      case 'cancel':
        context.state.set(undefined);
        context.preview.clear();
        return { changes: [] };
      case 'put': {
        const layer = vectorLayer(context, command.layerId);
        context.state.set(undefined);
        context.preview.clear();
        return changed(layer, replaced(layer, command.shapes));
      }
      case 'remove': {
        const layer = vectorLayer(context, command.layerId);
        const gone = new Set(command.ids);
        return changed(layer, layer.shapes.filter(({ id }) => !gone.has(id)));
      }
    }
  }
});

/** A command of the shape tool; see {@link vectorEdit}. */
export type VectorCommand = z.infer<typeof vectorCommandSchema>;

/** What {@link vectorEdit} takes. */
export const vectorCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add'), shape: vectorShapeSchema, /** What a new layer is called. */ name: z.string().max(200) }),
  z.object({ action: z.literal('preview'), layerId: z.string(), shapes: z.array(vectorShapeSchema) }),
  z.object({ action: z.literal('cancel') }),
  z.object({ action: z.literal('put'), layerId: z.string(), shapes: z.array(vectorShapeSchema) }),
  z.object({ action: z.literal('remove'), layerId: z.string(), ids: z.array(z.string()) })
]);

type VectorLayer = Layer & { shapes: readonly VectorShape[] };

function vectorLayer(context: DocumentEditContext, id: string): VectorLayer {
  const layer = context.layers.find((candidate) => candidate.id === id);
  if (!layer?.shapes) {
    throw new Error('This layer has no shapes any more.');
  }

  return editable(layer);
}

function editable(layer: Layer): VectorLayer {
  if (!layer.visible) {
    throw new Error('Show the layer before changing its shapes.');
  }

  return layer as VectorLayer;
}

/** The shapes of `layer` with `shapes` in place of those of the same id. */
function replaced(layer: VectorLayer, shapes: readonly VectorShape[]) {
  const byId = new Map(shapes.map((shape) => [shape.id, shape]));
  return layer.shapes.map((shape) => byId.get(shape.id) ?? shape);
}

/** The step that gives `layer` the shapes `next`. */
function changed(layer: VectorLayer, next: readonly VectorShape[]): DocumentEditResult {
  const changes: TileChange[] = [...redrawnTiles(layer.shapes, next)].map(([key, draw]) => ({
    layerId: layer.id, key, before: layer.tiles.get(key), after: draw()
  }));
  return { changes: changes.filter(({ before, after }) => before || after), content: { layerId: layer.id, shapes: next } };
}
