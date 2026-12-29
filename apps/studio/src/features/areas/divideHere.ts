import { loadGeometry } from '@taperpaint/geometry';
import { divideLines, type AreaMap, type DividingLine } from './divideLines';

/** Finds the areas between lines, wherever that is done; see {@link divideLines}. */
export type Divide = (lines: readonly DividingLine[], gap: number) => Promise<AreaMap>;

/** Does it on this thread. What finds crossings is loaded with the first call. */
export async function divideHere(lines: readonly DividingLine[], gap: number): Promise<AreaMap> {
  return divideLines(lines, await loadGeometry(), gap);
}
