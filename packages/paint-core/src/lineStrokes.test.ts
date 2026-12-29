import { expect, it } from 'vitest';
import { defaultBrush, type Sample } from './brush';
import { isBrushStroke, lineStrokes as strokesOf, penStroke, withoutStaleTrace, type BrushStroke } from './lineStrokes';
import { readTrace, writeTrace, type PenInput } from './penTrace';
import { brushReads, lineBrushRefusal, lineBrushSchema, type LineBrush } from './vectorBrush';
import { moveShapeBy, movedShape, shapeBounds, transformShape, vectorShapeSchema, type VectorShape } from './vectorShapes';

const { color: _color, size: _size, ...settings } = defaultBrush();
const brush: LineBrush = { name: 'Chalk', settings, images: [], seed: 7 };

/** The same with the samples of each contact in one. */
function lineStrokes(stroke: BrushStroke) {
  const { contacts, ...rest } = strokesOf(stroke);
  return { ...rest, contacts: contacts.map((contact) => contact.flatMap((packet) => ('samples' in packet ? packet.samples : []))) };
}

type Line = Extract<VectorShape['geometry'], { kind: 'path' }>['subpaths'][number];

function stroke(lines: Line[], own: Partial<LineBrush> = {}): BrushStroke {
  return { id: 'line', geometry: { kind: 'path', subpaths: lines }, matrix: [1, 0, 0, 1, 0, 0], stroke: { color: '#204060', width: 10, brush: { ...brush, ...own } } };
}

const straight: Line = { closed: false, nodes: [{ x: 0, y: 0 }, { x: 40, y: 0 }] };

it('goes along the line with full pressure, in the color and the size of the line', () => {
  const { brush: used, contacts: [contact, ...others], turned } = lineStrokes(stroke([straight]));
  expect(used).toEqual({ ...settings, color: '#204060', size: 10 });
  expect([others, turned]).toEqual([[], undefined]);
  expect([contact![0], contact!.at(-1)]).toEqual([{ x: 0, y: 0, pressure: 1, time: 0 }, { x: 40, y: 0, pressure: 1, time: 40 }]);
  // Close enough together for the engine to follow any curve, and in the order of time.
  const steps = contact!.slice(1).map(({ x, time }, index) => [x - contact![index]!.x, time - contact![index]!.time]);
  expect(steps.every(([way, time]) => way! > 0 && way! < 2.001 && time! > 0)).toBe(true);
});

it('presses as hard as the line is wide, the widest place fully, and leans to its wider side', () => {
  const widths = [{ at: 0, left: 0, right: 0 }, { at: 1, left: 3, right: 1 }];
  const { brush: used, contacts: [contact] } = lineStrokes(stroke([{ ...straight, widths }]));
  expect(used.size).toBe(20);
  expect([contact![0]!.pressure, contact!.at(-1)!.pressure]).toEqual([0, 1]);
  // Its left is up, facing right: from 15 above to 5 below, whose middle is 5 above.
  expect(contact!.at(-1)).toMatchObject({ x: 40, y: -5 });
  // A line that is nowhere wider than its stroke keeps the size of that.
  const thin = lineStrokes(stroke([{ ...straight, widths: [{ at: 0, left: 0.5, right: 0.5 }] }]));
  expect([thin.brush.size, thin.contacts[0]![3]!.pressure]).toEqual([10, 0.5]);
});

it('lifts the pen between the lines, comes back to the start of a closed one and dabs at a point', () => {
  const { contacts } = lineStrokes(stroke([
    straight, { closed: true, nodes: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] },
    { closed: false, nodes: [{ x: 5, y: 6 }], widths: [{ at: 0, left: 0.4, right: 0.4 }] }
  ]));
  expect(contacts).toHaveLength(3);
  expect([contacts[1]![0], contacts[1]!.at(-1)]).toMatchObject([{ x: 0, y: 0 }, { x: 0, y: 0 }]);
  expect(contacts[2]).toEqual([{ x: 5, y: 6, pressure: 0.4, time: 0 }]);
});

