import { describe, expect, it } from 'vitest';
import { shapeCells } from './gpu/shapeCells';
import { blocksToMake, softParts, softPixels } from './vectorSoft';
import { shapeBounds, transformShape, type VectorShape } from './vectorShapes';

const box = (width: number, height: number, soft: number, extra: Partial<VectorShape> = {}): VectorShape => ({
  id: 'box', matrix: [1, 0, 0, 1, 40.3, 50.7], geometry: { kind: 'rect', width, height }, fill: '#ff0000', soft, ...extra
});

describe('soft edges', () => {
  // The lower side of the first one goes right between two rows of cells.
  it.each([[100, 60, 5], [100, 60, 1.3], [30, 200, 18], [170, 170, 0.6], [6, 6, 9]])('cover as much as a Gaussian leaves of a box %i by %i at %f', (width, height, soft) => {
    const cover = pixels(box(width, height, soft)).fill;
    let worst = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const expected = between(x + 0.5 - 40.3, width, soft) * between(y + 0.5 - 50.7, height, soft);
        worst = Math.max(worst, Math.abs(cover[y * size + x]! - expected));
      }
    }

    // Less than what is the least step of a color.
    expect(worst).toBeLessThan(1 / 255);
  });

  it('leave out of the fill what the line covers, so that both add up to the whole shape', () => {
    const lined = pixels(box(100, 60, 4, { stroke: { color: '#0000ff', width: 12, join: 'miter' } }));
    const grown = pixels({ ...box(112, 72, 4), matrix: [1, 0, 0, 1, 34.3, 44.7] }).fill;
    const inner = pixels({ ...box(88, 48, 4), matrix: [1, 0, 0, 1, 46.3, 56.7] }).fill;
    let [sum, fill] = [0, 0];
    lined.fill.forEach((own, index) => {
      sum = Math.max(sum, Math.abs(own + lined.line[index]! - grown[index]!));
      fill = Math.max(fill, Math.abs(own - inner[index]!));
    });
    expect(sum).toBeLessThan(0.01);
    expect(fill).toBeLessThan(0.01);
  });

  it('leave no gap where two parts of a drawing along a line meet, and let the upper one take from the lower', () => {
    const part = (color: string, x0: number, y0: number, x1: number, y1: number) => ({ color, contours: [[x0, y0, x1, y0, x1, y0, x1, y0, x1, y1, x1, y1, x1, y1, x0, y1, x0, y1, x0, y1, x0, y0, x0, y0, x0, y0]] });
    const line: VectorShape = {
      id: 'line', matrix: [1, 0, 0, 1, 0, 0], geometry: { kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 60, y: 115 }, { x: 180, y: 115 }] }] }, soft: 6,
      stroke: { color: '#000000', width: 70, art: { length: 1, parts: [part('#ff0000', 0, -0.5, 1, 0.5), part('#0000ff', 0, 0, 1, 0.5)] } }
    };
    const parts = softParts(line);
    expect(parts.map(({ fill }) => fill)).toEqual(['#ff0000', '#0000ff']);
    expect(blocksToMake({ ...line, soft: 5 })).toBeGreaterThan(3 * blocksToMake(box(120, 70, 5)));
    const [upper, lower] = parts.map((part) => softPixels(part, 0, 0, size)!.fill) as [Float32Array, Float32Array];
    for (const y of [82, 100, 112, 115, 120, 149]) {
      const index = y * size + 120;
      const whole = between(y + 0.5 - 80, 70, 6);
      expect(upper[index]! + lower[index]!).toBeCloseTo(whole, 1.9);
      expect(lower[index]).toBeCloseTo(between(y + 0.5 - 115, 35, 6), 1.9);
    }
  });

  it('keep samples only near the outline, whatever the size, and serve every zoom but those that would not show them', () => {
    const large = box(4000, 3000, 3);
    const [part] = softParts(large);
    const { places, plain, cell } = part!;
    const along = (2 * (4000 + 3000)) / cell;
    expect(places.filter((place) => place >= 0).length).toBeLessThan(along * 2.2);
    expect(plain.filter((through) => through === 1).length).toBeGreaterThan((4000 * 3000) / cell ** 2 - along * 2);
    expect(shapeCells(large, 0)[0]).toMatchObject({ soft: true });
    expect(shapeCells(large, 4)[0]!.sides).toBe(shapeCells(large, 0)[0]!.sides);
    expect(shapeCells(large, -4)[0]).not.toHaveProperty('soft');
  });

  it('say beforehand how much there is to make of them, and that a move or another color needs nothing', () => {
    for (const shape of [box(400, 300, 4), { ...box(300, 300, 9), geometry: { kind: 'ellipse', width: 317, height: 300 } } as VectorShape, box(2000, 11, 2)]) {
      const expected = blocksToMake(shape);
      const blocks = softParts(shape)[0]!.places.filter((place) => place >= 0).length;
      expect(expected / blocks).toBeGreaterThan(0.6);
      expect(expected / blocks).toBeLessThan(1.7);
      expect(blocksToMake({ ...shape, id: 'other', fill: '#00ff00', matrix: [1, 0, 0, 1, 7, -300] })).toBe(0);
      expect(blocksToMake({ ...shape, matrix: [1.1, 0, 0, 1, 0, 0] })).toBeGreaterThan(0);
    }

    const { soft: _, ...sharp } = box(400, 300, 4);
    expect(blocksToMake(sharp)).toBe(0);
  });

  it('reach beyond the outline, and grow with a drawing that is transformed', () => {
    const { left, right } = shapeBounds(box(100, 60, 5));
    expect([left, right]).toEqual([expect.closeTo(40.3 - 16), expect.closeTo(140.3 + 16)]);
    expect(transformShape(box(100, 60, 5), [2, 0, 0, 2, 0, 0]).soft).toBeCloseTo(10);
    expect(pixels(box(100, 60, 5)).fill[0]).toBe(0);
  });
});

const size = 256;

function pixels(shape: VectorShape) {
  const parts = softParts(shape);
  expect(parts).toHaveLength(1);
  return softPixels(parts[0]!, 0, 0, size)!;
}

/** How much of a Gaussian around `at` lies between 0 and `length`. */
function between(at: number, length: number, soft: number) {
  return normal(at / soft) - normal((at - length) / soft);
}

function normal(x: number) {
  let [sum, term] = [x, x];
  if (Math.abs(x) > 6) {
    return x > 0 ? 1 : 0;
  }

  for (let index = 1; index < 100; index++) {
    term *= (-x * x) / (2 * index);
    sum += term / (2 * index + 1);
  }

  return 0.5 + sum / Math.sqrt(2 * Math.PI);
}
