import type { Camera, Point, ViewSize } from '@taperpaint/core/camera';
import { nodeShows, type LayerFrame } from '@taperpaint/core/document';
import { enclosingFrame, frameContents } from '@taperpaint/core/frame';
import type { DocumentRect } from '@taperpaint/core/layersInView';
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import type { LayerAction } from '@taperpaint/core/operations/layers';
import { createEffect, createMemo, createSignal, latest, untrack, type Accessor } from 'solid-js';
import type { PaintEngine } from '../engine';

/**
 * Frames, the folders of the layer tree with a rectangle (`LayerFrame`), like artboards. The frame worked in is the one
 * the active layer is in, so choosing a frame chooses a layer of it. Several can be chosen beside that, to be moved, set,
 * exported or taken apart together. Every change is a layer action and an undo step. A page opened with `#frame=<id>` works in that frame and shows it once the document has it. Must be created within a
 * Solid owner.
 */
export function createFrames(options: {
  state: Accessor<FrameState>;
  /** Whether document commands are accepted. */
  canUpdate: Accessor<boolean>;
  change: (action: LayerAction, requestId: string) => Promise<OperationSettlement>;
  /** Moves the view, for `goTo`. */
  navigate: (camera: Camera) => void;
  camera: Accessor<Camera>;
  size: Accessor<ViewSize>;
  /** The lasso outline, whose bounds a new frame takes; fewer than three points leave it the view. */
  selection?: Accessor<readonly Point[]>;
}) {
  const frames = createMemo(() => options.state().nodes.flatMap(toFrame), { equals: sameFrames });
  const activeFrame = createMemo(() => activeFrameOf(options.state()), { equals: (a, b) => sameFrames([a], [b]) });
  const [picked, setPicked] = createSignal<readonly string[]>([]);
  /** The frame a link named, until it is shown. */
  let linked = linkedFrame();
  createEffect(
    () => (linked !== undefined && options.canUpdate() ? frames().find(({ id }) => id === linked) : undefined),
    (frame) => {
      if (frame && linked !== undefined) {
        linked = undefined;
        untrack(() => {
          void activate(frame.id);
          show(frame);
        });
      }
    }
  );

  return {
    /** Whether the engine can accept frame edits now. */
    canUpdate: options.canUpdate,
    /** The drawing's frames, bottom first. */
    frames,
    activeFrame,
    /** The frames chosen to be changed together, bottom first. */
    chosen: createMemo(() => {
      const ids = new Set(picked());
      return frames().filter(({ id }) => ids.has(id));
    }, { equals: sameFrames }),
    /** Chooses frames `ids` in place of those that were. */
    choose(ids: readonly string[]) {
      setPicked([...ids]);
    },
    /** Ids of the layers in the active frame; none outside of frames. */
    activeLayers: createMemo(() => {
      const frame = activeFrame();
      return frame && frameContents<FrameState['nodes'][number]>(options.state().nodes, frame.id).map(({ id }) => id);
    }),
    /**
     * Adds a frame around the lasso selection, or else covering the view, upright, that hides what is outside of it,
     * and works in it. `given` names the frame, says where it lies, and which nodes to put into it instead of an empty
     * layer.
     */
    add(given?: { name: string; ids?: readonly string[] } & LayerFrame, requestId: string = crypto.randomUUID()) {
      const { name, ids, ...frame }: { name?: string; ids?: readonly string[] } & LayerFrame = given ?? {
        ...newRect(),
        clips: true
      };
      return options.change({ type: 'add-frame', frame, ...(name ? { name } : {}), ...(ids ? { ids } : {}) }, requestId);
    },
    activate,
    /** Names frame `id`; a blank name changes nothing. */
    async rename(id: string, name: string, requestId: string = crypto.randomUUID()): Promise<OperationSettlement> {
      const trimmed = name.trim().slice(0, maxNameLength);
      return trimmed
        ? options.change({ type: 'update', id, patch: { name: trimmed } }, requestId)
        : { status: 'noop', reason: 'A frame needs a name.' };
    },
    /** Gives frame `id` a new rectangle, in whole document pixels of at least one per side. Its layers stay. */
    resize(id: string, rect: DocumentRect, requestId?: string) {
      const left = Math.round(rect.left),
        top = Math.round(rect.top);
      const width = Math.max(1, Math.round(rect.left + rect.width) - left),
        height = Math.max(1, Math.round(rect.top + rect.height) - top);
      return patch(id, { left, top, width, height }, requestId);
    },
    /** Moves frame `id` with its layers so that its corner is at `left` and `top`. */
    async move(
      id: string,
      { left, top }: Pick<DocumentRect, 'left' | 'top'>,
      requestId: string = crypto.randomUUID()
    ): Promise<OperationSettlement> {
      const frame = find(id);
      return frame
        ? options.change({ type: 'move-frame', id, dx: Math.round(left) - frame.left, dy: Math.round(top) - frame.top }, requestId)
        : missing;
    },
    /** Moves frames `ids` with their layers, as one step. */
    moveAll: (ids: readonly string[], by: Point, requestId: string = crypto.randomUUID()) =>
      options.change({ type: 'move-frame', ids, dx: Math.round(by.x), dy: Math.round(by.y) }, requestId),
    /** Puts frames `ids` in rows with `gap` pixels between them, as one step, and shows them; see {@link inRows}. */
    async arrange(ids: readonly string[], gap: number, requestId: string = crypto.randomUUID()): Promise<OperationSettlement> {
      const found = latest(options.state).nodes.flatMap(toFrame).filter(({ id }) => ids.includes(id));
      const places = inRows(found, gap);
      const moves = found.map(({ id, left, top }, index) => ({ id, dx: places[index]!.left - left, dy: places[index]!.top - top }));
      const settled = moves.length ? await options.change({ type: 'move-frame', moves }, requestId) : missing;
      if (settled.status === 'committed') {
        show(around(found.map((frame, index) => ({ ...frame, ...places[index]! }))));
      }

      return settled;
    },
    /** Sets whether frames `ids` hide what their layers have outside of them, as one step. */
    clipAll: (ids: readonly string[], clips: boolean, requestId: string = crypto.randomUUID()) =>
      options.change({ type: 'clip-frames', ids, clips }, requestId),
    /** Takes frames `ids` apart, as one step; their layers stay in their place. */
    removeAll: (ids: readonly string[], requestId: string = crypto.randomUUID()) => options.change({ type: 'ungroup', ids }, requestId),
    /** Sets whether frame `id` hides what its layers have outside of it. */
    clip: (id: string, clips: boolean, requestId?: string) => patch(id, { clips }, requestId),
    /** Takes frame `id` apart; its layers stay in its place. */
    remove: (id: string, requestId: string = crypto.randomUUID()) => options.change({ type: 'ungroup', id }, requestId),
    /** Shows the whole of frame `id`, or of all of several. */
    goTo(...ids: string[]) {
      const found = latest(options.state).nodes.flatMap(toFrame).filter(({ id }) => ids.includes(id));
      if (found.length) {
        show(around(found));
      }
    },
    show,
    /** A link to this page that opens frame `id`; frames live in this device's document, so only here. */
    linkTo: (id: string) => `${location.origin}${location.pathname}${location.search}#frame=${encodeURIComponent(id)}`
  };

  /**
   * Works in frame `id`, on its topmost layer or on the frame itself while it has none, or without `id` on the topmost
   * layer outside of frames, which is added when there is none.
   */
  function activate(id: string | undefined, requestId: string = crypto.randomUUID()): Promise<OperationSettlement> {
    const { nodes } = latest(options.state);
    const layer = nodes.findLast((node) => node.kind === 'raster' && enclosingFrame(nodes, node.id)?.id === id);
    const target = layer?.id ?? id;
    return options.change(
      target === undefined ? { type: 'add', place: { parentId: null, side: 'above' } } : { type: 'select', id: target },
      requestId
    );
  }

  function find(id: string) {
    return latest(options.state).nodes.flatMap(toFrame).find((frame) => frame.id === id);
  }

  async function patch(
    id: string,
    change: Partial<LayerFrame>,
    requestId: string = crypto.randomUUID()
  ): Promise<OperationSettlement> {
    const node = latest(options.state).nodes.find((candidate) => candidate.id === id);
    return node?.kind === 'group' && node.frame
      ? options.change({ type: 'update', id, patch: { frame: { ...node.frame, ...change } } }, requestId)
      : missing;
  }

  /** Whole document pixels around the selection, or covering the view. */
  function newRect(): DocumentRect {
    const points = options.selection?.() ?? [];
    if (points.length >= 3) {
      const left = Math.floor(Math.min(...points.map(({ x }) => x))),
        top = Math.floor(Math.min(...points.map(({ y }) => y)));
      return {
        left,
        top,
        width: Math.max(1, Math.ceil(Math.max(...points.map(({ x }) => x))) - left),
        height: Math.max(1, Math.ceil(Math.max(...points.map(({ y }) => y))) - top)
      };
    }

    const camera = options.camera(),
      size = options.size();
    const width = Math.round(size.width / camera.zoom),
      height = Math.round(size.height / camera.zoom);
    return { left: Math.round(camera.x - width / 2), top: Math.round(camera.y - height / 2), width, height };
  }

  /** Fits `frame` in the view, upright, with a margin. */
  function show(frame: DocumentRect) {
    const size = options.size();
    options.navigate({
      ...options.camera(),
      x: frame.left + frame.width / 2,
      y: frame.top + frame.height / 2,
      zoom: Math.min(size.width / frame.width, size.height / frame.height) * 0.9,
      angle: 0
    });
  }
}

