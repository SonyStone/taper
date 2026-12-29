import type { Point } from './camera';

/** `[a, b, c, d, e, f]`: puts (x, y) at (a x + c y + e, b x + d y + f). */
export type ShapeMatrix = [number, number, number, number, number, number];

/** `first` applied after `then`. */
export function multiplyMatrix(first: ShapeMatrix, then: ShapeMatrix): ShapeMatrix {
  const [a, b, c, d, e, f] = first;
  const [g, h, i, j, k, l] = then;
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}

/** Where `matrix` puts `point`. */
export function applyMatrix([a, b, c, d, e, f]: ShapeMatrix, { x, y }: Point): Point {
  return { x: a * x + c * y + e, y: b * x + d * y + f };
}

/** The matrix that takes back `matrix`, or undefined for one that flattens everything onto a line. */
export function invertMatrix([a, b, c, d, e, f]: ShapeMatrix): ShapeMatrix | undefined {
  const determinant = a * d - b * c;
  if (!determinant) {
    return undefined;
  }

  return [
    d / determinant, -b / determinant, -c / determinant, a / determinant,
    (c * f - d * e) / determinant, (b * e - a * f) / determinant
  ];
}
