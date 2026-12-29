import type { Camera, ViewSize } from '@taperpaint/core/camera';
import { symmetryGuide, type PaintSymmetry } from '@taperpaint/core/symmetry';
import { flat, type DrawMarks } from '../canvas-marks';

/** Draws the symmetry axes of the drawing over the canvas, without adding them to pixels, exports or history. */
export function SymmetryGuide(props: {
  symmetry: PaintSymmetry;
  camera: Camera;
  size: ViewSize;
  /** The current tool paints symmetric copies; inactive guides are dimmed. */
  active: boolean;
  draw: DrawMarks;
}) {
  props.draw('symmetry', () => {
    const { symmetry, camera, size } = props;
    if (!symmetry.visible || symmetry.mode === 'off') {
      return [];
    }

    const extent =
      Math.hypot(size.width, size.height) / camera.zoom + Math.hypot(symmetry.x - camera.x, symmetry.y - camera.y);
    return [{
      kind: 'segments', points: symmetryGuide(symmetry, extent).flatMap(flat), color: props.active ? '#1687afb3' : '#88888866', width: 1, dash: [6, 5]
    }];
  });
  return undefined;
}
