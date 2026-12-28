import { expect, it } from 'vitest';
import { createDocument, TILE_BYTES } from '../document';
import { paintedArea, pictureCamera } from './drawingPicture';

it('frames the paint that shows: visible layers, and within a frame that clips only what lies in it', () => {
  const doc = createDocument();
  const paint = (keys: string[]) =>
    doc.commit(keys.map((key) => ({ layerId: doc.activeId, key, before: undefined, after: new Uint8Array(TILE_BYTES).fill(9) })));
  expect(paintedArea(doc.nodes)).toBeUndefined();
  const loose = doc.activeId;
  paint(['0,0']);
  expect(paintedArea(doc.nodes)).toEqual({ left: 0, top: 0, width: 256, height: 256 });

  const frame = { left: 1000, top: 0, width: 100, height: 50, clips: true };
  doc.changeLayer({ type: 'add-frame', frame });
  paint(['3,0', '4,0', '40,40']);
  expect(paintedArea(doc.nodes)).toEqual({ left: 0, top: 0, width: 1100, height: 256 });
  doc.changeLayer({ type: 'update', id: loose, patch: { visible: false } });
  expect(paintedArea(doc.nodes)).toEqual({ left: 1000, top: 0, width: 100, height: 50 });
  // Nothing of the layer lies in the frame any more.
  doc.changeLayer({ type: 'update', id: doc.node(doc.activeId)!.parentId!, patch: { frame: { ...frame, top: -500 } } });
  expect(paintedArea(doc.nodes)).toBeUndefined();
});

it('fits the paint into the picture, and shows a small mark at life size', () => {
  const wide = pictureCamera({ left: 100, top: 0, width: 4000, height: 1000 }, { width: 400, height: 300 });
  expect(wide).toMatchObject({ x: 2100, y: 500, angle: 0 });
  expect(wide.zoom).toBeCloseTo(0.094);
  expect(pictureCamera({ left: 0, top: 0, width: 50, height: 50 }, { width: 400, height: 300 }).zoom).toBe(1);
});
