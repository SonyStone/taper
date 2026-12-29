import type { Point } from '@taperpaint/core/camera';
import { nodeShows, type DocumentNode } from '@taperpaint/core/document';
import type { OperationSettlement } from '@taperpaint/core/operations/document';
import { moveShapeBy, strokeBand, type VectorGeometry, type VectorShape } from '@taperpaint/core/vectorShapes';
import { bandArea, type VectorCommand } from '../shapes';
import { readSvg } from './readSvg';
import { writeSvg, type SvgLayer } from './writeSvg';

type LayerNode = Pick<DocumentNode, 'id' | 'name' | 'visible' | 'opacity' | 'blend' | 'parentId'> & { shapes?: readonly VectorShape[]; strokes?: true };

/** SVG files as shapes: one brought in becomes a layer of shapes, and the layers of shapes are written as one. */
export function createSvgFiles(options: {
  /** The layer tree, bottom to top. */
  nodes: () => readonly LayerNode[];
  /** The frame worked in, which then is what is written. */
  frame: () => { id: string; name: string; left: number; top: number; width: number; height: number } | undefined;
  /** The middle of the view, in the drawing. */
  center: () => Point;
  run: (command: VectorCommand, requestId: string) => Promise<OperationSettlement>;
  save: (file: Blob, name: string) => unknown;
  /** Receives what of a file shapes could not show. */
  onIncomplete: (message: string) => void;
}) {
  return {
    /** Puts the shapes of `file` on a layer of their own in the middle of the view, at the size the file has. */
    async place(file: File, requestId: string): Promise<OperationSettlement> {
      const { shapes, width, height, missing } = await readSvg(await file.text());
      if (!shapes.length) {
        throw new Error(missing.length ? `Taper cannot show anything of this SVG. It has ${listed(missing)}.` : 'This SVG has nothing to show.');
      }

      const { x, y } = options.center();
      const [left, top] = [Math.round(x - width / 2), Math.round(y - height / 2)];
      const name = file.name.replace(/\.[^.]+$/, '').slice(0, 200) || 'Shapes';
      const placed = await options.run({ action: 'add-layer', name, shapes: shapes.map((shape) => moveShapeBy(shape, left, top)) }, requestId);
      if (placed.status === 'committed' && missing.length) {
        options.onIncomplete(`Some of this SVG looks different, since shapes have no ${listed(missing)}.`);
      }

      return placed;
    },
    /** Whether there are shapes to write. */
    canExport: () => written().length > 0,
    /** Saves the shapes that show, those of the frame worked in or of the whole drawing, as an SVG file. */
    async export(name?: string) {
      const frame = options.frame();
      const layers = written();
      const bands = new Map<VectorShape, VectorGeometry>();
      for (const shape of layers.flatMap(({ shapes }) => shapes)) {
        const line = strokeBand(shape);
        const area = line && (await bandArea(line.band));
        if (area) {
          bands.set(shape, area);
        }
      }

      const text = writeSvg(layers, frame, bands);
      return options.save(new Blob([text], { type: 'image/svg+xml' }), `${frame?.name ?? name ?? 'Shapes'}.svg`);
    }
  };

  function written(): SvgLayer[] {
    const nodes = options.nodes();
    const frame = options.frame();
    const byId = new Map(nodes.map((node) => [node.id, node]));
    /** The folders around a node, from the inside out. */
    const around = (node: LayerNode): LayerNode[] => {
      const parent = node.parentId ? byId.get(node.parentId) : undefined;
      return parent ? [parent, ...around(parent)] : [];
    };
    return nodes.flatMap((node) => {
      const folders = around(node);
      // What brushes painted is no shape that an SVG could have.
      return node.shapes?.length && !node.strokes && nodeShows(nodes, node.id) && (!frame || folders.some(({ id }) => id === frame.id))
        ? [{ name: node.name, blend: node.blend, shapes: node.shapes, opacity: folders.reduce((opacity, folder) => opacity * folder.opacity, node.opacity) }]
        : [];
    });
  }
}

export type SvgFiles = ReturnType<typeof createSvgFiles>;

/** Whether `file` is an SVG. */
export function isSvgFile(file: File) {
  return file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
}

function listed(names: readonly string[]) {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : names[0]!;
}
