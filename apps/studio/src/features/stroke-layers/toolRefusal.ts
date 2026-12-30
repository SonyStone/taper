import type { PaintTool } from '../../shared/paintTools';

/** The active layer of an engine state, as far as it says which tools work on it. */
type ActiveLayer = {
  nodes: readonly { id: string; shapes?: readonly unknown[]; strokes?: true; smartObject?: unknown }[];
  activeId: string;
  activeTarget?: { type: string };
};

/**
 * Why `tool` does nothing on the active layer, or undefined where it does something: nothing is painted on shapes or a
 * smart object, and
 * on a layer of strokes only what is a stroke. Everything that paints works on a mask.
 */
export function toolRefusal(tool: PaintTool, { nodes, activeId, activeTarget }: ActiveLayer): string | undefined {
  const node = nodes.find(({ id }) => id === activeId);
  if (node?.smartObject && activeTarget?.type !== 'mask') {
    return needsPixels.has(tool) || paintsPixels(tool) ? 'does not work on a smart object' : undefined;
  }

  if (!node?.shapes || activeTarget?.type === 'mask') {
    return undefined;
  }

  if (node.strokes) {
    return needsPixels.has(tool) ? 'does not work on a layer of strokes' : undefined;
  }

  return needsPixels.has(tool) || paintsPixels(tool) ? 'does not work on a layer of shapes' : undefined;
}

function paintsPixels(tool: PaintTool) {
  return tool === 'brush' || tool === 'eraser';
}

const needsPixels: ReadonlySet<PaintTool> = new Set(['fill', 'gradient', 'local-undo']);
