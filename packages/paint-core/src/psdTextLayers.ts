import type { PsdText } from '@taperpaint/psd';
import type { DocumentNode, Layer, LayerGroup } from './document';
import { clipBases } from './layerTree';
import { toPsdText } from './psdText';
import type { VectorShape } from './vectorShapes';
import { shapeTiles } from './vectorTiles';

/**
 * `nodes` as a Photoshop document has them: type layers hold one text each, so that a layer of shapes with text among
 * them becomes a folder with a layer for each text and one for the shapes between two. `texts` has the text of these by
 * layer. `paint` draws shapes into a tile. Text stays part of the picture where Photoshop has no layer for it: letters
 * without a fill, text that lets through by itself or was last changed by an older build, and layers that clip or are clipped to more than one.
 */
export function separateTexts(
  nodes: readonly DocumentNode[], paint: (shapes: readonly VectorShape[], key: string) => Uint8Array | undefined
): { nodes: DocumentNode[]; texts: ReadonlyMap<string, PsdText> } {
  const texts = new Map<string, PsdText>();
  const bases = new Set([...clipBases(nodes).values()].map(({ id }) => id));
  const separated = nodes.flatMap((node): DocumentNode[] => {
    if (node.kind === 'group' || !node.shapes) {
      return [node];
    }

    const parts = partsOf(node.shapes);
    if (!parts.some(({ text }) => text)) {
      return [node];
    }

    const [only, ...others] = parts;
    if (!others.length) {
      const { text, stroke } = only!.text!;
      texts.set(node.id, text);
      return [stroke ? { ...node, tiles: painted(only!.shapes.map(withoutStroke), paint), effects: [...(node.effects ?? []), stroke] } : node];
    }

    if (node.clipping || bases.has(node.id) || node.adjustment || node.alphaFills || node.clipsApart || node.psd?.effects || node.psd?.hidden) {
      return [node];
    }

    const { id, parentId, name, visible, opacity, blend, fill, mask, effects } = node;
    const folder: LayerGroup = {
      kind: 'group', id: `${id}/texts`, ...(parentId === undefined ? {} : { parentId }), name, visible, opacity, blend,
      ...(fill === undefined ? {} : { fill }), ...(mask ? { mask } : {}), ...(effects ? { effects } : {})
    };
    const layers = parts.map(({ shapes, text }, index): Layer => {
      const own = `${id}/${index}`;
      if (text) {
        texts.set(own, text.text);
      }

      return {
        id: own, parentId: folder.id, name: text ? titleOf(text.text.text) : 'Shapes', visible: true, opacity: 1, blend: 'normal',
        tiles: painted(text?.stroke ? shapes.map(withoutStroke) : shapes, paint), ...(text?.stroke ? { effects: [text.stroke] } : {})
      };
    });
    return [...layers, folder];
  });
  return { nodes: separated, texts };
}

/** The shapes of a layer, bottom to top: each text that can be one for Photoshop by itself, the others together. */
function partsOf(shapes: readonly VectorShape[]) {
  const parts: { shapes: VectorShape[]; text?: ReturnType<typeof toPsdText> }[] = [];
  for (const shape of shapes) {
    const text = shape.opacity === undefined ? toPsdText(shape) : undefined;
    const last = parts.at(-1);
    if (text || !last || last.text) {
      parts.push({ shapes: [shape], ...(text ? { text } : {}) });
    } else {
      last.shapes.push(shape);
    }
  }

  return parts;
}

function withoutStroke({ stroke: _, ...shape }: VectorShape): VectorShape {
  return shape;
}

function painted(shapes: readonly VectorShape[], paint: Parameters<typeof separateTexts>[1]): Map<string, Uint8Array> {
  const tiles = new Map<string, Uint8Array>();
  for (const key of new Set(shapes.flatMap(shapeTiles))) {
    const tile = paint(shapes, key);
    if (tile) {
      tiles.set(key, tile);
    }
  }

  return tiles;
}

/** What Photoshop would call the layer: the text itself, as far as it is short. */
function titleOf(text: string): string {
  return text.trim().split('\n')[0]!.slice(0, 40) || 'Text';
}