/**
 * Where to put `rects`, in their order, for them to lie in rows from the upper left corner of all of them, `gap` pixels
 * apart. The rows are as long as makes the whole a little wider than high, and each is as high as its highest one.
 */
export function inRows(rects: readonly DocumentRect[], gap: number): { left: number; top: number }[] {
  if (!rects.length) {
    return [];
  }

  const { left, top } = around(rects);
  const area = rects.reduce((sum, { width, height }) => sum + (width + gap) * (height + gap), 0);
  const most = Math.max(...rects.map(({ width }) => width), Math.sqrt(area * widerThanHigh));
  let [x, y, high] = [0, 0, 0];
  return rects.map(({ width, height }) => {
    if (x && x + width > most) {
      [x, y, high] = [0, y + high + gap, 0];
    }

    const place = { left: left + x, top: top + y };
    x += width + gap;
    high = Math.max(high, height);
    return place;
  });
}

const widerThanHigh = 1.6;

/** The rectangle around some frames. */
export function around(rects: readonly DocumentRect[]): DocumentRect {
  const [left, top] = [Math.min(...rects.map(({ left }) => left)), Math.min(...rects.map(({ top }) => top))];
  return {
    left, top, width: Math.max(...rects.map(({ left, width }) => left + width)) - left, height: Math.max(...rects.map(({ top, height }) => top + height)) - top
  };
}

