import type { Point } from '@taperpaint/core/camera';
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import type { Contour } from '@taperpaint/geometry';
import { createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { engineError, type PaintError } from '../../shared/errors';
import type { AreaUse, Shapes, VectorCommand, VectorLayerView } from '../shapes';
import type { Divide } from './divideHere';
import { divideShapes, type DividedShapes } from './divideShapes';

/**
 * The part of the shape tool that works on the areas between outlines. A tap on an area, or a sweep over several, makes
 * one of them: `fill` puts a shape with the current color there, on the active vector layer, for the lines of all layers
 * that show; `join` makes one shape of what lies there of the selected shapes, or unless several are selected of all of
 * the active layer, and `cut` takes that away. Each is one undo step. Under a pen or a mouse the area shows before it is pressed.
 * Touch keeps navigating. Must be created within a Solid owner.
 */
export function createAreas(options: {
  /** The shape tool is active with areas chosen. */
  active: () => boolean;
  shapes: Pick<Shapes, 'chosen' | 'choose' | 'settings'> & { canvasAction: Pick<Shapes['canvasAction'], 'enabled'> };
  /** The vector layers that show, bottom to top. */
  layers: () => readonly VectorLayerView[];
  activeLayer: () => string;
  /** The current color, `#rrggbb`. */
  color: () => string;
  /** Where a pen or a mouse is over the drawing without pressing, if one is. */
  hovered: () => Point | undefined;
  /** CSS pixels a document pixel takes. */
  scale: () => number;
  canEdit: () => boolean;
  /** Changes the drawing, as one undo step. */
  commit: (command: VectorCommand) => Promise<OperationSettlement>;
  /** Finds areas between lines, off this thread where they may be many; see `createDivider`. */
  divide: Divide;
  onError: (error: PaintError) => void;
}) {
  const [picked, setPicked] = createSignal<{ scope: Scope; areas: ReadonlySet<number> }>();
  let contact: Contact | undefined;

  const scope = createMemo((): Scope | undefined => {
    if (!options.active()) {
      return undefined;
    }

    const { areas: use, gap } = options.shapes.settings();
    const layers = options.layers();
    const active = layers.find(({ id }) => id === options.activeLayer());
    if (use === 'fill') {
      return scopeOf(use, gap, layers.flatMap(({ shapes }) => shapes), layers, active?.id);
    }

    const chosen = options.shapes.chosen();
    // One alone, as the last drawn one is, has no parts to join.
    const several = chosen.length > 1;
    return active && scopeOf(use, gap, several ? chosen : active.shapes, layers, active.id, several);
  }, { equals: sameScope });
  /** The areas found last, which may be those of an earlier scope. */
  const [divided, setDivided] = createSignal<{ scope: Scope; areas: DividedShapes }>();
  const known = createMemo(() => (divided()?.scope === scope() ? divided()?.areas : undefined));
  /** The areas of the latest scope, which are on their way at first. */
  let ready: { scope: Scope; areas: Promise<DividedShapes | undefined> } | undefined;

  createEffect(scope, (scope) => {
    contact = undefined;
    if (!scope) {
      ready = undefined;
      return;
    }

    const own: NonNullable<typeof ready> = { scope, areas: divideShapes(scope.shapes, scope.gap, options.divide).catch((cause: unknown) => {
      if (ready === own) {
        options.onError(engineError('failed', 'The areas between these shapes could not be found.', cause));
      }

      return undefined;
    }) };
    ready = own;
    void own.areas.then((areas) => {
      if (areas && ready === own) {
        setDivided({ scope, areas });
      }
    });
  });

  onCleanup(() => {
    ready = undefined;
  });

  return {
    /** What the canvas shows: the outline of the picked areas, or of the one under the pointer; undefined for another tool. */
    view: createMemo((): AreasView | undefined => {
      if (!options.active()) {
        return undefined;
      }

      const { areas: use } = options.shapes.settings();
      const now = known();
      const own = picked()?.scope === scope() ? picked() : undefined;
      const pointer = own ? undefined : options.hovered();
      const under = now && pointer && now.at(pointer);
      const areas = own ? own.areas : new Set(under === undefined ? [] : [under]);
      return { use, outline: now && areas.size ? now.outline(areas) : [] };
    }),
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'altKey' | 'pointerType'>) => options.active() && options.shapes.canvasAction.enabled(event),
      run(point: Point) {
        contact = ready && options.canEdit() ? { ...ready, way: [point], picked: new Set() } : undefined;
        follow();
      },
      move(point: Point) {
        contact?.way.push(point);
        follow();
      },
      end(cancelled: boolean) {
        const ended = contact;
        contact = undefined;
        if (ended && !cancelled) {
          void use(ended);
        } else {
          setPicked(undefined);
        }
      }
    }
  };

  /** Shows what the contact went over so far, once the areas are known. */
  function follow() {
    const now = divided();
    if (contact && now?.scope === contact.scope) {
      goOver(contact, now.areas);
      setPicked({ scope: contact.scope, areas: new Set(contact.picked) });
    }
  }

  /** Picks every area on the part of the way that was not looked at yet. */
  function goOver({ way, picked }: Contact, areas: DividedShapes) {
    const step = sweepStep / options.scale();
    const [first, ...others] = way;
    let from = first!;
    for (const to of [from, ...others]) {
      const count = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / step));
      for (let index = 1; index <= count; index++) {
        const area = areas.at({ x: from.x + ((to.x - from.x) * index) / count, y: from.y + ((to.y - from.y) * index) / count });
        if (area !== undefined) {
          picked.add(area);
        }
      }

      from = to;
    }

    way.splice(0, way.length - 1);
  }

  async function use(ended: Contact) {
    const { scope } = ended;
    const areas = await ended.areas;
    // The shapes may be others by now, as after an undo while the areas were looked for.
    if (areas && ready?.scope === scope && options.canEdit()) {
      goOver(ended, areas);
      const paint = { fill: options.color() };
      if (scope.use === 'fill') {
        await fill(scope, areas, ended.picked, paint.fill);
      } else {
        const taken = areas.take(ended.picked, scope.use === 'join', paint);
        if (taken) {
          const settled = await options.commit({ action: 'replace', layerId: scope.layerId!, ids: taken.ids, shapes: taken.shapes });
          if (settled.status === 'committed' && scope.chosen) {
            // The next sweep goes on with the same shapes and what became of them.
            const gone = new Set(taken.ids);
            options.shapes.choose(scope.layerId!, [...scope.shapes.flatMap(({ id }) => (gone.has(id) ? [] : [id])), ...taken.shapes.map(({ id }) => id)]);
          }
        }
      }
    }

    // Another contact may be under way.
    if (!contact) {
      setPicked(undefined);
    }
  }

  async function fill({ shapes, layers, layerId }: Scope, areas: DividedShapes, picked: ReadonlySet<number>, color: string) {
    // Without an active vector layer the fill goes to the topmost one, where the lines are.
    const layer = layers.find(({ id }) => id === layerId) ?? layers.at(-1);
    if (!layer) {
      return;
    }

    const first = shapes.indexOf(layer.shapes[0]!);
    const filled = areas.fill(picked, color, layer.shapes.map((_, index) => first + index));
    if (filled) {
      await options.commit('painted' in filled
        ? { action: 'put', layerId: layer.id, shapes: [filled.painted] }
        : { action: 'insert', layerId: layer.id, place: filled.place, shape: filled.added });
    }
  }
}

