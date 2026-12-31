import type { Point } from '@taperpaint/core/camera';
import type { DocumentNode } from '@taperpaint/core/document';
import type { CanvasContact } from '@taperpaint/core/input';
import type { Result } from 'neverthrow';
import { createEffect, createMemo, createSignal, getOwner, isDisposed } from 'solid-js';
import type { PaintError } from '../../shared/errors';
import type { Shapes } from '../shapes';
import type { Transform } from '../transform';
import type { LayerBounds } from './layerBoundsEdit';

/**
 * The tool that points at things: a press of a pen or a mouse selects what shows on top there, a shape of a vector layer
 * or a layer of pixels, and a drag moves it. Beside everything a drag picks shapes with a box and a tap lets go of all.
 * Shapes are taken hold of as `createShapes` does; this adds the layers of pixels, which move with a transform, as one
 * undo step. A press that does not move changes nothing in the drawing. Hidden layers are left alone. The lock of a layer's
 * empty pixels is for painting: moved it has the same pixels, as with a transform.
 *
 * Which layers are painted at a point is asked of the engine. A press on shapes that no pixels can lie over does not wait
 * for that, and any other follows the hand from where it was once the answer is there. Must be created within a Solid
 * owner.
 */
export function createSelectTool(options: {
  chosen: () => boolean;
  shapes: Pick<Shapes, 'canvasAction' | 'under' | 'holds' | 'deselect'>;
  nodes: () => readonly LayerNode[];
  activeLayer: () => string;
  /** Changes with everything that is done to the drawing. */
  revision: () => number;
  /** The layers painted at a place of the canvas in CSS pixels, topmost first; see `PaintEngine.layersAt`. */
  layersAt: (point: Point) => Promise<Result<string[], PaintError>>;
  boundsOf: (layer: string) => Promise<LayerBounds | undefined>;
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
  const { shapes, transform } = options;
  /** The layer of pixels that a press selected. */
  const [picked, setPicked] = createSignal<string>();
  const [bounds, setBounds] = createSignal<{ layer: string; revision: number; box: LayerBounds }>();
  /** How far the held layer is moved until the drawing has it there. */
  const [moved, setMoved] = createSignal<Point>();
  let contact: Contact | undefined;
  const held = createMemo(() => {
    const id = picked();
    return options.chosen() && id === options.activeLayer() && (!transform.active() || transform.carried()) ? id : undefined;
  });

  createEffect(() => [held(), options.revision()] as const, ([layer, revision]) => {
    if (layer) {
      void options.boundsOf(layer).then((box) => {
        if (!isDisposed(owner)) {
          setBounds(box && { layer, revision, box });
          setMoved(undefined);
        }
      });
    }
  });

  return {
    /** The layer of pixels that is held, which the next drag on it moves. */
    held,
    /** The box around it, where a drag has it; none while that is not known for the drawing as it is. */
    outline: (): LayerBounds | undefined => {
      const [at, by = { x: 0, y: 0 }] = [bounds(), moved()];
      return at && at.layer === held() && (moved() || at.revision === options.revision())
        ? { left: at.box.left + by.x, top: at.box.top + by.y, right: at.box.right + by.x, bottom: at.box.bottom + by.y }
        : undefined;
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

        const pressed: Contact = { start: point, press, moved: false, ended: undefined };
        contact = pressed;
        // What is selected stays in hand, whatever lies over it.
        if (shapes.holds(point) || !pixelsOver(options.nodes(), shapes.under(point)?.layerId)) {
          takeShapes(pressed);
        } else {
          void find(pressed);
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

  /** Finds out what lies under a press and takes hold of it, with all that the hand did meanwhile. */
  async function find(pressed: Contact) {
    const found = await options.layersAt(options.toScreen(pressed.start));
    if (isDisposed(owner) || pressed.ended === 'cancelled') {
      return;
    }

    if (found.isErr()) {
      options.onError(found.error);
      return;
    }

    const nodes = new Map(options.nodes().map((node) => [node.id, node]));
    const top = found.value.map((id) => nodes.get(id)).find(Boolean);
    if (top && holdsPixels(top)) {
      await takeLayer(pressed, top.id);
    } else {
      takeShapes(pressed);
    }
  }

  /** Leaves a press to the shapes. */
  function takeShapes(pressed: Contact) {
    setPicked(undefined);
    const { canvasAction } = shapes;
    canvasAction.run(pressed.start, pressed.press);
    follow(pressed, ({ point, drag }) => canvasAction.move(point, drag), (ended) => canvasAction.end(ended === 'cancelled'));
  }

  /** Selects a layer of pixels, and moves it once the press becomes a drag. */
  async function takeLayer(pressed: Contact, id: string) {
    shapes.deselect();
    setPicked(id);
    if (id !== options.activeLayer()) {
      await options.selectLayer(id);
      if (isDisposed(owner) || pressed.ended === 'cancelled') {
        return;
      }
    }

    let carried: ReturnType<Transform['carry']> | undefined;
    follow(
      pressed,
      ({ point }) => {
        if (pressed.moved) {
          carried ??= transform.carry(options.selected() ? undefined : [id]);
          // Whole pixels: none is mixed with its neighbors.
          const by = { x: Math.round(point.x - pressed.start.x), y: Math.round(point.y - pressed.start.y) };
          if (carried) {
            setMoved(by);
            carried.move(by);
          }
        }
      },
      (ended) => void carried?.end(ended === 'cancelled').then((kept) => {
        // One that is kept stays there until the box is read anew.
        if (!kept && !isDisposed(owner)) {
          setMoved(undefined);
        }
      })
    );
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

type LayerNode = Pick<DocumentNode, 'id' | 'kind' | 'visible'> & { shapes?: unknown; tileCount?: number; isAdjustment?: boolean };

/** One press, with what the hand did until it is known what it holds. */
type Contact = {
  start: Point;
  press: CanvasContact;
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

function holdsPixels(node: LayerNode) {
  return node.kind === 'raster' && !node.shapes && !node.isAdjustment;
}

/** How far a contact moves before it is a drag, in CSS pixels. */
const tapSlop = 4;
