import { readFile, writeFile } from 'node:fs/promises';
import { createAbr, degrees, initAbr, percent, pixels, writeAbr } from '../packages/abr-parser/wasm/dist/index.js';

// Generate the shared import fixture from geometry alone. The editor reads it with the independent JS parser.
await initAbr(await readFile(new URL('../packages/abr-parser/wasm/pkg/abr_codec_wasm_bg.wasm', import.meta.url)));
const document = createAbr([
  computed('Soft Round 40', 40, 0),
  computed('Hard Flat 40', 40, 100, 35),
  computed('Hard Round 35', 35, 100)
]);
await writeFile(new URL('../tests/fixtures/Basic_3.abr', import.meta.url), writeAbr(document));

function computed(name, diameter, hardness, roundness = 100) {
  return {
    name,
    tip: {
      kind: 'computed', diameter: pixels(diameter), hardness: percent(hardness),
      roundness: percent(roundness), angle: degrees(0), spacing: percent(10), spacingEnabled: true
    }
  };
}
