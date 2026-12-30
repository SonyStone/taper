import { shapeBounds, type ShapeBounds, type ShapeMatrix, type VectorShape } from '@taperpaint/core/vectorShapes';

/** A layer or folder that a part of an SVG file becomes. Lists of them are bottom to top. */
export type SvgNode = (
  | { kind: 'shapes'; shapes: VectorShape[] }
  /** Pixels: a picture in the file, or a part of it that shapes cannot show. (x, y) of it lies where `matrix` has it. */
  | { kind: 'picture'; file: Blob; width: number; height: number; matrix: ShapeMatrix }
  /** With `through` its layers blend with what is below as if they were not in it. */
  | { kind: 'folder'; nodes: SvgNode[]; through?: true }
  /** Elements that the browser is to paint, `behind` as the painter of parts has it. Read files have none left. */
  | { kind: 'part'; parts: Element[]; behind: boolean; what: readonly string[] }
) & NodeLook;

export type NodeLook = {
  name?: string | undefined;
  opacity?: number | undefined;
  /** One of the drawing's blend modes. */
  blend?: string | undefined;
  mask?: SvgCoverage | undefined;
};

/** How much of each pixel shows, 0 to 255, row by row from (`left`, `top`) of the file on; nothing does elsewhere. */
export type SvgCoverage = { left: number; top: number; width: number; height: number; coverage: Uint8Array };

/** `nodes` as one that has `look`: a folder, unless there is one node, or shapes apart from each other, that can take it on. Without a look they stay as they are. */
export function withLook(nodes: SvgNode[], look: NodeLook): SvgNode[] {
  const { opacity = 1, blend, mask } = look;
  if (!nodes.length || (opacity >= 1 && !blend && !mask)) {
    return nodes;
  }

  const [first] = nodes;
  if (nodes.length === 1 && first!.kind === 'shapes' && isPlain(first!) && !blend && !mask && !mayOverlap(first!.shapes)) {
    // None shows through another, so each can let through by itself.
    return [{ ...first!, shapes: first!.shapes.map((shape) => ({ ...shape, opacity: (shape.opacity ?? 1) * opacity })) }];
  }

  const own = lookOf(look);
  if (nodes.length === 1 && isPlain(first!) && !(first!.kind === 'folder' && first!.through)) {
    return [{ ...first!, ...own }];
  }

  return [{ kind: 'folder', nodes, ...own }];
}

/** What of `look` is more than none. */
export function lookOf({ opacity = 1, blend, mask, name }: NodeLook): NodeLook {
  return { ...(opacity < 1 && { opacity }), ...(blend && { blend }), ...(mask && { mask }), ...(name && { name }) };
}

/** `nodes` with neighbours that are only shapes, or only parts to be painted, in one layer. */
export function joined(nodes: readonly SvgNode[]): SvgNode[] {
  const all: SvgNode[] = [];
  for (const node of nodes) {
    const last = all.at(-1);
    if (node.kind === 'shapes' && last?.kind === 'shapes' && isPlain(node) && isPlain(last)) {
      all[all.length - 1] = { ...last, shapes: [...last.shapes, ...node.shapes] };
    } else if (node.kind === 'part' && last?.kind === 'part' && !node.behind && !last.behind && isPlain(node) && isPlain(last)) {
      all[all.length - 1] = { ...last, parts: [...last.parts, ...node.parts], what: [...last.what, ...node.what] };
    } else {
      all.push(node);
    }
  }

  return all;
}

/** Whether some of `shapes` may lie on each other. */
export function mayOverlap(shapes: readonly VectorShape[]): boolean {
  // Files hold many shapes far apart, and sorted by their left sides only near ones have to be compared.
  const boxes = shapes.map(shapeBounds).sort((a, b) => a.left - b.left);
  return boxes.some((box, index) => {
    for (let next = index + 1; next < boxes.length && boxes[next]!.left < box.right; next++) {
      if (boxes[next]!.top < box.bottom && boxes[next]!.bottom > box.top) {
        return true;
      }
    }

    return false;
  });
}

/** Whether any node, however deep, blends other than normally. */
export function blends(nodes: readonly SvgNode[]): boolean {
  return nodes.some((node) => node.blend !== undefined || (node.kind === 'folder' && !!node.through && blends(node.nodes)));
}

/** All shapes of `nodes`, bottom to top. */
export function shapesIn(nodes: readonly SvgNode[]): VectorShape[] {
  return nodes.flatMap((node) => (node.kind === 'shapes' ? node.shapes : node.kind === 'folder' ? shapesIn(node.nodes) : []));
}

export function contains(outer: ShapeBounds, inner: ShapeBounds, slack = 1e-3): boolean {
  return inner.left >= outer.left - slack && inner.top >= outer.top - slack && inner.right <= outer.right + slack && inner.bottom <= outer.bottom + slack;
}

function isPlain({ opacity, blend, mask }: SvgNode) {
  return opacity === undefined && !blend && !mask;
}
