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

    const known = new Set([...sent.values()].flat());
    const shapes: SharedShapes = {};
    for (const [id, own] of layers) {
      shapes[id] = sent.get(id) === own ? undefined : own.map((shape) => {
        const number = numbers.get(shape);
        if (number !== undefined && known.has(shape)) {
          return number;
        }

        numbers.set(shape, ++last);
        known.add(shape);
        return [last, shape];
      });
    }

    sent = layers;
    return { ...event, payload: withShapes(event.payload, () => undefined), shapes } as StateWithShapes;
  };
}

/** The page's side of {@link createShapeSender}: puts the shapes back, as the same objects for as long as they stay the same. */
export function createShapeReceiver() {
  let known = new Map<number, VectorShape>();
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
      refs?.forEach((ref) => {
        if (typeof ref !== 'number') {
          known.set(...ref);
        }
      });
      next.set(id, refs ? refs.map((ref) => known.get(typeof ref === 'number' ? ref : ref[0])!) : layers.get(id)!);
      nextNumbers.set(id, refs ? refs.map((ref) => (typeof ref === 'number' ? ref : ref[0])) : numbers.get(id)!);
    }

    known = new Map([...nextNumbers].flatMap(([id, own]) => own.map((number, index) => [number, next.get(id)![index]!] as const)));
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
