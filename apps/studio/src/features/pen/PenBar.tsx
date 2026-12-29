import type { Point, ViewSize } from '@taperpaint/core/camera';
import { For } from 'solid-js';
import { FloatingBar, FloatingBarSeparator } from '../../shared/ui/FloatingBar';
import { placeBeside } from '../../shared/ui/placeBeside';
import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import type { PickedNodes } from './createPen';
import type { NodeKind } from './pathEdit';

/** What can be done with the picked points of a path, beside them: what they are, whether they slide, and their removal. */
export function PenBar(props: {
  picked: PickedNodes;
  slides: boolean;
  toScreen: (point: Point) => Point;
  /** The part of the canvas free of the board, in CSS pixels. */
  area: ViewSize & { left: number };
  onKind: (kind: NodeKind) => void;
  onSlides: (on: boolean) => void;
  onRemove: () => void;
}) {
  return (
    <FloatingBar label="Points" placement={placeBeside(props.picked.points.map(props.toScreen), props.area, { width: 222, height: 48 }, 28)}>
      <For each={['sharp', 'corner', 'smooth'] as const}>
        {(kind) => (
          <button
            type="button"
            aria-label={kinds[kind].label}
            title={kinds[kind].title}
            aria-pressed={props.picked.kind === kind ? 'true' : 'false'}
            onClick={() => props.onKind(kind)}
          >
            <SketchIcon name={kinds[kind].icon} size={20} />
          </button>
        )}
      </For>
      <FloatingBarSeparator />
      <button
        type="button"
        aria-label="Slide along the line"
        title="Slide: a drag moves the point along the line, which keeps its shape"
        aria-pressed={props.slides && props.picked.slidable ? 'true' : 'false'}
        disabled={!props.picked.slidable}
        onClick={() => props.onSlides(!props.slides)}
      >
        <SketchIcon name="nodeSlide" size={20} />
      </button>
      <button type="button" aria-label="Delete the points" title="Delete, keeping the line's shape · Del" onClick={() => props.onRemove()}>
        <SketchIcon name="trash" size={20} />
      </button>
    </FloatingBar>
  );
}

const kinds: Record<NodeKind, { label: string; title: string; icon: SketchIconName }> = {
  sharp: { label: 'Sharp corner', title: 'Sharp corner: no handles, straight lines', icon: 'nodeSharp' },
  corner: { label: 'Corner with handles', title: 'Corner: each handle moves on its own', icon: 'nodeCorner' },
  smooth: { label: 'Smooth point', title: 'Smooth: the line goes through without a bend', icon: 'nodeSmooth' }
};