/** The frames module's state and commands. */
export type Frames = ReturnType<typeof createFrames>;

/** A frame of the drawing: its folder's id and name, and its rectangle in document pixels. */
export type Frame = { id: string; name: string } & Omit<LayerFrame, 'psdCorner'>;

/** What frames read of the engine's state. */
export type FrameState = Pick<ReturnType<PaintEngine['state']>, 'nodes' | 'activeId'>;

/** The frames of `state` that show. */
export function framesOf({ nodes }: FrameState): Frame[] {
  return nodes.filter(({ id }) => nodeShows(nodes, id)).flatMap(toFrame);
}

/** The frame the active node of `state` is in, if any. */
export function activeFrameOf(state: FrameState): Frame | undefined {
  const node = enclosingFrame<FrameState['nodes'][number]>(state.nodes, state.activeId);
  return node && toFrame(node)[0];
}

/**
 * Where a tool that finds its own area may work, around `point` when it starts at one: the active frame, or `view`
 * outside of frames and at a point outside of a frame that shows what lies there.
 */
export function workArea(frame: Frame | undefined, view: DocumentRect, point?: Point): DocumentRect {
  if (!frame) {
    return view;
  }

  const { left, top, width, height, clips } = frame;
  const inside =
    !point || (point.x >= left && point.x < left + width && point.y >= top && point.y < top + height);
  return inside || clips ? { left, top, width, height } : view;
}

const maxNameLength = 64;
const missing = { status: 'refused', code: 'missing-target', reason: 'There is no such frame.' } as const;

/** `node` as a frame; empty for any other node. */
function toFrame(node: FrameState['nodes'][number]): Frame[] {
  if (node.kind !== 'group' || !node.frame) {
    return [];
  }

  const { psdCorner: _psdCorner, ...frame } = node.frame;
  return [{ id: node.id, name: node.name, ...frame }];
}

function sameFrames(a: readonly (Frame | undefined)[], b: readonly (Frame | undefined)[]) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The frame id in the page's `#frame=<id>` link, if any. */
function linkedFrame() {
  const encoded = typeof location === 'undefined' ? undefined : /^#frame=(.+)$/.exec(location.hash)?.[1];
  try {
    return encoded === undefined ? undefined : decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
}
