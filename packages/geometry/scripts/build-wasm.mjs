import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const wasm = join(root, 'wasm/geometry.wasm');

/**
 * Builds `wasm/geometry.wasm` from `rust` and records what it was made from, so that a test can tell without Rust whether
 * the two belong together. Needs Rust 1.92.0 with the wasm32-unknown-unknown target.
 */
function build() {
  const target = realpathSync(mkdtempSync(join(tmpdir(), 'taper-geometry-')));
  try {
    execFileSync('cargo', ['+1.92.0', 'build', '--locked', '--release', '--lib', '--target', 'wasm32-unknown-unknown'], {
      cwd: join(root, 'rust'), stdio: 'inherit',
      env: {
        ...process.env, CARGO_TARGET_DIR: target,
        CARGO_ENCODED_RUSTFLAGS: [`--remap-path-prefix=${homedir()}=/build/user`, `--remap-path-prefix=${root}=/build/geometry/`].join('\x1f')
      }
    });
    const bytes = readFileSync(join(target, 'wasm32-unknown-unknown/release/taper_geometry.wasm'));
    if ([homedir(), '/Users/', '/home/', tmpdir()].some((path) => bytes.includes(path))) {
      throw new Error('The module has a path of this machine in it.');
    }

    writeFileSync(wasm, bytes);
    writeFileSync(join(root, 'wasm/manifest.sha256'), manifest());
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
}

/** The hashes of the module and of everything it is built from. */
export function manifest() {
  const sources = readdirSync(join(root, 'rust'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /^(?:Cargo\.(?:toml|lock)|.*\.rs)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name)).filter((path) => !relative(join(root, 'rust'), path).startsWith('target'));
  return [wasm, ...sources].map((path) => relative(root, path).replaceAll('\\', '/')).sort()
    .map((path) => `${createHash('sha256').update(readFileSync(join(root, path))).digest('hex')}  ${path}\n`).join('');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  build();
}
