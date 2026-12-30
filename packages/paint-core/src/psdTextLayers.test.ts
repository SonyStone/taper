import { describe, expect, it } from 'vitest';
import type { DocumentNode, Layer } from './document';
import { readPsdFile, writePsdFile } from './psdFile';
import { toPsdText } from './psdText';
import { separateTexts } from './psdTextLayers';
import { TILE_BYTES, type TileData } from './tilePixels';
import type { TextGeometry, VectorShape } from './vectorShapes';

const letter = [[0, 0, 0.25, -0.5, 0.5, -1, 0.75, -0.5, 1, 0, 0.5, 0, 0, 0]];
const written: TextGeometry = {
  kind: 'text', text: 'AA', font: 'sans', size: 10, lineHeight: 1.2, align: 'right', width: 40, height: 12,
  outlines: [letter], letters: [[0, 0, 0.9], [0, 2, 0.9]],
  typeset: { baseline: 0.9, rise: 0.7, faces: [{ end: 2, postScript: 'Inter-Regular' }] }
};
const text = (id: string, patch: Partial<TextGeometry> = {}): VectorShape => ({
  id, geometry: { ...written, ...patch }, matrix: [1, 0, 0, 1, 30, 40], fill: '#ff8000'
});
const box: VectorShape = { id: 'box', geometry: { kind: 'rect', width: 20, height: 10 }, matrix: [1, 0, 0, 1, 5, 5], fill: '#00ff00' };
const layer = (id: string, shapes: VectorShape[], patch: Partial<Layer> = {}): Layer => ({
  id, name: id, visible: true, opacity: 1, blend: 'normal', tiles: new Map([['0,0', solid(9)]]), shapes, ...patch
});
/** Every painted tile tells how many shapes it was painted with. */
const paint = (shapes: readonly VectorShape[]) => solid(shapes.length);
const read = async (data: TileData) => data as Uint8Array;

describe('text as type layers', () => {
  it('measures from the baseline and from where lines are aligned to, in stretches that look alike', () => {
    const shape = text('a', {
      text: 'one two', spans: [{ start: 4, end: 7, size: 20, fill: '#0000ff', underline: true }], tracking: 0.1,
      typeset: { baseline: 0.9, rise: 0.7, faces: [{ end: 4, postScript: 'Inter-Regular' }, { end: 7, postScript: 'Lora-Bold', slanted: true }] }
    });
    expect(toPsdText(shape)).toEqual({ text: {
      text: 'one two', align: 'right', transform: [1, 0, 0, 1, 70, 49], bounds: [-40, -9, 0, 3], ink: [-40, -10, -10, 0],
      runs: [
        { length: 4, font: 'Inter-Regular', size: 10, leading: 12, tracking: 0.1, color: [255, 128, 0], fauxBold: false, fauxItalic: false, underline: false, strikethrough: false },
        { length: 3, font: 'Lora-Bold', size: 20, leading: 24, tracking: 0.1, color: [0, 0, 255], fauxBold: false, fauxItalic: true, underline: true, strikethrough: false }
      ]
    } });
    expect(toPsdText(text('a', { wraps: true }))!.text).toMatchObject({ frame: [40, expect.closeTo(22)], transform: [1, 0, 0, 1, 30, expect.closeTo(42)] });
    expect(toPsdText({ ...shape, stroke: { color: '#000000', width: 3 } })!.stroke).toMatchObject({ kind: 'stroke', position: 'center', size: 3 });
  });

  it('leaves in the picture what Photoshop has no text for', () => {
    const { fill: _, ...hollow } = text('a');
    expect(toPsdText(hollow)).toBeUndefined();
    expect(toPsdText(text('a', { spans: [{ start: 0, end: 1, fill: null }] }))).toBeUndefined();
    const { typeset: __, ...older } = written;
    expect(toPsdText({ ...text('a'), geometry: older })).toBeUndefined();
    expect(toPsdText(box)).toBeUndefined();
    expect(toPsdText({ ...text('a'), soft: 3 })).toBeUndefined();
    expect(toPsdText(text('a', { line: { closed: false, nodes: [{ x: 0, y: 0 }, { x: 40, y: 0 }], at: 0 } }))).toBeUndefined();
  });

  it('gives every text a layer of its own, in a folder with the shapes between them', () => {
    const nodes: DocumentNode[] = [
      layer('paint', [], { shapes: undefined } as never), layer('one', [text('a')]),
      layer('many', [box, { ...box, id: 'box2' }, text('b'), { ...text('c'), stroke: { color: '#000000', width: 2 } }], { opacity: 0.5, blend: 'multiply' })
    ];
    const { nodes: separated, texts } = separateTexts(nodes, paint);
    expect(separated.map(({ id, parentId }) => [id, parentId])).toEqual([
      ['paint', undefined], ['one', undefined], ['many/0', 'many/texts'], ['many/1', 'many/texts'], ['many/2', 'many/texts'], ['many/texts', undefined]
    ]);
    expect([...texts.keys()]).toEqual(['one', 'many/1', 'many/2']);
    // The layer of one text keeps its pixels; those of the others are painted apart, without the line that is an effect.
    expect(separated[1]).toBe(nodes[1]);
    expect(separated.at(-1)).toMatchObject({ kind: 'group', name: 'many', opacity: 0.5, blend: 'multiply' });
    expect(separated.slice(2, 5).map((node) => 'tiles' in node && (node.tiles.get('0,0') as Uint8Array)[3])).toEqual([2, 1, 1]);
    expect(separated[4]).toMatchObject({ effects: [{ kind: 'stroke', size: 2 }], name: 'AA' });
  });

  it('keeps a layer whole that others are clipped to', () => {
    const nodes: DocumentNode[] = [layer('many', [text('a'), text('b')]), layer('clipped', [box], { clipping: true })];
    const { nodes: separated, texts } = separateTexts(nodes, paint);
    expect(separated).toEqual(nodes);
    expect(texts.size).toBe(0);
  });

  it('is saved with room for the line around it, which is an effect there', async () => {
    const outlined = { ...text('a'), stroke: { color: '#000000', width: 7 } };
    const { nodes, texts } = separateTexts([layer('one', [outlined])], paint);
    const file = await writePsdFile(nodes, read, undefined, false, undefined, { texts });
    const { nodes: opened, psdSource } = await readPsdFile(file, { width: 100, height: 100 });
    // The pixels fill one tile.
    expect(psdSource).toMatchObject({ width: 256 + 8, height: 256 + 8 });
    expect(opened.find(({ psd }) => psd?.text)).toMatchObject({ effects: [{ kind: 'stroke', size: 7 }] });
  });

  it('is saved as text that opens again, and moves with the canvas', async () => {
    const { nodes, texts } = separateTexts([layer('one', [text('a')]), layer('two', [text('b'), text('c')])], paint);
    const file = await writePsdFile(nodes, read, { left: 10, top: 20, width: 100, height: 60 }, false, undefined, { texts });
    const { nodes: opened } = await readPsdFile(file, { width: 100, height: 100 });
    const found = opened.flatMap(({ psd }) => (psd?.text ? [psd.text] : []));
    expect(found).toHaveLength(3);
    expect(found[0]).toEqual({ ...texts.get('one'), transform: [1, 0, 0, 1, 60, 29] });
  });
});

/** A tile whose every byte is `value`. */
function solid(value: number): Uint8Array {
  return new Uint8Array(TILE_BYTES).fill(value);
}
