import { notices } from '../../scripts/notices';
import UnoCSS from '@unocss/vite';
import { fileURLToPath } from 'node:url';
import typegpu from 'unplugin-typegpu/vite';
import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';

export default defineConfig({
  plugins: [
    notices(),
    solid(),
    typegpu(),
    UnoCSS({ configFile: fileURLToPath(new URL('../../uno.config.ts', import.meta.url)) })
  ],
  // Discover the lazy preview worker's dependencies before a brush opens, or Vite reloads the page mid-stroke.
  optimizeDeps: { entries: ['index.html', '../../packages/paint-core/src/preview/preview.worker.ts'] },
  build: { license: { fileName: 'dependencies.txt' } },
  worker: { format: 'es', plugins: () => [typegpu()] },
  server: { host: '0.0.0.0' }
});
