import type { PaintDocument } from '../composition/contracts';
import { smartObjectRefusal } from '../composition/documentEdit';

/**
 * Resolves the active raster layer for tools that only edit layer pixels. The pixels of a vector layer, which its
 * shapes paint, and of a smart object are there only to be read, for a tool that says it `reads` them.
 */
export function paintTarget(document: PaintDocument, { reads = false } = {}) {
  const layer = document.activeLayer;
  if (!layer) {
    throw new Error('Select a layer to edit its pixels: a folder has none of its own.');
  }

  if (layer.smartObject && !reads && document.activeTarget.type !== 'mask') {
    throw new Error(smartObjectRefusal);
  }

  if (layer.shapes && !reads && document.activeTarget.type !== 'mask') {
    throw new Error(`This layer holds ${layer.strokes ? 'strokes' : 'shapes'}. Turn them into pixels to change those, or use another layer.`);
  }

  if (document.activeTarget.type === 'mask') {
    throw new Error('This tool cannot change a mask yet. Tap the layer’s pixels to use it, or paint the mask with a brush.');
  }

  return layer;
}
