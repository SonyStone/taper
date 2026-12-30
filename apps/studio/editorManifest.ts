import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';
import type { PaintBuild } from './src/features/pwa/buildInfo';

/**
 * Writes `editor.json` into the production build: what the build is and each of its files with its hash. The Android
 * app compares it with its own to download a newer version whole, taking only the files that changed; see
 * `EditorVersions.kt`. The service worker's files are left out, as the app does without one.
 */
export function editorManifest(build: Pick<PaintBuild, 'revision' | 'builtAt'>): Plugin {
  return {
    name: 'taper-editor-manifest',
    apply: 'build',
    writeBundle: {
      order: 'post',
      sequential: true,
      handler({ dir }) {
        const files: EditorManifest['files'] = {};
        const names = readdirSync(dir!, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => join(entry.parentPath, entry.name).slice(dir!.length + 1).replaceAll('\\', '/'))
          .filter((name) => !/^(?:sw\.js|workbox-[^/]*\.js|manifest\.webmanifest|editor\.json)$/.test(name))
          .sort();
        for (const name of names) {
          const content = readFileSync(join(dir!, name));
          files[name] = { sha256: createHash('sha256').update(content).digest('hex'), size: content.length };
        }

        const manifest: EditorManifest = { format: 1, revision: build.revision, builtAt: build.builtAt, files };
        writeFileSync(join(dir!, 'editor.json'), JSON.stringify(manifest));
      }
    }
  };
}

/** Installed apps read this, so a change they would misread needs a new `format`, which they refuse. */
type EditorManifest = {
  format: 1;
  revision: PaintBuild['revision'];
  builtAt: PaintBuild['builtAt'];
  /** By path within the build. */
  files: Record<string, { sha256: string; size: number }>;
};