export type Areas = ReturnType<typeof createAreas>;

/** The outline of the areas shown, and what a press makes of them. */
export type AreasView = { use: AreaUse; outline: readonly Contour[] };

/** The shapes whose areas are looked at. Those of `join` and `cut` are of the layer `layerId`, `chosen` if they are the selected ones. */
type Scope = { use: AreaUse; gap: number; shapes: readonly VectorShape[]; layers: readonly VectorLayerView[]; layerId: string | undefined; chosen: boolean };
type Contact = { scope: Scope; areas: Promise<DividedShapes | undefined>; way: Point[]; picked: Set<number> };

function scopeOf(use: AreaUse, gap: number, shapes: readonly VectorShape[], layers: readonly VectorLayerView[], layerId: string | undefined, chosen = false): Scope {
  return { use, gap, shapes, layers, layerId, chosen };
}

function sameScope(a: Scope | undefined, b: Scope | undefined): boolean {
  return a === b || (!!a && !!b && a.use === b.use && a.gap === b.gap && a.layerId === b.layerId && a.chosen === b.chosen &&
    a.shapes.length === b.shapes.length && a.shapes.every((shape, index) => shape === b.shapes[index]) &&
    a.layers.length === b.layers.length && a.layers.every(({ id }, index) => id === b.layers[index]!.id));
}

/** How far apart the points of a sweep are looked at, in CSS pixels. */
const sweepStep = 2;
