import type { Brush } from '@taperpaint/core/brush';
import type { Camera, ViewSize } from '@taperpaint/core/camera';
import { brushKind } from '../brush-library';
import type { PaintEngine } from '../engine';

/** What a drawing weighs and what is in use, in numbers and names of tools: enough to make one like it, and nothing of what is on it. */
export function weighDrawing({ state: { nodes, linearBlending }, camera, size, tool, shapes, brush, mode }: {
  state: ReturnType<PaintEngine['state']>; camera: Camera; size: ViewSize; tool: string; /** What the shape tool does. */ shapes: string; brush: Brush; mode: string;
}) {
  const layers = nodes.filter((node) => node.kind !== 'group');
  const shown = layers.filter(({ visible }) => visible);
  const count = (of: (node: (typeof layers)[number]) => number) => layers.reduce((sum, node) => sum + of(node), 0);
  const heap = (performance as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
  return {
    layers: layers.length, shown: shown.length, folders: nodes.length - layers.length,
    masks: nodes.filter(({ mask }) => mask).length, effects: nodes.filter(({ effects }) => effects?.length).length,
    blending: nodes.filter(({ blend }) => blend !== 'normal' && blend !== 'pass-through').length, linear: linearBlending,
    tiles: count(({ tileCount }) => tileCount), shapes: count(({ shapes }) => shapes?.length ?? 0),
    strokes: count(({ shapes, strokes }) => (strokes ? (shapes?.length ?? 0) : 0)), smartObjects: count(({ smartObject }) => (smartObject ? 1 : 0)),
    zoom: Math.round(camera.zoom * 1000) / 1000, angle: Math.round(camera.angle * 100) / 100, view: [Math.round(size.width), Math.round(size.height)],
    tool: tool === 'shape' ? `${tool} ${shapes}` : tool, brush: { kind: brushKind(brush), engine: brush.engine?.id ?? 'round', size: Math.round(brush.size * 10) / 10 }, mode,
    ...(heap !== undefined && { heapMb: Math.round(heap / 2 ** 20) })
  };
}
