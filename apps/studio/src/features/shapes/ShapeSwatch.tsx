import { artAreas, filledParts, paintedLines, shapeBounds, type VectorShape } from '@taperpaint/core/vectorShapes';
import { partCurves } from '@taperpaint/core/vectorCorners';
import { outlineData, pathData } from '@taperpaint/core/vectorTiles';
import { createMemo, createUniqueId, For } from 'solid-js';
import { PaintDefinition, paintName } from './PaintDefinition';
import { isLine } from './shapeDrag';

/** A small picture of `shape` alone, as large as its box allows, `size` CSS pixels wide and high. Its line is as wide everywhere. */
export function ShapeSwatch(props: { shape: VectorShape; size: number }) {
  const [fillId, lineId] = [createUniqueId(), createUniqueId()];
  const drawn = createMemo(() => {
    const { shape, size } = props;
    const { left, top, right, bottom } = shapeBounds(shape);
    const side = Math.max(right - left, bottom - top, 1);
    return {
      box: `${(left + right - side) / 2} ${(top + bottom - side) / 2} ${side} ${side}`,
      parts: [
        ...filledParts(shape).map(({ fill, part }) => ({ fill, path: pathData(part) })),
        ...artAreas(shape).map(({ fill, curves }) => ({ fill, path: outlineData(curves) }))
      ],
      path: shape.stroke?.dash ? outlineData(paintedLines(shape).filter(({ parts }) => parts.length).map(({ parts, closed }) => partCurves(parts, closed))) : pathData(shape),
      // A thin line would not show at all.
      line: shape.stroke && !shape.stroke.art ? Math.max(shape.stroke.width, side / size) : undefined
    };
  });

  return (
    <svg width={props.size} height={props.size} viewBox={drawn().box} aria-hidden="true">
      <PaintDefinition id={fillId} paint={props.shape.fill} toScreen={(point) => point} />
      <PaintDefinition id={lineId} paint={props.shape.stroke?.color} toScreen={(point) => point} />
      <g opacity={props.shape.opacity ?? 1} style={{ filter: props.shape.soft ? `blur(${props.shape.soft}px)` : undefined }}>
        <For each={drawn().parts}>{({ fill, path }) => <path d={path} fill={paintName(fill, fillId)} />}</For>
        <path
          d={drawn().path}
          fill="none"
          stroke={paintName(drawn().line ? props.shape.stroke?.color : undefined, lineId)}
          stroke-width={drawn().line}
          stroke-linecap={props.shape.stroke?.cap ?? 'round'}
          stroke-linejoin={props.shape.stroke?.join ?? 'round'}
        />
      </g>
    </svg>
  );
}

/** What `shape` is called in a list: a text by its first words. */
export function shapeName(shape: VectorShape): string {
  const { geometry } = shape;
  switch (geometry.kind) {
    case 'rect':
      return 'Rectangle';
    case 'ellipse':
      return 'Ellipse';
    case 'path':
      return isLine(shape) ? 'Line' : 'Path';
    case 'text':
      return geometry.text.trim().split('\n')[0]!.slice(0, 80) || 'Text';
  }
}
