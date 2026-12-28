import type { Point } from '@taperpaint/core/camera';
import type { Accessor } from 'solid-js';
import { createDocumentFeatureValue, type SendFeature } from '../../shared/createDocumentFeatureValue';
import { defaultPerspective, horizonDirection, perspectiveFeature, type Perspective } from './perspective';

/**
 * The drawing's perspective guide and its commands. It resets to the guide of a drawing the engine loads. Must be
 * created within a Solid owner.
 */
export function createPerspective(options: {
  /** Current document features; a drawing without a guide has the default one. */
  features: Accessor<Readonly<Record<string, unknown>> | undefined>;
  /** Whether document commands are accepted. */
  canUpdate: Accessor<boolean>;
  send: SendFeature;
  /** What the view shows, in document pixels, for placing points. */
  view: () => { center: Point; width: number; height: number };
}) {
  const { value: perspective, write } = createDocumentFeatureValue(
    options.features, perspectiveFeature, defaultPerspective()
  );

  return {
    perspective,
    update,
    /** Shows the guide, with one point in the middle of the view the first time, or puts it away with its points kept. */
    toggle(send?: SendFeature) {
      const current = perspective();
      const points = current.points.length ? current.points : [options.view().center];
      return update({ ...current, on: !current.on, points }, send);
    },
    /**
     * Gives the guide `count` points: the first ones stay where they are, a second comes beside the first on the
     * horizon, and a third under them, or over them where that is where the view goes on.
     */
    setCount(count: number, send?: SendFeature) {
      const current = perspective();
      const view = options.view();
      const points = current.points.slice(0, count);
      if (points.length === 0) {
        points.push(view.center);
      }

      if (count > 1 && points.length === 1) {
        const [first] = points as [Point];
        points.push({ x: first.x + (first.x > view.center.x ? -1 : 1) * view.width * besideShare, y: first.y });
      }

      if (count > 2 && points.length === 2) {
        const [a, b] = points as [Point, Point];
        const horizon = horizonDirection(points);
        const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const upright = { x: -horizon.y, y: horizon.x };
        // Away from the horizon to the side the view's middle is on, as the drawing is there.
        const side = (view.center.x - middle.x) * upright.x + (view.center.y - middle.y) * upright.y < 0 ? -1 : 1;
        points.push({
          x: middle.x + side * upright.x * view.height * underShare,
          y: middle.y + side * upright.y * view.height * underShare
        });
      }

      return update({ ...current, on: true, points }, send);
    }
  };

  /** Saves settings with the drawing, without an undo step. Returns false while document commands are suspended. */
  function update(settings: Perspective, send = options.send): boolean {
    if (!options.canUpdate()) {
      return false;
    }

    write(settings, send);
    return true;
  }
}

/** How far from the first point the second one comes, as a share of the view's width. */
const besideShare = 0.3;
/** How far from the horizon the third one comes, as a share of the view's height. */
const underShare = 0.35;
