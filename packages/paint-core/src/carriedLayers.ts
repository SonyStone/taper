import { TILE_SIZE } from './brush';
import type { Camera, Point } from './camera';
import type { DocumentNode } from './document';
import type { DrawingArea } from './gpu/dirtyRegion';
import { shownMask, subtreeIds, type EffectCoverage } from './layerTree';
import { tileCoordinates } from './tilePixels';

/**
 * Whole layers in the hand: until the drawing has them where they go, views show them `by` whole pixels from where they
 * are, from the pixels they have. `planes` are the ids of what goes along, and `area` is where all of that shows in the
 * drawing.
 */
export type CarriedLayers = { planes: ReadonlySet<string>; area: DrawingArea | undefined; by: Point };

/**
 * The nodes that go along when `ids` are moved: these and, of folders, all that is in them. The layers clipped to one
 * stay. Throws for a node that is gone, and for a frame, whose rectangle would have to go too.
 */
export function carriedNodes(nodes: readonly DocumentNode[], ids: readonly string[]): DocumentNode[] {
  const inside = new Set(ids.flatMap((id) => {
    const own = subtreeIds(nodes, id);
    if (!own.length) {
      throw new Error('The moved layer was deleted.');
    }

    return own;
  }));
  const carried = nodes.filter(({ id }) => inside.has(id));
  if (carried.some((node) => node.kind === 'group' && node.frame)) {
    throw new Error('A frame moves by itself, with all that is in it.');
  }

  return carried;
}

/**
 * What shows elsewhere while `carried` of the `nodes` are in the hand: their pixels, the masks linked to them, and where
 * their effects paint. The effects of a folder go along where all that gives it its shape does; otherwise they stay as
 * they are until the drawing has the layers in their new place.
 */
export function carriedPlanes(
  nodes: readonly DocumentNode[], coverage: EffectCoverage, carried: readonly DocumentNode[]
): Pick<CarriedLayers, 'planes' | 'area'> {
  const ids = new Set(carried.map(({ id }) => id));
  const planes = new Set<string>();
  const shown: ReadonlyMap<string, unknown>[] = [];
  /** Whether the shape of a node goes along as a whole: one without pixels and without a mask gives none. */
  const goes = (node: DocumentNode) => {
    const paints = node.kind === 'group' ? !!node.frame : node.tiles.size > 0;
    return ids.has(node.id) ? !shownMask(node) || node.mask!.linked : !paints && !shownMask(node);
  };
  for (const node of carried) {
    if (node.kind !== 'group') {
      planes.add(node.id);
      shown.push(node.tiles);
    }

    if (node.mask?.linked) {
      planes.add(node.mask.id);
      if (node.kind === 'group' || node.adjustment) {
        // Such a mask shows in what lies under it as well.
        shown.push(node.mask.tiles);
      }
    }
  }

  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const [id, masks] of coverage) {
    const shape = subtreeIds(nodes, id);
    if (shape.some((part) => ids.has(part)) && shape.every((part) => goes(byId.get(part)!))) {
      for (const mask of masks) {
        planes.add(mask.id);
        shown.push(mask.tiles);
      }
    }
  }

  return { planes, area: tilesArea(shown) };
}

/** `camera` as what is shown `by` that many pixels from its place in the drawing is seen by it. */
export function carriedCamera(camera: Camera, by: Point | undefined): Camera {
  return by ? { ...camera, x: camera.x - by.x, y: camera.y - by.y } : camera;
}

/** `area` moved by `by`. */
export function carriedArea({ minX, minY, maxX, maxY }: DrawingArea, by: Point | undefined): DrawingArea {
  const { x, y } = by ?? { x: 0, y: 0 };
  return { minX: minX + x, minY: minY + y, maxX: maxX + x, maxY: maxY + y };
}

/** The box around tiles of several planes; undefined without any. */
export function tilesArea(planes: readonly ReadonlyMap<string, unknown>[]): DrawingArea | undefined {
  const area = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const tiles of planes) {
    for (const key of tiles.keys()) {
      const [x, y] = tileCoordinates(key);
      area.minX = Math.min(area.minX, x * TILE_SIZE);
      area.minY = Math.min(area.minY, y * TILE_SIZE);
      area.maxX = Math.max(area.maxX, (x + 1) * TILE_SIZE);
      area.maxY = Math.max(area.maxY, (y + 1) * TILE_SIZE);
    }
  }

  return area.minX < area.maxX ? area : undefined;
}
