import type { Point } from '@taperpaint/core/camera';
import { applyMatrix } from '@taperpaint/core/vectorShapes';
import { isGradient, type Gradient, type Paint } from '@taperpaint/core/vectorPaint';
import { For, Show } from 'solid-js';

/** What an SVG on the page needs to paint with `paint` as `url(#id)`, in CSS pixels of the canvas; nothing for a color. */
export function PaintDefinition(props: { id: string; paint: Paint | undefined; toScreen: (point: Point) => Point }) {
  const gradient = () => (isGradient(props.paint) ? props.paint : undefined);
  /** The matrix of the gradient as the screen has it. */
  const transform = ({ matrix }: Gradient) => {
    const [from, right, down] = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }].map((point) => props.toScreen(applyMatrix(matrix, point))) as [Point, Point, Point];
    return `matrix(${right.x - from.x} ${right.y - from.y} ${down.x - from.x} ${down.y - from.y} ${from.x} ${from.y})`;
  };
  const stops = (gradient: Gradient) => (
    <For each={gradient.stops}>{(stop) => <stop offset={stop.at} stop-color={stop.color} stop-opacity={stop.alpha ?? 1} />}</For>
  );
  return (
    <Show when={gradient()}>
      {(gradient) => (
        <Show
          when={gradient().kind === 'radial'}
          fallback={
            <linearGradient id={props.id} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="1" y2="0" gradientTransform={transform(gradient())}>
              {stops(gradient())}
            </linearGradient>
          }
        >
          <radialGradient
            id={props.id} gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" fx={gradient().focus?.x ?? 0} fy={gradient().focus?.y ?? 0}
            gradientTransform={transform(gradient())}
          >
            {stops(gradient())}
          </radialGradient>
        </Show>
      )}
    </Show>
  );
}

/** How an attribute names `paint`, a gradient by the `id` of its definition. */
export function paintName(paint: Paint | undefined, id: string): string | undefined {
  return isGradient(paint) ? `url(#${id})` : paint;
}
