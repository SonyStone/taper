import type { Point } from '@taperpaint/core/camera';
import type { DocumentNode } from '@taperpaint/core/document';
import type { CanvasContact } from '@taperpaint/core/input';
import { outlineBounds } from '@taperpaint/core/vectorShapes';
import type { Result } from 'neverthrow';
import { createEffect, createMemo, createSignal, getOwner, isDisposed } from 'solid-js';
import type { PaintError } from '../../shared/errors';
import type { ChosenLayers } from '../layers';
import type { Shapes } from '../shapes';
import type { CarriedLayers, Transform } from '../transform';
import type { LayerBounds } from './layerBoundsEdit';

/**
 * The tool that points at things: a press of a pen or a mouse selects what shows on top there, a shape of a vector layer
 * or a layer of pixels, and a drag moves it. Beside everything a drag picks with a box what it touches, and a tap lets go
 * of all. Shapes are taken hold of as `createShapes` does; this adds the layers of pixels, which move whole or as far as
 * they are selected, as one undo step. A press that does not move changes nothing in the drawing. Hidden layers are left
 * alone. The lock of a layer's empty pixels is for painting: moved it has the same pixels, as with a transform.
 *
 * Several layers are held together as `ChosenLayers` has them, wherever they were chosen, and with them the selected
 * shapes. A press with Shift, or while `several` of the shapes is on, puts what is there to them or takes it from them. A
 * drag on any of them moves all as one undo step, and a press on one that does not move leaves that one alone. A frame goes
 * by its name, not with these.
 *
 * Which layers are painted at a point is asked of the engine. A press on shapes that no pixels can lie over does not wait
 * for that, and any other follows the hand from where it was once the answer is there. Must be created within a Solid
 * owner.
 */
