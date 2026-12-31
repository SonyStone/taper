import type { Camera, Point } from '../camera';
import { carriedArea, carriedCamera, type CarriedLayers } from '../carriedLayers';
import type { DrawingArea } from './dirtyRegion';

/**
 * The layers that views show away from their place in the drawing, see {@link CarriedLayers}. Nothing is read or made for
 * them: they are drawn from the same tiles and pages, by a camera that is as far off as they are. `damage` is told where
 * a view has to be drawn anew.
 */
export function createCarriedState(damage: (area: DrawingArea) => void) {
  let shown: CarriedLayers | undefined;
  const mark = ({ area, by }: CarriedLayers) => {
    if (area) {
      damage(carriedArea(area, by));
    }
  };
  /** How far the plane called `id` is from its place: a layer, a mask or what an effect covers. */
  const offset = (id: string): Point | undefined => (shown?.planes.has(id) ? shown.by : undefined);

  return {
    /** Shows `next` where it is in the hand, or all in its place again. */
    set(next: CarriedLayers | undefined) {
      const before = shown ?? (next && { ...next, by: home });
      const after = next ?? (shown && { ...shown, by: home });
      shown = next;
      if (before && after && (before.planes !== after.planes || before.by.x !== after.by.x || before.by.y !== after.by.y)) {
        mark(before);
        mark(after);
      }
    },
    active: () => !!shown,
    offset,
    /** `camera` as it sees the plane called `id`. */
    camera: (id: string, camera: Camera) => carriedCamera(camera, offset(id))
  };
}

const home: Point = { x: 0, y: 0 };

/** The renderer's carried layers. */
export type CarriedState = ReturnType<typeof createCarriedState>;
