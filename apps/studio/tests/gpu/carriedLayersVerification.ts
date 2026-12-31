import type { Camera, Point } from '@taperpaint/core/camera';
import { carriedNodes, carriedPlanes } from '@taperpaint/core/carriedLayers';
import type { DocumentEditContext } from '@taperpaint/core/composition/documentEdit';
import { createDocument, type DocumentNode } from '@taperpaint/core/document';
import type { LayerEffect } from '@taperpaint/core/layerEffects';
import { coverageReader, packMaskTile } from '@taperpaint/core/layerMask';
import { emptySelection } from '@taperpaint/core/selectionMask';
import { createEffectCoverage } from '@taperpaint/core/testing/effectCoverage';
import { unpackTile, type TileData } from '@taperpaint/core/tilePixels';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { redrawnTiles } from '@taperpaint/core/vectorTiles';
import { transformEdit } from '../../src/features/transform';
import { apart, largest, open, paint, side } from './panReuseVerification';

/**
 * Carries whole layers without lifting their pixels: wherever they go, the view must look as if the drawing had them
 * there, with masks that go along and masks that stay, clipped to others and others to them, in a frame, as shapes, with
 * effects and in a folder that has some. They must go with the first frame, also where pages of them are not in yet. What the transform makes of the drawing at the end is what it is held against.
 */
export async function verifyCarriedLayers(report: (message: string) => void) {
  const failures: string[] = [];
  for (const camera of [
    { x: 300, y: 260, zoom: 1, angle: 0, mirrored: false },
    { x: 300, y: 260, zoom: 1.7, angle: 0, mirrored: false },
    { x: 300, y: 260, zoom: 0.5, angle: Math.PI / 6, mirrored: true }
  ] satisfies Camera[]) {
    const { doc, ids } = drawing();
    const groups = { ...Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, [id]])), 'All of them': Object.values(ids) };
    for (const [name, carried] of Object.entries(groups)) {
      const view = await open();
      const fresh = await open();
      try {
        const coverage = await covered(doc.nodes);
        doc.setEffectCoverage(coverage);
        await view.settle(doc.layers, camera);
        const before = view.presented();
        const planes = carriedPlanes(doc.nodes, coverage, carriedNodes(doc.nodes, carried));
        // Whole pixels of the smaller pages that the view may show, which others are another average of the same paint.
        const last = carried.includes(ids[far]!) && carried.length === 1 ? { x: -480, y: -40 } : { x: 48, y: -40 };
        view.renderer.setCarried({ ...planes, by: last });
        await view.render(doc.layers, camera);
        const first = view.presented();
        await view.settle(doc.layers, camera);
        const stood = view.presented();
        for (const by of [{ x: 0, y: 0 }, { x: 8, y: -16 }, { x: 120, y: 64 }, last]) {
          view.renderer.setCarried({ ...planes, by });
          await view.settle(doc.layers, camera);
        }

        const shown = view.presented();
        const share = apart(first, shown) / apart(before, shown);
        const moved = await put(doc, carried, last);
        moved.setEffectCoverage(await covered(moved.nodes));
        await fresh.settle(moved.layers, camera);
        const difference = beyond(shown, fresh.presented());
        // Pages of them that come in while they are in the hand, in one view for what it did not show yet and in another for all.
        const cold = await open();
        cold.renderer.setCarried({ ...planes, by: last });
        await cold.settle(doc.layers, camera);
        const late = Math.max(largest(shown, stood), largest(shown, cold.presented()));
        cold.destroy();
        const went = largest(shown, before);
        view.renderer.setCarried(undefined);
        await view.settle(doc.layers, camera);
        const back = largest(view.presented(), before);
        const message = `${name} at zoom ${camera.zoom}: ${(difference * 100).toFixed(2)}% beyond 2 levels from the drawing that has it there, ${late} from views that load meanwhile, ${went} from where it was, ${back} once it is back; the first frame is ${(share * 100).toFixed(0)}% off`;
        report(message);
        // What masks and effects cover is drawn tile by tile, and the seams lie elsewhere once the drawing has it there.
        if (difference > 0.002 || late > 1 || went < 20 || back > 1 || share > 0.5) {
          failures.push(message);
        }
      } finally {
        view.destroy();
        fresh.destroy();
      }
    }
  }

  failures.push(...(await hurried(report)));
  if (failures.length) {
    throw new Error(failures.join('\n'));
  }
}

