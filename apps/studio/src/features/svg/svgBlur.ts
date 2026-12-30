import { applyMatrix, invertMatrix, outlineBounds, shapeBounds, type VectorShape } from '@taperpaint/core/vectorShapes';
import { isSvg } from './svgPage';
import { matrixOf } from './svgPaint';
import { filterOf } from './svgPicture';

/**
 * `shape`, which is all of `element` without its `filter`, with that filter as its soft edges. Undefined for one that does
 * more than blur it evenly, cuts the blur off, or mixes the colors of its fill and its line otherwise than shapes do.
 */
export function softened(shape: VectorShape, element: SVGGraphicsElement, filter: string): VectorShape | undefined {
  const matrix = matrixOf(element);
  const [a, b, c, d] = matrix;
  const scale = Math.hypot(a, b);
  const back = invertMatrix(matrix);
  if (!back || shape.soft || Math.abs(scale - Math.hypot(c, d)) > 1e-4 * scale || Math.abs(a * c + b * d) > 1e-4 * scale ** 2) {
    return undefined;
  }

  const plain = /^blur\(([\d.]+)px\)$/.exec(filter);
  if (plain) {
    return withEdges(shape, Number(plain[1]) * scale);
  }

  const found = filterOf(element, filter);
  const [only, ...others] = found?.children ?? [];
  if (!found || !only || others.length || !isSvg(only, 'feGaussianBlur') || only.hasAttribute('in') && only.getAttribute('in') !== 'SourceGraphic') {
    return undefined;
  }

  const [across, down] = [(only as SVGFEGaussianBlurElement).stdDeviationX.baseVal, (only as SVGFEGaussianBlurElement).stdDeviationY.baseVal];
  const own = found as SVGFilterElement;
  const ofBox = 2;
  if (across !== down || own.primitiveUnits.baseVal === ofBox || ['x', 'y', 'width', 'height'].some((name) => only.hasAttribute(name))) {
    return undefined;
  }

  const mixes = shape.fill !== undefined && shape.stroke !== undefined && getComputedStyle(only).getPropertyValue('color-interpolation-filters') !== 'srgb';
  if (mixes) {
    return undefined;
  }

  const box = own.filterUnits.baseVal === ofBox ? element.getBBox() : undefined;
  const side = (name: 'x' | 'y' | 'width' | 'height') => {
    const { value, valueInSpecifiedUnits, unitType } = own[name].baseVal;
    const percent = 2;
    const share = unitType === percent ? valueInSpecifiedUnits / 100 : valueInSpecifiedUnits;
    const start = box && (name === 'x' || name === 'y') ? box[name] : 0;
    return box ? start + share * (name === 'x' || name === 'width' ? box.width : box.height) : value;
  };
  const [left, top] = [side('x'), side('y')];
  const [right, bottom] = [left + side('width'), top + side('height')];
  // The browser blurs with three boxes, which reach no farther.
  const { left: x0, top: y0, right: x1, bottom: y1 } = shape.stroke ? shapeBounds(shape) : outlineBounds(shape);
  const corners = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }].map((corner) => applyMatrix(back, corner));
  const room = across * blurReach;
  return corners.every(({ x, y }) => x - room >= left && x + room <= right && y - room >= top && y + room <= bottom) ? withEdges(shape, across * scale) : undefined;
}

function withEdges(shape: VectorShape, soft: number): VectorShape {
  return soft > 0 ? { ...shape, soft } : shape;
}

/** How many deviations a blur of a browser reaches beyond what it blurs. */
const blurReach = 2.82;