export function createSelectTool(options: {
  chosen: () => boolean;
  shapes: Pick<Shapes, 'canvasAction' | 'under' | 'holds' | 'deselect' | 'chosen' | 'layerOfChosen' | 'select' | 'within'> & { several: () => boolean };
  /** The layers and folders chosen together, here or in the list of layers. */
  layers: ChosenLayers;
  nodes: () => readonly LayerNode[];
  activeLayer: () => string;
  /** Changes with everything that is done to the drawing. */
  revision: () => number;
  /** The layers painted at a place of the canvas in CSS pixels, topmost first; see `PaintEngine.layersAt`. */
  layersAt: (point: Point) => Promise<Result<string[], PaintError>>;
  /** The layers of pixels painted in a box, bottom to top; see `layersInBoxEdit`. */
  layersIn: (box: readonly Point[]) => Promise<readonly string[]>;
  /** The box around what is painted on some layers and in some folders. */
  boundsOf: (ids: readonly string[]) => Promise<LayerBounds | undefined>;
  selectLayer: (id: string) => Promise<unknown>;
  /** Whether some of the canvas is selected, which a drag then moves of the layer. */
  selected: () => boolean;
  transform: Pick<Transform, 'carry' | 'active' | 'carried'>;
  toScreen: (point: Point) => Point;
  /** CSS pixels a document pixel takes. */
  scale: () => number;
  canEdit: () => boolean;
  onError: (error: PaintError) => void;
}) {
  const owner = getOwner()!;
  const { shapes, transform, layers } = options;
  /** The layer of pixels that a press selected. */
  const [picked, setPicked] = createSignal<string>();
  const [bounds, setBounds] = createSignal<{ layers: readonly string[]; revision: number; box: LayerBounds }>();
  /** How far the held layers are moved until the drawing has them there. */
  const [moved, setMoved] = createSignal<Point>();
  let contact: Contact | undefined;
  /** The press that began last, also after it ended: what an earlier one asked for is out of date then. */
  let latest: Contact | undefined;
  const byId = createMemo(() => new Map(options.nodes().map((node) => [node.id, node])));
  /** Those chosen together that a drag can move. */
  const together = createMemo(() => layers.ids().filter((id) => !byId().get(id)?.frame), { equals: sameItems });
  const held = createMemo((): readonly string[] => {
    if (!options.chosen() || (transform.active() && !transform.carried())) {
      return [];
    }

    const id = picked();
    return together().length ? together() : id !== undefined && id === options.activeLayer() ? [id] : [];
  }, { equals: sameItems });

  createEffect(() => [held(), options.revision()] as const, ([layers, revision]) => {
    if (layers.length) {
      void options.boundsOf(layers).then((box) => {
        if (!isDisposed(owner)) {
          setBounds(box && { layers, revision, box });
          setMoved(undefined);
        }
      });
    }
  });

  return {
    /** The layers and folders that are held, which the next drag on one of them moves. */
    held,
    /** Whether layers are held together, and the selected shapes with them, so that these have no handles of their own. */
    together: () => options.chosen() && together().length > 0,
    /** The box around all that is held, where a drag has it; none while that is not known for the drawing as it is. */
    outline: (): LayerBounds | undefined => {
      const [at, by = { x: 0, y: 0 }] = [bounds(), moved()];
      if (!at || at.layers !== held() || (!moved() && at.revision !== options.revision())) {
        return undefined;
      }

      // The drawing tells where shapes are at once, while the box of pixels has to be read.
      const shapesBy = at.revision === options.revision() ? by : { x: 0, y: 0 };
      const own = together().length ? shapes.chosen().map((shape) => movedBox(outlineBounds(shape), shapesBy)) : [];
      return own.reduce(boxAround, movedBox(at.box, by));
    },
    /** Canvas contact handler for `attachInput`. */
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'altKey' | 'pointerType'>) =>
        options.chosen() && !transform.active() && !event.altKey && event.pointerType !== 'touch',
      run(point: Point, press: CanvasContact) {
        contact = undefined;
        if (!options.canEdit()) {
          return;
        }

        const adds = press.shiftKey || shapes.several();
        const pressed: Contact = { start: point, press, adds, own: adds ? held() : [], moved: false, ended: undefined };
        contact = pressed;
        latest = pressed;
        // What is selected stays in hand, whatever lies over it.
        const under = shapes.holds(point) ? shapes.layerOfChosen() : shapes.under(point)?.layerId;
        if (shapes.holds(point) || !pixelsOver(options.nodes(), under)) {
          takeShapes(pressed, under);
        } else {
          void find(pressed, under);
        }
      },
      move(point: Point, drag: CanvasContact) {
        if (!contact) {
          return;
        }

        const { start } = contact;
        contact.moved ||= Math.hypot(point.x - start.x, point.y - start.y) * options.scale() > tapSlop;
        contact.latest = { point, drag };
        contact.follow?.(contact.latest);
      },
      end(cancelled: boolean = false) {
        const ended = contact;
        contact = undefined;
        if (ended) {
          ended.ended = cancelled ? 'cancelled' : 'released';
          ended.finish?.(ended.ended);
        }
      }
    }
  };

  /** Finds out what lies under a press and takes hold of it, with all that the hand did meanwhile. `under` is the layer of a shape there. */
  async function find(pressed: Contact, under: string | undefined) {
    const found = await options.layersAt(options.toScreen(pressed.start));
    if (isDisposed(owner) || pressed.ended === 'cancelled') {
      return;
    }

    if (found.isErr()) {
      options.onError(found.error);
      return;
    }

    const painted = found.value.filter((id) => byId().has(id));
    const top = painted[0];
    // Shift is about what shows on top, while a drag moves what is held, whatever lies over it.
    if ((pressed.adds ? painted.slice(0, 1) : painted).some((id) => holder(id) !== undefined)) {
      takeTogether(pressed, holdsPixels(byId().get(top!)!) ? top : undefined);
    } else if (top !== undefined && holdsPixels(byId().get(top)!)) {
      await takeLayer(pressed, top);
    } else {
      takeShapes(pressed, under);
    }
  }

  /** Leaves a press to the shapes, unless what it is on is held together with layers. */
  function takeShapes(pressed: Contact, under: string | undefined) {
    if (together().length && under !== undefined && (shapes.holds(pressed.start) || holder(under) !== undefined)) {
      takeTogether(pressed, undefined);
      return;
    }

    if (!pressed.adds) {
      letGo();
    } else if (under !== undefined && pressed.own.length) {
      // The layer that a press selected stays held with the shape that is put to it.
      layers.choose(pressed.own);
    }

    const { canvasAction } = shapes;
    canvasAction.run(pressed.start, { ...pressed.press, shiftKey: pressed.adds });
    follow(pressed, ({ point, drag }) => canvasAction.move(point, drag), (ended) => {
      const box = canvasAction.end(ended === 'cancelled');
      if (box) {
        void pickLayers(pressed, box);
      } else if (under === undefined && ended === 'released' && !pressed.moved) {
        letGo();
      }
    });
  }

  /** Puts the layers in a box to the shapes that were picked with it, or to what is held. */
  async function pickLayers(pressed: Contact, { box, layerId }: NonNullable<ReturnType<Shapes['canvasAction']['end']>>) {
    // Of a layer whose shapes were not picked one by one all have to be in the box for it to go as a whole.
    const whole = shapes.within(box).filter((layer) => layer.all && layer.layerId !== layerId).map((layer) => layer.layerId);
    const painted = await options.layersIn(box);
    if (isDisposed(owner) || latest !== pressed) {
      return;
    }

    const inBox = new Set([...whole, ...painted]);
    const found = options.nodes().map(({ id }) => id).filter((id) => inBox.has(id));
    const { own } = pressed;
    const top = found.at(-1);
    const alone = layerId === undefined && !shapes.chosen().length && !own.length;
    if (alone && found.length === 1 && painted.length) {
      setPicked(top);
    } else if (top !== undefined || layerId !== undefined) {
      layers.choose([...own, ...found]);
    }

    // Shapes are selected on the active layer only, which stays with them.
    if (alone && top !== undefined && !found.includes(options.activeLayer())) {
      await options.selectLayer(top);
    }
  }

  /** Selects a layer of pixels, and moves it once the press becomes a drag. */
  async function takeLayer(pressed: Contact, id: string) {
    if (pressed.adds && held().includes(id)) {
      drag(pressed, () => carriedWith(held()), letGo);
      return;
    }

    if (pressed.adds) {
      const all = [...pressed.own, id];
      const add = () => (all.length > 1 || shapes.chosen().length ? layers.choose(all) : selectAlone(id));
      drag(pressed, () => (add(), carriedWith(all)), add);
      return;
    }

    await selectAlone(id);
    if (!isDisposed(owner) && pressed.ended !== 'cancelled') {
      drag(pressed, () => (options.selected() ? undefined : { layers: [id] }));
    }
  }

  /**
   * Has a drag move all that is held together, and a press leave it at what shows on top there: the layer `id`, or the
   * shape without one. With Shift that is taken from the others.
   */
  function takeTogether(pressed: Contact, id: string | undefined) {
    drag(pressed, () => carriedWith(together()), () => {
      const shape = id === undefined ? shapes.under(pressed.start) : undefined;
      const layer = id ?? shape?.layerId;
      const holds = layer !== undefined ? holder(layer) : undefined;
      if (pressed.adds && holds !== undefined) {
        layers.toggle(holds);
      } else if (pressed.adds) {
        shapes.canvasAction.run(pressed.start, { ...pressed.press, shiftKey: true });
        shapes.canvasAction.end(false);
      } else if (shape) {
        letGo();
        void shapes.select(shape);
      } else if (id !== undefined) {
        void selectAlone(id);
      }
    });
  }

  /** Moves what `carry` names once the press becomes a drag; `tap` is for one that does not. */
  function drag(pressed: Contact, carry: () => CarriedLayers | undefined, tap?: () => void) {
    let carried: ReturnType<Transform['carry']> | undefined;
    follow(
      pressed,
      ({ point }) => {
        if (pressed.moved) {
          carried ??= transform.carry(carry());
          // Whole pixels: none is mixed with its neighbors.
          const by = { x: Math.round(point.x - pressed.start.x), y: Math.round(point.y - pressed.start.y) };
          if (carried) {
            setMoved(by);
            carried.move(by);
          }
        }
      },
      (ended) => {
        if (!pressed.moved && ended === 'released') {
          tap?.();
        }

        void carried?.end(ended === 'cancelled').then((kept) => {
          // One that is kept stays there until the box is read anew.
          if (!kept && !isDisposed(owner)) {
            setMoved(undefined);
          }
        });
      }
    );
  }

  /** `ids` with the selected shapes; a layer goes whole where all of its shapes do. */
  function carriedWith(ids: readonly string[]): CarriedLayers {
    const [layerId, own] = [shapes.layerOfChosen(), shapes.chosen()];
    if (layerId === undefined || !own.length || holder(layerId, ids) !== undefined) {
      return { layers: [...ids] };
    }

    return byId().get(layerId)?.shapes?.length === own.length
      ? { layers: [...ids, layerId] }
      : { layers: [...ids], shapes: { layerId, ids: own.map(({ id }) => id) } };
  }

  /** Which of `ids` layer `id` goes with: itself, or a folder that it is in. */
  function holder(id: string, ids: readonly string[] = together()): string | undefined {
    for (let node = byId().get(id); node; node = byId().get(node.parentId ?? '')) {
      if (ids.includes(node.id)) {
        return node.id;
      }
    }
  }

  /** Selects a layer in place of all that was. */
  async function selectAlone(id: string) {
    shapes.deselect();
    layers.choose([]);
    setPicked(id);
    if (id !== options.activeLayer()) {
      await options.selectLayer(id);
    }
  }

  function letGo() {
    setPicked(undefined);
    layers.choose([]);
  }

  /** Has `move` and `end` get what the hand does from now on, and first what it did already. */
  function follow(pressed: Contact, move: NonNullable<Contact['follow']>, end: NonNullable<Contact['finish']>) {
    if (pressed.latest) {
      move(pressed.latest);
    }

    if (pressed.ended) {
      end(pressed.ended);
      return;
    }

    pressed.follow = move;
    pressed.finish = end;
  }
}

