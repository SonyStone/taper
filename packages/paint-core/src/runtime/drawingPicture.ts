import { attempt } from '../asyncResult';
import type { Camera, ViewSize } from '../camera';
import { nodeShows, type DocumentNode } from '../document';
import { enclosingFrame } from '../frame';
import { thumbnailFrame } from '../layerThumbnails';
import type { DocumentRect } from '../layersInView';
import type { Command } from './context';
import type { RuntimeState } from './runtimeState';

/**
 * Draws all of the drawing small, over the paper, as `drawing-picture` asks: a PNG of `size` pixels, or `null` for a
 * drawing without paint that shows. The drawing, its view and its history stay as they are.
 */
export async function drawDrawingPicture(
  runtime: Pick<RuntimeState, 'document' | 'frame' | 'post'>,
  { requestId, size }: Command<'drawing-picture'>
) {
  const { document, frame, post } = runtime;
  const result = await attempt(async (): Promise<Blob | null> => {
    const { renderer } = frame;
    if (!renderer || frame.lost) {
      throw new Error('The drawing engine is not ready.');
    }

    // Also while the contents of a smart object are open in it.
    const { nodes, layers, linearBlending } = document.whole;
    const area = paintedArea(nodes);
    if (!area) {
      return null;
    }

    const target = new OffscreenCanvas(1, 1);
    try {
      if (document.openContents) {
        await renderer.renderApart(layers, pictureCamera(area, size), size, 1, linearBlending, target);
      } else {
        await renderer.renderRefined(layers, pictureCamera(area, size), size, target);
      }

      const { width, height, data } = await renderer.readPresented(target);
      const image = new OffscreenCanvas(width, height);
      image.getContext('2d')!.putImageData(new ImageData(data, width, height), 0, 0);
      return await image.convertToBlob({ type: 'image/png' });
    } finally {
      renderer.releaseTarget(target);
    }
  });
  post({
    type: 'drawing-picture',
    requestId,
    result: result.ok ? result : { ok: false, error: result.error.message }
  });
}

/**
 * The bounds, to whole tiles, of the paint that shows: of visible layers, and within a frame that clips only what lies
 * in it, and of the backgrounds of frames. Undefined for a drawing without any.
 */
export function paintedArea(nodes: readonly DocumentNode[]): DocumentRect | undefined {
  let area: DocumentRect | undefined;
  for (const node of nodes) {
    if (node.kind === 'group' ? !node.frame?.background : !node.tiles.size) {
      continue;
    }

    if (!nodeShows(nodes, node.id)) {
      continue;
    }

    const frame = enclosingFrame(nodes, node.id)?.frame;
    const own = node.kind === 'group' ? node.frame! : thumbnailFrame([node]);
    const shown = frame?.clips ? intersection(own, frame) : own;
    if (shown) {
      area = area ? union(area, shown) : shown;
    }
  }

  return area;
}

/** The upright view that fits `area` into `size` with a margin, never larger than life. */
export function pictureCamera(area: DocumentRect, size: ViewSize): Camera {
  const zoom = Math.min(1, (size.width * filled) / area.width, (size.height * filled) / area.height);
  return { x: area.left + area.width / 2, y: area.top + area.height / 2, zoom, angle: 0, mirrored: false };
}

/** The share of the picture's side that the paint takes. */
const filled = 0.94;

function intersection(a: DocumentRect, b: DocumentRect): DocumentRect | undefined {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const width = Math.min(a.left + a.width, b.left + b.width) - left;
  const height = Math.min(a.top + a.height, b.top + b.height) - top;
  return width > 0 && height > 0 ? { left, top, width, height } : undefined;
}

function union(a: DocumentRect, b: DocumentRect): DocumentRect {
  const left = Math.min(a.left, b.left);
  const top = Math.min(a.top, b.top);
  return {
    left,
    top,
    width: Math.max(a.left + a.width, b.left + b.width) - left,
    height: Math.max(a.top + a.height, b.top + b.height) - top
  };
}
