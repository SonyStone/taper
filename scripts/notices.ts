import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';

/** Ship notices for assets, codecs and service worker code outside Vite's module license inventory. */
export function notices(): Plugin {
  return {
    name: 'taper-notices',
    apply: 'build',
    generateBundle() {
      const sections = files.map((path) => {
        const text = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
        return path + '\n\n' + text.trim();
      });
      this.emitFile({ type: 'asset', fileName: 'notices.txt', source: sections.join('\n\n') + '\n' });
    }
  };
}

const files = [
  'LICENSE',
  'NOTICE',
  'licenses/psd-rs/NOTICE',
  'licenses/wasm.txt',
  'licenses/chroma-js.txt',
  'packages/chroma/io/cmyk/LittleCMS-LICENSE.txt',
  'packages/paint-core/src/assets/sRGB.icc.LICENSE.txt',
  'apps/abr-viewer/src/assets/icons/LICENSE',
  'apps/abr-viewer/src/assets/icons/brush-tools/LICENSE',
  'licenses/lucide.txt',
  'licenses/phosphor.txt',
  'licenses/Apache-2.0.txt',
  'licenses/workbox.txt'
];
