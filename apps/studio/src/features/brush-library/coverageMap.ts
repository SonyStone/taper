import type { BrushResource } from '@taperpaint/abr-paint/resources';

/** Reads coverage by digest for the ABR document resolver. */
export function coverageMap(images: readonly BrushResource[]) {
  return new Map(images.map((image) => [image.id, image]));
}