/** Steps whose frames take too long are drawn coarsely, as those of lifted pixels are, until the layers rest. */
async function hurried(report: (message: string) => void): Promise<string[]> {
  const camera: Camera = { x: 300, y: 260, zoom: 1, angle: 0, mirrored: false };
  const { doc, ids } = drawing();
  const view = await open();
  try {
    const planes = carriedPlanes(doc.nodes, doc.effectCoverage, carriedNodes(doc.nodes, [ids['A base']!]));
    await view.settle(doc.layers, camera);
    const before = view.presented();
    view.renderer.setCarried({ ...planes, by: { x: 24, y: -16 } });
    await view.render(doc.layers, camera, false, 'moving');
    const sharp = view.blended();
    // The first of them draws all of the coarse view.
    view.renderer.setCarried({ ...planes, by: { x: 40, y: -32 } });
    await view.render(doc.layers, camera, false, 'hurry');
    view.renderer.setCarried({ ...planes, by: { x: 48, y: -40 } });
    const drawn = await view.render(doc.layers, camera, false, 'hurry');
    const [coarse, inFull, step] = [view.stats().widePixels, view.blended(), view.presented()];
    await view.settle(doc.layers, camera);
    const off = apart(step, view.presented()) / apart(before, view.presented());
    const message = `A step in a hurry blends ${((coarse / sharp) * 100).toFixed(0)}% of a sharp one, and is ${(off * 100).toFixed(0)}% off`;
    report(message);
    return !coarse || coarse > sharp * 0.5 || inFull || drawn.settled || off > 0.5 ? [message] : [];
  } finally {
    view.destroy();
  }
}

/** The drawing once the transform has put `layers` that far from their place. */
async function put(doc: ReturnType<typeof createDocument>, layers: readonly string[], by: Point) {
  const moved = drawing().doc;
  const load = (tile: TileData) => tile as Uint8Array;
  let state: unknown;
  const unused = () => { throw new Error('Nothing is lifted to carry whole layers.'); };
  const context: DocumentEditContext = {
    nodes: moved.nodes, layers: moved.layers, active: undefined, linearBlending: false, selection: emptySelection, history: [], revision: 0,
    readTile: async (tile) => unpackTile(tile), readCoverage: coverageReader(load), stageTile: async (pixels) => pixels,
    state: { get: () => state, set: (value) => { state = value; } },
    floating: { show: unused, move: unused, clear: async () => {} },
    carried: { show: () => {}, move: () => () => false, clear: async () => {} },
    preview: { show: unused, showShapes: unused, clear: () => {} }
  };
  if (moved.nodes.some(({ id }, index) => id !== doc.nodes[index]!.id)) {
    throw new Error('The two drawings are not the same.');
  }

  await transformEdit.run(context, transformEdit.command({ phase: 'begin', layers: [...layers] }).command);
  await transformEdit.run(context, transformEdit.command({ phase: 'update', interpolation: 'smooth', matrix: [1, 0, by.x, 0, 1, by.y, 0, 0, 1] }).command);
  const { changes, content } = await transformEdit.run(context, transformEdit.command({ phase: 'end' }).command);
  moved.commit(changes, undefined, content);
  return moved;
}

/** The share of the values of two images that are more than 2 levels apart. */
function beyond(a: ArrayLike<number>, b: ArrayLike<number>) {
  let far = 0;
  for (let index = 0; index < a.length; index++) {
    far += Number(Math.abs(a[index]! - b[index]!) > 2);
  }

  return far / a.length;
}

async function covered(nodes: readonly DocumentNode[]) {
  return (await createEffectCoverage(async (tile) => tile as Uint8Array).update(nodes, false)).coverage;
}

