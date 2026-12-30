import { expect, it, vi } from 'vitest';
import { createSvgFiles } from './createSvgFiles';
import { readSvg } from './readSvg';

vi.mock('./readSvg', () => ({ readSvg: vi.fn() }));

const shape = (x: number) => ({ id: `${x}`, geometry: { kind: 'rect' as const, width: 10, height: 10 }, matrix: [1, 0, 0, 1, x, 0] as [number, number, number, number, number, number], fill: '#000000' });

function mount() {
  let inside: string | undefined;
  const runLayers = vi.fn(async () => ({ status: 'committed' as const }));
  const onIncomplete = vi.fn();
  const files = createSvgFiles({
    nodes: () => [], frame: () => undefined, inside: () => inside, center: () => ({ x: 100, y: 50 }), runLayers, onIncomplete, save: vi.fn(),
    readPictures: async () => ({ pictures: new Map(), masks: new Map() }), text: undefined as never
  });
  return { files, runLayers, onIncomplete, open: (name: string) => { inside = name; } };
}

const file = new File([''], 'Drawing.svg');
const read = (nodes: Awaited<ReturnType<typeof readSvg>>['nodes'], rest = {}) => ({ nodes, width: 40, height: 20, missing: [], pictured: [], cutLines: false, ...rest });

it('places a file in the middle of the view: one layer as such, more than a layer holds as several', async () => {
  const { files, runLayers, onIncomplete } = mount();
  vi.mocked(readSvg).mockResolvedValueOnce(read([{ kind: 'shapes', shapes: [shape(5)] }], { missing: ['movement', 'font Arial'], pictured: ['shadows'] }));
  await files.place(file, '1');
  expect(runLayers).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'shapes', name: 'Drawing', shapes: [expect.objectContaining({ matrix: [1, 0, 0, 1, 85, 40] })] }), '1');
  expect(onIncomplete).toHaveBeenLastCalledWith('Some of this SVG looks different, since Taper has no movement or font Arial. Pixels show what shapes cannot: shadows.');

  vi.mocked(readSvg).mockResolvedValueOnce(read([{ kind: 'shapes', shapes: [shape(5)] }], { cutLines: true }));
  await files.place(file, '1');
  expect(onIncomplete).toHaveBeenLastCalledWith('Lines that were cut are filled shapes now.');

  // Over the edges of the file there is a frame.
  vi.mocked(readSvg).mockResolvedValueOnce(read([{ kind: 'shapes', shapes: [shape(35)] }]));
  await files.place(file, '2');
  expect(runLayers).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'folder', frame: { left: 80, top: 40, width: 40, height: 20 } }), '2');

  vi.mocked(readSvg).mockResolvedValueOnce(read([{ kind: 'shapes', shapes: Array.from({ length: 5001 }, () => shape(1)) }]));
  await files.place(file, '3');
  const [[folder]] = runLayers.mock.calls.slice(-1) as unknown as [[{ through: boolean; layers: { shapes: unknown[] }[] }]];
  expect([folder.through, folder.layers.map(({ shapes }) => shapes.length)]).toEqual([true, [5000, 1]]);
});

it('puts nothing into another drawing than the one the file was brought to', async () => {
  const { files, runLayers, open } = mount();
  vi.mocked(readSvg).mockImplementationOnce(async () => {
    open('1 sheet');
    return read([{ kind: 'shapes', shapes: [shape(5)] }]);
  });
  await expect(files.place(file, '1')).rejects.toThrow('opened or closed while the file was read');
  expect(runLayers).not.toHaveBeenCalled();
});