it('keeps the pen as it was held and as fast as it went', () => {
  const held = { tiltX: 30, tiltY: -10, rotation: 90 };
  const { contacts: [contact] } = lineStrokes(stroke([straight], { held, duration: 200 }));
  expect([contact![0], contact!.at(-1)]).toMatchObject([{ ...held, time: 0 }, { ...held, time: 200 }]);
});

it('is painted where it was before it was turned as a whole, for its marks to be turned with it', () => {
  const quarter = movedShape(stroke([straight]), [0, 1, -1, 0, 100, 0]) as BrushStroke;
  const { contacts: [contact], turned } = lineStrokes(quarter);
  expect(turned).toEqual({ a: 0, b: 1, c: -1, d: 0, x: 100, y: 0 });
  expect(contact!.at(-1)).toMatchObject({ x: 40, y: 0 });
  // A move turns nothing, and what stretches a line cannot stretch marks.
  expect(lineStrokes(moveShapeBy(stroke([straight]), 5, 6) as BrushStroke)).toMatchObject({ contacts: [expect.arrayContaining([expect.objectContaining({ x: 45, y: 6 })])] });
  expect(lineStrokes({ ...stroke([straight]), matrix: [1, 0.5, 0, 1, 0, 0] }).turned).toBeUndefined();
});

it('makes a line of what a pen drew, which is painted as the pen did until the line is changed', () => {
  const samples: Sample[] = Array.from({ length: 200 }, (_, index) => ({
    x: index * 2, y: Math.round(Math.sin(index / 20) * 60 * 64) / 64, pressure: Math.round((0.2 + 0.6 * Math.sin((index / 199) * Math.PI)) * 4096) / 4096,
    time: index * 4, tiltX: 20, rotation: index % 2 ? 359 : 1
  }));
  const input: PenInput[] = [{ samples: samples.slice(0, 50) }, { rest: 30 }, { samples: samples.slice(50) }];
  const drawn = penStroke(input, { ...settings, color: '#102030', size: 24 }, { images: ['tip'], seed: 3, keepsAlpha: true }, 'drawn')!;
  expect(vectorShapeSchema.parse(drawn)).toEqual(drawn);
  expect(isBrushStroke(drawn)).toBe(true);
  expect(drawn.stroke).toMatchObject({ color: '#102030', width: 24, brush: { images: ['tip'], seed: 3, keepsAlpha: true, duration: 796 } });
  const [line] = drawn.geometry.kind === 'path' ? drawn.geometry.subpaths : [];
  expect(line!.nodes.length).toBeLessThan(12);
  expect(strokesOf(drawn).contacts).toEqual([input]);

  // It stays so where it is moved and turned, also as a command or a file hands it on, and in another size.
  const parsed = vectorShapeSchema.parse(JSON.parse(JSON.stringify(drawn))) as BrushStroke;
  expect(strokesOf({ ...parsed, stroke: { ...parsed.stroke, width: 40 } })).toMatchObject({ brush: { size: 40 }, contacts: [input] });
  expect(lineStrokes(moveShapeBy(parsed, 10, 0) as BrushStroke).contacts[0]![0]).toMatchObject({ x: 10, y: 0 });
  const turned = transformShape(parsed, [Math.cos(0.3), Math.sin(0.3), -Math.sin(0.3), Math.cos(0.3), 7, 8]) as BrushStroke;
  expect(strokesOf(turned)).toMatchObject({ contacts: [input], turned: { x: 7, y: 8 } });
  expect(withoutStaleTrace(turned)).toBe(turned);

  // Changed, the pen goes along the line as it is then, and near where it was the same way.
  const changed = { ...parsed, geometry: { kind: 'path' as const, subpaths: [{ ...line!, nodes: line!.nodes.with(-1, { ...line!.nodes.at(-1)!, x: 399 }) }] } };
  expect(withoutStaleTrace(changed).stroke.brush).not.toHaveProperty('trace');
  const { contacts: [contact] } = lineStrokes(changed);
  expect(contact![0]!.tiltX).toBeCloseTo(20);
  expect(Math.cos((contact![0]!.rotation! * Math.PI) / 180)).toBeGreaterThan(0.99);
  for (const { x, y, pressure } of contact!) {
    const nearest = samples.reduce((best, sample) => (Math.hypot(sample.x - x, sample.y - y) < Math.hypot(best.x - x, best.y - y) ? sample : best));
    expect(Math.hypot(nearest.x - x, nearest.y - y)).toBeLessThan(3);
    expect(Math.abs(nearest.pressure - pressure)).toBeLessThan(0.06);
  }
});

