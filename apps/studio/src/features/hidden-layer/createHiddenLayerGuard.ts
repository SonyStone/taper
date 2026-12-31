import { createEffect, createMemo, createSignal } from 'solid-js';

/**
 * Refuses contacts of the tools that put down color while the active layer cannot take paint, which the drawing engine would ignore
 * without a word, and says why instead: the layer is hidden, a folder it is in is hidden, the layer holds shapes, or the
 * active node is a folder or an adjustment, which have no pixels of their own. `notice` names the layer, and the hidden folder, until that changes or the
 * notice is dismissed. Pen and mouse contacts only; touch keeps navigating and Alt/Option
 * is left to color picking. Must be created within a Solid owner.
 */
export function createHiddenLayerGuard(options: {
  /** Whether the active tool puts down color: the brush, the eraser, the fill or the gradient. */
  paints: () => boolean;
  /** The active node, if any, as {@link paintTarget} reads it from the engine state. */
  layer: () => PaintTarget | undefined;
}) {
  const [refused, setRefused] = createSignal<{ id: string; contact: number }>();
  const refusing = createMemo(() => refuses(options.layer()));
  // A layer that could be painted on in between is not still refused once it is hidden again.
  createEffect(refusing, (on) => {
    if (!on) {
      setRefused(undefined);
    }
  });
  /** The layer or folder a contact was refused on, while it is still active and still cannot take paint. */
  const notice = createMemo(() => {
    const layer = options.layer();
    const at = refused();
    if (!layer || !refuses(layer) || !at || layer.id !== at.id) {
      return undefined;
    }

    return {
      /** Another number for each refused contact. */
      contact: at.contact,
      id: layer.id,
      name: layer.name,
      ...(layer.folder ? { folder: true } : {}),
      ...(layer.adjustment ? { adjustment: true } : {}),
      ...(layer.shapes ? { shapes: true } : {}),
      ...(layer.smartObject ? { smartObject: true } : {}),
      ...(layer.strokes ? { strokes: true } : {}),
      ...(layer.hiddenFolder ? { hiddenFolder: layer.hiddenFolder } : {})
    };
  });

  return {
    notice,
    /** Hides the notice. */
    dismiss() {
      setRefused(undefined);
    },
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'altKey' | 'pointerType'>) =>
        options.paints() && !event.altKey && event.pointerType !== 'touch' && refuses(options.layer()),
      run() {
        const id = options.layer()?.id;
        setRefused((before) => id === undefined ? undefined : { id, contact: (before?.contact ?? 0) + 1 });
      }
    }
  };
}

/** What a stroke would paint on, and what stops it; see {@link paintTarget}. */
export type PaintTarget = {
  id: string;
  name: string;
  visible: boolean;
  /** The active node is a folder, which has no pixels of its own. */
  folder?: boolean;
  /** The active node is an adjustment and its mask, if any, is not the paint target. */
  adjustment?: boolean;
  /** The active node shows and is a vector layer, whose pixels only its shapes change, and its mask, if any, is not the paint target. */
  shapes?: boolean;
  /** The same for a smart object. */
  smartObject?: boolean;
  /** The same for a layer of strokes, and a tool that paints no strokes. */
  strokes?: boolean;
  /** The nearest hidden folder the layer is in, which hides it whatever its own visibility. */
  hiddenFolder?: { id: string; name: string };
};

/**
 * The active node of an engine state as the guard reads it; undefined when the state names none. `tool.shapes` says that
 * the tool puts down shapes: a vector layer takes those, and for any other node they get a layer of their own.
 * `tool.strokes` says that it paints strokes, which a layer of them takes too.
 */
export function paintTarget(state: {
  nodes: readonly {
    id: string; name: string; visible: boolean; kind: 'raster' | 'group'; parentId?: string; isAdjustment?: true;
    shapes?: readonly unknown[]; strokes?: true; smartObject?: unknown;
  }[];
  activeId: string;
  activeTarget?: { type: string };
}, tool: { shapes: boolean; strokes?: boolean } = { shapes: false }): PaintTarget | undefined {
  const byId = new Map(state.nodes.map((node) => [node.id, node]));
  const node = byId.get(state.activeId);
  if (!node) {
    return undefined;
  }

  const target = { id: node.id, name: node.name, visible: node.visible || (tool.shapes && !node.shapes) };
  if (node.kind === 'group' && !tool.shapes) {
    return { ...target, folder: true };
  }

  for (let folder = byId.get(node.parentId ?? ''); folder; folder = byId.get(folder.parentId ?? '')) {
    if (!folder.visible) {
      return { ...target, hiddenFolder: { id: folder.id, name: folder.name } };
    }
  }

  if (!tool.shapes && state.activeTarget?.type !== 'mask') {
    const refused = node.shapes && node.visible && !(node.strokes && tool.strokes);
    return { ...target, ...(node.isAdjustment && { adjustment: true }), ...(refused && (node.strokes ? { strokes: true } : { shapes: true })),
      ...(node.smartObject && node.visible ? { smartObject: true } : {}) };
  }

  return target;
}

/** Whether a stroke cannot paint `target`. */
function refuses(target: PaintTarget | undefined) {
  return !!target && (!target.visible || !!target.folder || !!target.adjustment || !!target.shapes || !!target.smartObject || !!target.strokes || !!target.hiddenFolder);
}