export type SelectTool = ReturnType<typeof createSelectTool>;

type LayerNode = Pick<DocumentNode, 'id' | 'kind' | 'visible' | 'parentId'> & {
  shapes?: readonly unknown[]; tileCount?: number; isAdjustment?: boolean; frame?: unknown;
};

/** One press, with what the hand did until it is known what it holds. */
type Contact = {
  start: Point;
  press: CanvasContact;
  /** What it is on goes to what is held, or leaves it. */
  adds: boolean;
  /** What was held then, for a press that puts something to it. */
  own: readonly string[];
  /** The press went far enough to be a drag. */
  moved: boolean;
  latest?: { point: Point; drag: CanvasContact };
  ended: 'released' | 'cancelled' | undefined;
  follow?: (at: { point: Point; drag: CanvasContact }) => void;
  finish?: (ended: 'released' | 'cancelled') => void;
};

/** Whether pixels may show over what is on `layer`, or anywhere without one. `nodes` go from the bottom up. */
function pixelsOver(nodes: readonly LayerNode[], layer: string | undefined): boolean {
  return nodes.slice(nodes.findIndex(({ id }) => id === layer) + 1).some((node) => node.visible && holdsPixels(node) && !!node.tileCount);
}

function movedBox({ left, top, right, bottom }: LayerBounds, by: Point): LayerBounds {
  return { left: left + by.x, top: top + by.y, right: right + by.x, bottom: bottom + by.y };
}

function boxAround(a: LayerBounds, b: LayerBounds): LayerBounds {
  return { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) };
}

function sameItems(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function holdsPixels(node: LayerNode) {
  return node.kind === 'raster' && !node.shapes && !node.isAdjustment;
}

/** How far a contact moves before it is a drag, in CSS pixels. */
const tapSlop = 4;
