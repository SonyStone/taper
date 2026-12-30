import type { DocumentNode } from './document';
import type { SavedDocument } from './storage';
import type { VectorShape } from './vectorShapes';

/**
 * Keeps the shapes of a drawing, strokes among them, as records of their own beside its checkpoint, whose layers list
 * their numbers: a save writes the shapes that are new and removes those that are gone, however many stay. Shapes are
 * immutable, so one that is still the same object is stored already.
 *
 * A checkpoint with numbers for shapes is refused by builds that do not know them.
 */
export function createStoredShapes() {
  const ids = new WeakMap<object, number>();
  /** The numbers the stored checkpoint lists. */
  let stored: ReadonlySet<number> = new Set();
  let nextId = 1;

  return {
    /**
     * `checkpoint` with numbers for its shapes, the records to `put` beside it and those to `remove`. Call `written` once
     * all of it is stored; until then the next call counts from what was stored before.
     */
    split<T extends Checkpoint>(checkpoint: T) {
      const listed = new Map<number, VectorShape>();
      const numbered = withShapes(checkpoint, (shapes) =>
        (shapes as readonly VectorShape[]).map((shape) => {
          let id = ids.get(shape);
          if (id === undefined) {
            id = nextId++;
            ids.set(shape, id);
          }

          listed.set(id, shape);
          return id;
        })
      );
      const before = stored;
      return {
        checkpoint: numbered,
        put: [...listed].filter(([id]) => !before.has(id)),
        remove: [...before].filter((id) => !listed.has(id)),
        written() {
          stored = new Set(listed.keys());
        }
      };
    },

    /** Tells the shapes of `restored` from new ones: it was read from `checkpoint`, as it is stored, and its `records`. */
    adopt(checkpoint: unknown, records: ShapeRecords, restored: RestoredShapes) {
      stored = new Set(records.keys());
      nextId = Math.max(0, ...stored) + 1;
      const { layers, pictures, opened } = checkpoint as StoredCheckpoint;
      const match = (from: readonly StoredLayer[], nodes: readonly DocumentNode[]) => {
        const byId = new Map(nodes.map((node) => [node.id, node]));
        for (const { id, shapes } of from) {
          const node = byId.get(id);
          if (shapes && node && node.kind !== 'group') {
            shapes.forEach((number, index) => {
              if (typeof number === 'number') {
                ids.set(node.shapes![index]!, number);
              }
            });
          }
        }
      };
      match(layers, restored.nodes);
      for (const { id, contents } of pictures ?? []) {
        match(contents?.layers ?? [], restored.pictures?.get(id)?.contents?.nodes ?? []);
      }

      opened?.forEach(({ contents }, index) => match(contents.layers, restored.opened?.[index]?.contents.nodes ?? []));
    }
  };
}

/** The shapes stored beside a checkpoint, by number. */
export type ShapeRecords = ReadonlyMap<number, unknown>;

/** Every shape record of the store `documents`, whose other keys are words. */
export function shapeKeys(): IDBKeyRange {
  return IDBKeyRange.bound(0, Number.MAX_SAFE_INTEGER);
}

/**
 * A stored `checkpoint`, not validated yet, with the shapes of `records` in place of their numbers. One saved before
 * shapes had records stays as it is. Throws for a number without a record.
 */
export function joinShapes(checkpoint: unknown, records: ShapeRecords): unknown {
  if (!checkpoint || typeof checkpoint !== 'object' || !Array.isArray((checkpoint as { layers?: unknown }).layers)) {
    return checkpoint;
  }

  return withShapes(checkpoint as Checkpoint, (shapes) =>
    shapes.map((shape) => {
      if (typeof shape !== 'number') {
        return shape;
      }

      if (!records.has(shape)) {
        throw new Error('A shape of this drawing is missing from the storage.');
      }

      return records.get(shape);
    })
  );
}

/** `checkpoint` with what `change` makes of the shapes of each layer, also within smart objects. */
function withShapes<T extends Checkpoint>(checkpoint: T, change: (shapes: readonly unknown[]) => unknown[]): T {
  const layersOf = <L extends { layers: readonly object[] }>(part: L) => ({
    ...part,
    layers: part.layers.map((layer) =>
      'shapes' in layer && Array.isArray(layer.shapes) ? { ...layer, shapes: change(layer.shapes) } : layer
    )
  });
  const contentsOf = <P extends { contents?: { layers: readonly object[] } }>(part: P) =>
    part.contents ? { ...part, contents: layersOf(part.contents) } : part;
  const { pictures, opened } = checkpoint;
  return {
    ...layersOf(checkpoint),
    ...(pictures ? { pictures: pictures.map(contentsOf) } : {}),
    ...(opened ? { opened: opened.map(contentsOf) } : {})
  };
}

type Checkpoint = Pick<SavedDocument, 'layers' | 'pictures' | 'opened'>;
type StoredLayer = { id: string; shapes?: readonly unknown[] };
type StoredCheckpoint = {
  layers: readonly StoredLayer[];
  pictures?: readonly { id: string; contents?: { layers: readonly StoredLayer[] } }[];
  opened?: readonly { contents: { layers: readonly StoredLayer[] } }[];
};
type RestoredShapes = {
  nodes: readonly DocumentNode[];
  pictures?: ReadonlyMap<string, { contents?: { nodes: readonly DocumentNode[] } }>;
  opened?: readonly { contents: { nodes: readonly DocumentNode[] } }[];
};
