import type { VectorShape } from '@taperpaint/core/vectorShapes';
import type { PaintOutputEnvelope } from '@taperpaint/core/protocol';

/**
 * The shapes of each layer in a state the worker reports, by the layer's id: a number for one that the page has from the
 * state before, and with a number the page will know it by for a new one. Undefined for a layer whose shapes all stayed.
 */
type SharedShapes = Record<string, (number | [number, VectorShape])[] | undefined>;

/** A state without the shapes of its layers, which come beside it. */
export type StateWithShapes = PaintOutputEnvelope & { shapes?: SharedShapes };

type State = Extract<PaintOutputEnvelope['payload'], { type: 'state' }>;
type Known = Map<string, readonly VectorShape[]>;

/**
 * Has the worker post each shape once. The engine reports its state often, and a layer may hold hundreds of strokes with
 * all that the pen did, which take longer to copy than a frame. A shape that changes is another object to the engine.
 * The work of a state goes with the layers whose shapes changed, not with all shapes of the drawing.
 */
export function createShapeSender() {
  const numbers = new WeakMap<VectorShape, number>();
  let last = 0;
  /** What the page has: the layers of the latest state. */
  let sent: Known = new Map();
  return (event: PaintOutputEnvelope): StateWithShapes => {
    if (event.payload.type !== 'state') {
      return event;
    }

    const layers: Known = new Map(event.payload.document.nodes.flatMap(({ id, ...node }) => ('shapes' in node && node.shapes ? [[id, node.shapes] as const] : [])));
    if (!layers.size) {
      sent = layers;
      return event;
    }

    const added = new Set<VectorShape>();
    let everywhere: Set<VectorShape> | undefined;
    const shapes: SharedShapes = {};
    for (const [id, own] of layers) {
      if (sent.get(id) === own) {
        shapes[id] = undefined;
        continue;
      }

      const before = new Set(sent.get(id));
      // A shape that comes from another layer is looked for in all of them.
      const known = (shape: VectorShape) => before.has(shape) || added.has(shape) || (everywhere ??= new Set([...sent.values()].flat())).has(shape);
      shapes[id] = own.map((shape) => {
        const number = numbers.get(shape);
        if (number !== undefined && known(shape)) {
          return number;
        }

        numbers.set(shape, ++last);
        added.add(shape);
        return [last, shape];
      });
    }

    sent = layers;
    return { ...event, payload: withShapes(event.payload, () => undefined), shapes } as StateWithShapes;
  };
}

/** The page's side of {@link createShapeSender}: puts the shapes back, as the same objects for as long as they stay the same. */
export function createShapeReceiver() {
  /** The shapes of the latest state by number, and how often it has each. */
  const known = new Map<number, { shape: VectorShape; uses: number }>();
  let layers: Known = new Map();
  let numbers = new Map<string, readonly number[]>();
  return (data: unknown): unknown => {
    const event = data as StateWithShapes;
    if (event?.payload?.type !== 'state') {
      return data;
    }

    const { shapes, ...own } = event;
    const next: Known = new Map();
    const nextNumbers = new Map<string, readonly number[]>();
    for (const [id, refs] of Object.entries(shapes ?? {})) {
      if (!refs) {
        next.set(id, layers.get(id)!);
        nextNumbers.set(id, numbers.get(id)!);
        continue;
      }

      const entries = refs.map((ref) => {
        const number = typeof ref === 'number' ? ref : ref[0];
        if (typeof ref !== 'number') {
          known.set(number, { shape: ref[1], uses: 0 });
        }

        const entry = known.get(number)!;
        entry.uses++;
        return [number, entry.shape] as const;
      });
      next.set(id, entries.map(([, shape]) => shape));
      nextNumbers.set(id, entries.map(([number]) => number));
    }

    // Those that no layer has any more go once all layers have taken theirs.
    for (const [id, before] of numbers) {
      for (const number of nextNumbers.get(id) === before ? [] : before) {
        const entry = known.get(number)!;
        if (!--entry.uses) {
          known.delete(number);
        }
      }
    }

    layers = next;
    numbers = nextNumbers;
    return next.size ? { ...own, payload: withShapes(event.payload, (id) => next.get(id)) } : own;
  };
}

/** `state` with the shapes that `of` names for each layer that has some. */
function withShapes(state: State, of: (id: string) => readonly VectorShape[] | undefined): State {
  const { document } = state;
  const own = <Node extends { id: string }>(node: Node): Node => {
    if ('shapes' in node && node.shapes || of(node.id)) {
      return { ...node, shapes: of(node.id) };
    }

    return node;
  };
  return { ...state, document: { ...document, layers: document.layers.map(own), nodes: document.nodes.map(own) } };
}
