import { writeArchive } from '@taperpaint/core/paintbrush/archive';
import { assetId, encodePng } from '@taperpaint/core/paintbrush/asset';

/** A `.paintbrush` archive with a brush whose tip is an image, a soft diamond, and the name of that image. Its marks are `spacing` of its size apart. */
export async function sampledBrushArchive(id: string, name: string, spacing = 0.14): Promise<{ readonly bytes: Uint8Array; readonly tipSha256: string }> {
  const width = 8;
  const height = 8;
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = Math.abs(x - 3.5);
      const dy = Math.abs(y - 3.5);
      const coverage = Math.max(0, 1 - (dx + dy) / 4.5);
      pixels[y * width + x] = Math.round(coverage * 255);
    }
  }

  const image = { width, height, pixels };
  const sha256 = await assetId(image);
  const file = `brushes/${id}.json`;
  const manifest = JSON.stringify({
    format: 'paintbrush',
    version: [1, 0],
    minReader: [1, 0],
    brushes: [{ file }]
  });
  const doc = JSON.stringify({
    id,
    name,
    resources: { tip: { format: 'r8', width, height, sha256 } },
    definition: {
      tool: 'brush',
      size: 24,
      tips: { tip: { kind: 'sampled', resource: 'tip', angleDeg: 0 } },
      sequence: { order: 'cycle', tips: ['tip'] },
      placement: { law: 'paint-distance-v1', spacing },
      transfer: { flow: 0.85, opacity: 1 },
      dynamics: []
    }
  });
  const png = encodePng(image);
  return {
    bytes: writeArchive(manifest, new Map([[file, doc]]), new Map([[`assets/${sha256}.png`, png]])),
    tipSha256: sha256
  };
}
