import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseTrueType } from './trueType';
import type { Typefaces } from './typefaces';

/** The fonts from their files, for tests, which have no server to load them from. */
export function readTypefaces(): Typefaces {
  const face = (name: string) => parseTrueType(new Uint8Array(readFileSync(join(import.meta.dirname, 'fonts', `${name}.ttf`))));
  return {
    sans: { regular: face('Inter-Regular'), bold: face('Inter-Bold') },
    serif: { regular: face('BoardSerif-Regular'), bold: face('BoardSerif-Bold') },
    mono: { regular: face('BoardMono-Regular'), bold: face('BoardMono-Bold') }
  };
}
