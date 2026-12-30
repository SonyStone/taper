import type { Point } from '@taperpaint/core/camera';
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import { maxShapes, moveShapeBy, multiplyMatrix, shapeBounds, strokeBand, type ShapeMatrix, type VectorGeometry, type VectorShape } from '@taperpaint/core/vectorShapes';
import { bandArea } from '../shapes';
import type { ForeignText } from '../text';
import type { PlacedLayer } from './placeLayersEdit';
import { readSvg } from './readSvg';
import { blends, contains, shapesIn, withLook, type SvgNode } from './svgLayers';
import type { ReadPictures } from './readPicturesEdit';
import { writeSvg, type SvgItem } from './writeSvg';
import { writtenLayers, type LayerNode } from './writtenLayers';

/** SVG files as shapes: one brought in becomes a layer of shapes, and the layers of shapes are written as one. */
export function createSvgFiles(options: {
  /** The layer tree, bottom to top. */
  nodes: () => readonly LayerNode[];
  /** The frame worked in, which then is what is written. */
  frame: () => { id: string; name: string; left: number; top: number; width: number; height: number } | undefined;
  /** The smart object whose contents are the drawing now, as a value that others do not have. */
  inside: () => unknown;
  /** The middle of the view, in the drawing. */
  center: () => Point;
  /** The pictures of smart objects by the ids of their layers, and those of masks by their own; see `readPicturesEdit`. */
  readPictures: (ids: { pictures: string[]; masks: string[] }) => Promise<ReadPictures>;
  /** Sets the text of files. */
  text: ForeignText;
  runLayers: (layer: PlacedLayer, requestId: string) => Promise<OperationSettlement>;
  save: (file: Blob, name: string) => unknown;
  /** Receives what of a file shapes could not show. */
  onIncomplete: (message: string) => void;
}) {
  return {
    /**
     * Puts `file` in the middle of the view, at the size it has: its shapes on a layer of their own, or where that is not
     * all there is to it, as layers in a folder. That is a frame where some of them reach over the edges of the file.
     */
    async place(file: File, requestId: string): Promise<OperationSettlement> {
      const drawing = options.inside();
      const { nodes, width, height, missing, pictured, cutLines } = await readSvg(await file.text(), options.text);
      if (drawing !== options.inside()) {
        // It was brought to another drawing than the one that is open now.
        throw new Error('The contents of a smart object were opened or closed while the file was read. Bring it again.');
      }

      if (!nodes.length) {
        throw new Error(missing.length ? `Taper cannot show anything of this SVG. It has ${listed(missing, 'or')}.` : 'This SVG has nothing to show.');
      }

      const { x, y } = options.center();
      const [left, top] = [Math.round(x - width / 2), Math.round(y - height / 2)];
      const name = file.name.replace(/\.[^.]+$/, '').slice(0, 200) || 'Shapes';
      const page = { left, top, width: Math.max(1, Math.ceil(width - 1e-3)), height: Math.max(1, Math.ceil(height - 1e-3)) };
      const [first] = nodes;
      const inside = shapesIn(nodes).every((shape) => contains({ left: 0, top: 0, right: width, bottom: height }, shapeBounds(shape), edge));
      const layers = nodes.flatMap(roomy).map((node) => placed(node, left, top, name));
      const settled = await options.runLayers(
        layers.length === 1 && inside && !(first!.kind === 'folder' && first!.through) ? { ...layers[0]!, name } : {
          kind: 'folder', name, layers, through: !blends(nodes) && inside,
          // A frame holds no others.
          ...(!inside && (options.frame() ? { mask: { ...page, coverage: new Uint8Array(page.width * page.height).fill(255) } } : { frame: page }))
        }, requestId
      );
      if (settled.status === 'committed' && (missing.length || pictured.length || cutLines)) {
        options.onIncomplete([
          ...(missing.length ? [`Some of this SVG looks different, since Taper has no ${listed(missing, 'or')}.`] : []),
          ...(pictured.length ? [`Pixels show what shapes cannot: ${listed(pictured, 'and')}.`] : []),
          ...(cutLines ? ['Lines that were cut are filled shapes now.'] : [])
        ].join(' '));
      }

      return settled;
    },
    /** Whether there are shapes to write. */
    canExport: () => written().hasShapes(),
    /**
     * Saves the shapes and the smart objects that show, those of the frame worked in or of the whole drawing, as an SVG
     * file, with their folders, masks and frames. Tells what else shows and is not in it.
     */
    async export(name?: string) {
      const frame = options.frame();
      const { needs, lacks, items: itemsWith } = written();
      const files = needs.pictures.length || needs.masks.length ? await options.readPictures(needs) : { pictures: new Map(), masks: new Map() };
      const items = itemsWith({
        pictures: new Map(await Promise.all([...files.pictures].map(async ([id, file]) => [id, await dataUrl(file)] as const))),
        masks: new Map(await Promise.all([...files.masks].map(async ([id, { file, left, top, ...mask }]) => (
          [id, { ...mask, href: await dataUrl(file), matrix: [1, 0, 0, 1, left, top] as ShapeMatrix }] as const
        ))))
      });
      const bands = new Map<VectorShape, VectorGeometry>();
      for (const shape of items.flatMap(shapesOf)) {
        const line = shape.stroke?.art ? undefined : strokeBand(shape);
        const area = line && (await bandArea(line.band));
        if (area) {
          bands.set(shape, area);
        }
      }

      const text = writeSvg(items, frame, bands);
      const saved = await options.save(new Blob([text], { type: 'image/svg+xml' }), `${frame?.name ?? name ?? 'Shapes'}.svg`);
      if (lacks.size) {
        options.onIncomplete(`This is not in the SVG file: ${listed([...lacks], 'and')}.`);
      }

      return saved;
    }
  };

  function written() {
    return writtenLayers(options.nodes(), options.frame()?.id);
  }
}

