import type { PaintTool } from '../../shared/paintTools';

/** The active layer of an engine state, as far as it says which tools work on it. */
type ActiveLayer = {
  nodes: readonly { id: string; shapes?: readonly unknown[]; strokes?: true }[];
  activeId: string;
  activeTarget?: { type: string };
};

/**
 * Why `tool` does nothing on the active layer, or undefined where it does something: nothing is painted on shapes, and
 * on a layer of strokes only what is a stroke. Everything that paints works on a mask.
 */
export function toolRefusal(tool: PaintTool, { nodes, activeId, activeTarget }: ActiveLayer): string | undefined {
  const node = nodes.find(({ id }) => id === activeId);
  if (!node?.shapes || activeTarget?.type === 'mask') {
    return undefined;
  }

  if (node.strokes) {
    return needsPixels.has(tool) ? 'does not work on a layer of strokes' : undefined;
  }

  return needsPixels.has(tool) || tool === 'brush' || tool === 'eraser' ? 'does not work on a layer of shapes' : undefined;
}

const needsPixels: ReadonlySet<PaintTool> = new Set(['fill', 'gradient', 'local-undo']);