/** The same drawing each time, with what is carried in it by name. */
function drawing() {
  let made = 0;
  const doc = createDocument({ allocateId: () => `node-${++made}` });
  const ids: Record<string, string> = {};
  const around = (cx: number, cy: number, radius: number) => (x: number, y: number) => (Math.hypot(x - cx, y - cy) < radius ? 200 + ((x + y) % 40) : 0);
  const add = (name: string | undefined, color: [number, number, number], alpha: (x: number, y: number) => number, parentId: string | null = null, tile = '1,1') => {
    doc.changeLayer({ type: 'add', place: { parentId, side: 'above' } });
    const id = doc.activeId;
    paint(doc, id, color, alpha, [tile]);
    if (name) {
      ids[name] = id;
    }

    return id;
  };
  const mask = (id: string, linked: boolean) => {
    doc.changeLayer({ type: 'add-mask', id });
    const { mask } = doc.nodes.find((node) => node.id === id)!;
    const coverage = Uint8Array.from({ length: 256 * 256 }, (_, index) => ((index % 256) + (index >> 8)) % 256);
    doc.commit([{ layerId: mask!.id, key: '1,1', before: undefined, after: packMaskTile(coverage) }]);
    doc.changeLayer({ type: 'update-mask', id, patch: { linked } });
  };

  paint(doc, doc.activeId, [250, 240, 220], (x) => 255 - (x >> 2), ['0,0', '1,0', '0,1', '1,1']);
  mask(add('A masked layer', [30, 120, 200], around(60, 60, 50)), true);
  mask(add('A layer whose mask stays', [200, 60, 40], around(110, 50, 40)), false);
  add('A base', [40, 160, 80], around(50, 120, 45));
  doc.changeLayer({ type: 'update', id: add(undefined, [240, 240, 30], (x, y) => (x + y) % 200), patch: { clipping: true } });
  add(undefined, [90, 90, 200], around(80, 90, 50));
  doc.changeLayer({ type: 'update', id: add('A clipped layer', [250, 120, 200], (x) => (x > 20 ? 220 : 0)), patch: { clipping: true } });

  const shapes: VectorShape[] = [
    { id: 'round', geometry: { kind: 'ellipse', width: 60, height: 40 }, matrix: [1, 0, 0, 1, 330, 310], fill: '#d02040', stroke: { color: '#102030', width: 5 } }
  ];
  doc.changeLayer({ type: 'add', place: { parentId: null, side: 'above' } });
  ids.Shapes = doc.activeId;
  doc.commit(
    [...redrawnTiles([], shapes)].map(([key, draw]) => ({ layerId: ids.Shapes!, key, before: undefined, after: draw() })),
    undefined, { layerId: ids.Shapes, shapes }
  );

  doc.changeLayer({ type: 'update', id: add('A layer with a shadow', [20, 90, 90], around(25, 60, 22)), patch: { effects: [shadow] } });
  doc.changeLayer({ type: 'add-group' });
  const folder = doc.activeId;
  ids['A folder with a shadow'] = folder;
  add(undefined, [200, 200, 220], around(90, 90, 24), folder);
  mask(add(undefined, [60, 20, 90], around(100, 70, 18), folder), true);
  doc.changeLayer({ type: 'update', id: folder, patch: { effects: [shadow], opacity: 0.8 } });

  doc.changeLayer({ type: 'add-frame', frame: { left: 270, top: 230, width: 130, height: 110, clips: true } });
  add('A layer in a frame', [230, 130, 20], around(60, 40, 40), doc.nodes.at(-1)!.id);
  doc.changeLayer({ type: 'update', id: add(far, [90, 30, 30], around(25, 60, 22), null, '3,1'), patch: { effects: [shadow] } });
  return { doc, ids };
}

const far = 'A layer from beyond the view';

const shadow: LayerEffect = {
  kind: 'dropShadow', blend: 'multiply', opacity: 0.7, color: [120, 0, 60], angle: -60, globalLight: false,
  distance: 9, spread: 10, size: 10, noise: 0, smoothContour: false, knockedOut: true
};
