import type { DocumentNode } from '@taperpaint/core/document';
import type { LayerFrame } from '@taperpaint/core/frame';
import type { SmartObject } from '@taperpaint/core/smartObject';
import type { ShapeMatrix, VectorShape } from '@taperpaint/core/vectorShapes';
import { canBlend, type SvgItem, type SvgPicture } from './writeSvg';

/** What of a node of the drawing's state is read here. */
export type LayerNode = Pick<DocumentNode, 'id' | 'name' | 'visible' | 'opacity' | 'blend' | 'parentId' | 'clipping' | 'fill' | 'effects'> & {
  kind?: 'raster' | 'group'; tileCount?: number; isAdjustment?: true;
  shapes?: readonly VectorShape[]; strokes?: true; smartObject?: SmartObject; frame?: LayerFrame;
  mask?: { id: string; enabled: boolean };
};

/** The picture of a smart object, and what the mask with an id leaves, as they are read from the engine. */
export type WrittenFiles = { pictures: ReadonlyMap<string, string>; masks: ReadonlyMap<string, SvgPicture & { outside: number }> };

/**
 * The layers of `nodes`, bottom to top, that an SVG file can have, those in the folder `inside` or all of them. `needs`
 * are the smart objects and the masks to read for that. `lacks` names what shows in the drawing and is not in the file.
 */
export function writtenLayers(nodes: readonly LayerNode[], inside?: string) {
  const children = new Map<string | undefined, LayerNode[]>();
  for (const node of nodes) {
    children.set(node.parentId, [...(children.get(node.parentId) ?? []), node]);
  }

  const needs = { pictures: [] as string[], masks: [] as string[] };
  const lacks = new Set<string>();
  let bases = 0;
  const frame = inside === undefined ? undefined : nodes.find(({ id }) => id === inside);
  const pending = frame ? [itemOf(frame)].filter((item) => item !== undefined) : level(undefined);
  return { needs, lacks, hasShapes: () => pending.some(hasShapes), items: (files: WrittenFiles): SvgItem[] => pending.flatMap((item) => filled(item, files)) };

  /** The layers and folders right in folder `parent`. */
  function level(parent: string | undefined): Pending[] {
    const written: Pending[] = [];
    /** The layer or folder that the next clipped one is clipped to, and what it became. */
    let base: { shows: boolean; item: Pending | undefined; run?: Pending } | undefined;
    for (const node of children.get(parent) ?? []) {
      const clipped = !!node.clipping && base !== undefined;
      const item = node.visible && (!clipped || base!.shows) ? itemOf(node) : undefined;
      if (!clipped) {
        base = { shows: node.visible, item };
        if (item) {
          written.push(item);
        }

        continue;
      }

      if (!item) {
        continue;
      }

      if (!base!.item) {
        lacks.add('clipping to painted layers');
        written.push(item);
        continue;
      }

      if (!base!.run) {
        // The two blend as one, as the layer below does by itself.
        const { item: below } = base!;
        const { name, opacity, blend } = below!;
        base!.run = { name, opacity, blend, layers: [{ ...below!, name: '', opacity: 1, blend: 'normal', base: ++bases }], isolated: true };
        written[written.indexOf(below!)] = base!.run;
      }

      base!.run.layers!.push({ ...item, within: base!.run.layers![0]!.base });
    }

    return written;
  }

  function itemOf(node: LayerNode): Pending | undefined {
    const own = contentOf(node);
    if (!own) {
      return undefined;
    }

    const { name, fill = 1, effects, mask } = node;
    const blend = node.blend === 'pass-through' ? 'normal' : node.blend;
    if (effects?.length) {
      lacks.add('layer effects');
    }

    if (!canBlend(blend)) {
      lacks.add(`the blend mode of “${name}”`);
    }

    if (mask?.enabled) {
      needs.masks.push(mask.id);
    }

    // In modes that take it inside the blend it does more than opacity, which SVG has nothing for.
    const item = { name, opacity: node.opacity * fill, blend, ...own, ...(mask?.enabled && { maskId: mask.id }) };
    const { frame } = node;
    return frame?.background ? onPaper(item, frame, frame.background) : item;
  }

  /** `item`, what a frame holds, on the background of the frame, which the look of the frame does not change. */
  function onPaper(item: Pending, { left, top, width, height }: LayerFrame, color: NonNullable<LayerFrame['background']>): Pending {
    const paper = {
      name: '', opacity: 1, blend: 'normal', paper: true as const,
      shapes: [{ id: `${item.name}:background`, geometry: { kind: 'rect' as const, width, height }, matrix: [1, 0, 0, 1, left, top] as ShapeMatrix, fill: hexColor(color) }]
    };
    const { name, opacity, blend, maskId, layers = [] } = item;
    return opacity === 1 && blend === 'normal' && !maskId && !item.isolated
      ? { ...item, layers: [paper, ...layers] }
      : { name, opacity: 1, blend: 'normal', isolated: false, layers: [paper, { ...item, name: '' }] };
  }

  function contentOf(node: LayerNode): Partial<Pending> | undefined {
    if (node.kind === 'group') {
      const layers = level(node.id);
      const { frame } = node;
      return layers.length || frame?.background ? { layers, isolated: node.blend !== 'pass-through', ...(frame?.clips && { clip: frame }) } : undefined;
    }

    if (node.shapes?.length && !node.strokes) {
      return { shapes: node.shapes };
    }

    if (node.smartObject) {
      const place = placeOf(node.smartObject);
      if (place) {
        needs.pictures.push(node.id);
        return { shapes: [], place: { id: node.id, ...place } };
      }

      lacks.add('pictures seen in perspective');
    } else if (node.isAdjustment) {
      lacks.add('adjustments');
    } else if (node.tileCount) {
      lacks.add('painted layers');
    }

    return undefined;
  }

  /** `item` with the pictures it needs; nothing for a picture that could not be read. */
  function filled({ place, maskId, layers, paper: _paper, ...item }: Pending, files: WrittenFiles): SvgItem[] {
    const mask = maskId === undefined ? undefined : files.masks.get(maskId);
    if (maskId !== undefined && !mask) {
      lacks.add('masks');
    }

    if (layers) {
      return [{ ...item, layers: layers.flatMap((layer) => filled(layer, files)), ...(mask && { mask }) }];
    }

    const href = place && files.pictures.get(place.id);
    if (place && !href) {
      lacks.add('pictures that are missing');
      return [];
    }

    return [{ ...item, shapes: item.shapes ?? [], ...(place && { picture: { ...place, href: href! } }), ...(mask && { mask }) }];
  }
}

type Pending = {
  name: string; opacity: number; blend: string; shapes?: readonly VectorShape[]; layers?: Pending[]; isolated?: boolean; clip?: LayerFrame;
  /** It is the background of a frame. */
  paper?: true;
  base?: number | undefined; within?: number | undefined; maskId?: string; place?: { id: string; width: number; height: number; matrix: ShapeMatrix };
};

/** Whether there are shapes in it that are worth a file; the background of a frame is not. */
function hasShapes({ shapes, layers, paper }: Pending): boolean {
  return (!paper && !!shapes?.length) || !!layers?.some(hasShapes);
}

function hexColor(channels: readonly number[]) {
  return `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}

/** Where a smart object lies, undefined for one seen in perspective, which SVG files do not have. */
function placeOf({ width, height, matrix: [a, b, c, d, e, f, g, h, i] }: SmartObject): { width: number; height: number; matrix: ShapeMatrix } | undefined {
  return g || h || !i ? undefined : { width, height, matrix: [a / i, d / i, b / i, e / i, c / i, f / i] };
}