function shapesOf(item: SvgItem): readonly VectorShape[] {
  return 'layers' in item ? item.layers.flatMap(shapesOf) : item.shapes;
}

export type SvgFiles = ReturnType<typeof createSvgFiles>;

function dataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error('A picture could not be read.'));
    reader.readAsDataURL(file);
  });
}

/** Whether `file` is an SVG. */
export function isSvgFile(file: File) {
  return file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
}

/** `node`, or for more shapes than a layer has room for, several. What is done to them all is done by a folder around them. */
function roomy(node: SvgNode): SvgNode[] {
  if (node.kind !== 'shapes' || node.shapes.length <= maxShapes) {
    return [node];
  }

  const { shapes, kind, ...look } = node;
  const parts = Array.from({ length: Math.ceil(shapes.length / maxShapes) }, (_, index): SvgNode => ({
    kind, name: node.name, shapes: shapes.slice(index * maxShapes, (index + 1) * maxShapes)
  }));
  return withLook(parts, look);
}

/** `node` of a file whose upper left corner goes to (`left`, `top`). */
function placed(node: SvgNode, left: number, top: number, fallback: string): PlacedLayer {
  const { opacity, blend, mask, name } = node;
  const own = { name: name || fallback, opacity, blend, mask: mask && { ...mask, left: mask.left + left, top: mask.top + top } };
  switch (node.kind) {
    case 'folder':
      return { ...own, kind: 'folder', through: node.through, layers: node.nodes.flatMap(roomy).map((child) => placed(child, left, top, own.name)) };
    case 'shapes':
      return { ...own, kind: 'shapes', shapes: node.shapes.map((shape) => moveShapeBy(shape, left, top)) };
    case 'picture':
      return { ...own, kind: 'picture', file: node.file, width: node.width, height: node.height, matrix: multiplyMatrix([1, 0, 0, 1, left, top], node.matrix) };
    default:
      throw new Error('A part of this SVG was not painted.');
  }
}

/** How far shapes may reach over the edges of a file as if they did not, in pixels. */
const edge = 0.01;

function listed(names: readonly string[], last: 'or' | 'and') {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} ${last} ${names.at(-1)}` : names[0]!;
}
