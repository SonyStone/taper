import type { LineArt } from '@taperpaint/core/vectorArt';

/** Drawings for lines that come with the app, all in the color of the line. */
export const givenArt: readonly (LineArt & { name: string })[] = [
  // Pointed at both ends and thickest in the middle, as a brush pressed and let go.
  given('Taper', 12, [0, 0, 3, -0.66, 9, -0.66, 12, 0, 9, 0.66, 3, 0.66, 0, 0]),
  // As a pointed nib that comes down hard and runs out.
  given('Swoosh', 12, [0, 0, 0.4, -0.62, 2.4, -0.62, 12, 0, 2.4, 0.62, 0.4, 0.62, 0, 0]),
  given('Leaves', 1.5, [0, 0.06, 0.3, -0.5, 0.8, -0.62, 1.4, -0.42, 1.15, -0.02, 0.6, 0.12, 0, 0.06], [0.4, 0.06, 0.7, 0.5, 1.1, 0.6, 1.5, 0.44, 1.3, 0.1, 0.8, 0, 0.4, 0.06], [
    0, 0.03, 0.5, 0.03, 1, 0.03, 1.5, 0.03, 1.5, 0.03, 1.5, 0.09, 1.5, 0.09, 1, 0.09, 0.5, 0.09, 0, 0.09, 0, 0.09, 0, 0.03, 0, 0.03
  ]),
  given('Rope', 0.8, [0, 0.5, 0, 0, 0.8, 0.1, 0.8, -0.5, 1.1, -0.2, 1.1, 0.4, 0, 0.5])
];

function given(name: string, length: number, ...contours: number[][]): LineArt & { name: string } {
  return { name, length, tinted: true, parts: [{ color: '#000000', contours }], ...(length < 4 && { repeats: { gap: 0 } }) };
}
