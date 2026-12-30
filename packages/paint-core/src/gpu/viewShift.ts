import { worldToScreen, type Camera, type Point, type ViewSize } from '../camera';
import type { DirtyRegion } from './dirtyRegion';

/** How a view was drawn: `pixels` are its backing pixels. */
type Drawn = { camera: Camera; size: ViewSize; pixels: ViewSize };

/**
 * `camera` moved by less than a backing pixel, so that the picture drawn at `from` shows in the same pixels, only at
 * another place; undefined when more than the place differs, or nothing drawn then still shows. `x` and `y` are how far
 * the picture goes, in whole backing pixels.
 */
export function shiftedView(from: Drawn, camera: Camera, { size, pixels }: Omit<Drawn, 'camera'>): { camera: Camera; x: number; y: number } | undefined {
  const old = from.camera;
  if (
    camera.zoom !== old.zoom || camera.angle !== old.angle || camera.mirrored !== old.mirrored ||
    size.width !== from.size.width || size.height !== from.size.height ||
    pixels.width !== from.pixels.width || pixels.height !== from.pixels.height
  ) {
    return undefined;
  }

  const [perX, perY] = [pixels.width / size.width, pixels.height / size.height];
  const before = worldToScreen(camera, old, size);
  const x = Math.round((size.width / 2 - before.x) * perX);
  const y = Math.round((size.height / 2 - before.y) * perY);
  if (Math.abs(x) >= pixels.width || Math.abs(y) >= pixels.height) {
    return undefined;
  }

  return { camera: x || y ? movedBy(old, { x: x / perX, y: y / perY }) : old, x, y };
}

/** The parts of a view of `pixels` that a picture moved by `x` and `y` leaves open, none over another. */
export function uncovered(x: number, y: number, { width, height }: ViewSize): DirtyRegion[] {
  const left = Math.max(0, x);
  const across = width - Math.abs(x);
  return [
    { x: x > 0 ? 0 : width + x, y: 0, width: Math.abs(x), height },
    { x: left, y: y > 0 ? 0 : height + y, width: across, height: Math.abs(y) }
  ].filter((part) => part.width > 0 && part.height > 0);
}

/** `camera` once the picture went by `delta` screen pixels. */
function movedBy(camera: Camera, delta: Point): Camera {
  const [cos, sin] = [Math.cos(camera.angle), Math.sin(camera.angle)];
  const x = ((delta.x * cos + delta.y * sin) / camera.zoom) * (camera.mirrored ? -1 : 1);
  const y = (-delta.x * sin + delta.y * cos) / camera.zoom;
  return { ...camera, x: camera.x - x, y: camera.y - y };
}