it('writes a trace in a few bytes for each sample, and refuses one that is damaged', () => {
  const samples: Sample[] = Array.from({ length: 500 }, (_, index) => ({ x: -1000 + index * 1.5, y: 2000 - index, pressure: index / 512, time: 5000 + index * 4 }));
  const trace = writeTrace([{ samples }, { rest: 2.5 }]);
  expect(readTrace(trace)).toEqual([{ samples }, { rest: 2.5 }]);
  expect(trace.length / samples.length).toBeLessThan(9);
  expect(readTrace(writeTrace([]))).toEqual([]);
  expect(() => readTrace(trace.slice(0, 40))).toThrow('The trace of a pen is damaged.');
});

it('makes a dab of a pen that stayed in place, as hard as it pressed at most', () => {
  const samples: Sample[] = [0.25, 0.75, 0.5].map((pressure, index) => ({ x: 9, y: 8, pressure, time: index }));
  const dab = penStroke([{ samples }], { ...settings, color: '#102030', size: 24 }, { images: [], seed: 3 }, 'dab')!;
  expect(strokesOf(dab).contacts).toEqual([[{ samples }]]);
  expect(dab.geometry).toEqual({ kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 9, y: 8 }], widths: [{ at: 0, left: 0.75, right: 0.75 }] }] });
  expect(penStroke([], { ...settings, color: '#102030', size: 24 }, { images: [], seed: 3 }, 'none')).toBeUndefined();
});

it('covers what its brush painted, and takes that along when it is moved', () => {
  const box = { left: -30, top: -12, right: 44, bottom: 8 };
  const shape = stroke([straight], { painted: box });
  expect(shapeBounds(shape)).toEqual(box);
  expect(shapeBounds(moveShapeBy(shape, 5, 6))).toEqual({ left: -25, top: -6, right: 49, bottom: 14 });
  // Anything else is painted anew.
  expect(transformShape(shape, [2, 0, 0, 2, 0, 0]).stroke).toMatchObject({ width: 20, brush });
  expect(transformShape(shape, [2, 0, 0, 2, 0, 0]).stroke!.brush!.painted).toBeUndefined();
});

it('is a line in one color with settings of a brush, of any but those that bring back an earlier state', () => {
  const plain = stroke([straight]);
  expect(lineBrushSchema.safeParse({ ...brush, settings: { flow: 1 } }).success).toBe(false);
  expect([plain, { ...plain, fill: '#ffffff' }, { ...plain, opacity: 0.5 }, { ...plain, stroke: { color: '#000000', width: 2 } }].map(isBrushStroke)).toEqual([true, false, false, false]);
  const abr = (type: string, more = {}) => ({ engine: { id: 'abr', settings: { values: { tool: { type, ...more } } } } });
  expect([settings, abr('PbTl'), abr('PcTl'), abr('ErTl')].map((tool) => lineBrushRefusal(tool))).toEqual(Array(4).fill(undefined));
  expect(['SmTl', 'MixB', 'BlTl', 'ShTl'].map((type) => [lineBrushRefusal(abr(type)), brushReads(abr(type))])).toEqual([[undefined, 'smear'], [undefined, 'smear'], [undefined, 'filter'], [undefined, 'filter']]);
  expect([brushReads(settings), brushReads(abr('ErTl'))]).toEqual([undefined, undefined]);
  expect([lineBrushRefusal(abr('ErTl', { eraseToHistory: true })), lineBrushRefusal(abr('ErTl'), true)]).toEqual(Array(2).fill(expect.stringMatching(/^Erase to History/)));
  expect(lineBrushRefusal(abr('ErTl', { eraserMode: 3 }))).toMatch(/^The Block eraser/);
});
