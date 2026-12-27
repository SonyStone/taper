import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildFormatWasm } from './build-format-wasm.mjs';

/** Import only runtime sources, bindings and notices from a committed photoshop-formats revision. */
function syncFormats() {
  const { values } = parseArgs({ options: {
    source: { type: 'string' }, ref: { type: 'string', default: 'HEAD' }, check: { type: 'boolean' }
  } });
  const root = fileURLToPath(new URL('../', import.meta.url));
  const source = resolve(values.source ?? process.env.PHOTOSHOP_FORMATS ?? resolve(root, '../photoshop-formats'));
  const git = (...args) => execFileSync('git', ['-C', source, ...args], { maxBuffer: 32 * 1024 ** 2 });
  const commit = git('rev-parse', '--verify', '--end-of-options', values.ref + '^{commit}').toString().trim();
  const record = resolve(root, 'formats-sync.json');
  const notices = readFileSync(resolve(root, 'licenses/wasm.txt'), 'utf8');
  if (!notices.split('\n')[0].endsWith(commit)) {
    throw new Error('Review the Rust dependencies and update licenses/wasm.txt for ' + commit);
  }
  const last = existsSync(record) ? JSON.parse(readFileSync(record, 'utf8')) : {};
  const previous = last.files ?? {};
  const recipe = hash(readFileSync(new URL('./build-format-wasm.mjs', import.meta.url)));
  const paths = git('ls-tree', '-r', '--name-only', commit, '--', 'packages', 'psd-rs').toString().trim().split('\n');
  const output = new Map();

  for (const path of paths) {
    const target = destination(path);
    if (target) {
      output.set(target, adapt(path, git('show', commit + ':' + path)));
    }
  }

  for (const required of ['packages/abr-parser/package.json', 'packages/abr-brush/package.json',
    'packages/abr-paint/package.json', 'packages/psd/package.json', 'licenses/psd-rs/NOTICE']) {
    if (!output.has(required)) {
      throw new Error('Missing upstream file for ' + required);
    }
  }

  for (const path of new Set([...Object.keys(previous), ...output.keys()])) {
    const local = resolve(root, path);
    if (destination(path) !== path && !['licenses/psd-rs/NOTICE', 'licenses/psd-rs/PhotoCraft-LICENSE-MIT'].includes(path)) {
      throw new Error('Unexpected managed path ' + path);
    }
    if (existsSync(local) ? hash(readFileSync(local)) !== previous[path] : previous[path]) {
      throw new Error('Local change in ' + path + '. Update photoshop-formats first.');
    }
  }

  // A regular check verifies the pinned recipe and all local file hashes without installing Rust.
  if (values.check) {
    if (commit !== last.commit || recipe !== last.wasmRecipe) {
      throw new Error('Run pnpm sync:formats for the updated revision or build recipe');
    }
    for (const path of output.keys()) {
      if (/^packages\/(abr-parser\/wasm\/pkg|psd\/wasm(-viewer)?)\//.test(path)) {
        output.set(path, readFileSync(resolve(root, path)));
      }
    }
  } else {
    buildFormatWasm(source, commit, output);
  }
  updateChecksums(output);

  const files = Object.fromEntries([...output].map(([path, data]) => [path, hash(data)]));
  const manifest = JSON.stringify({ repository: 'photoshop-formats', commit, wasmRecipe: recipe, files }, null, 2) + '\n';
  if (values.check) {
    if (!existsSync(record) || readFileSync(record, 'utf8') !== manifest) {
      throw new Error('Outdated format packages');
    }
    return;
  }

  for (const [path, data] of output) {
    const local = resolve(root, path);
    mkdirSync(dirname(local), { recursive: true });
    writeFileSync(local, data);
  }
  for (const path of Object.keys(previous)) {
    if (!output.has(path)) {
      unlinkSync(resolve(root, path));
    }
  }
  writeFileSync(record, manifest);
}

/** Keep test archives, examples, and upstream build tooling outside the distribution. */
function destination(path) {
  if (/^psd-rs\/(NOTICE|PhotoCraft-LICENSE-MIT)$/.test(path)) {
    return 'licenses/' + path;
  }
  if (!/^packages\/(abr-parser|abr-brush|abr-paint|psd)\//.test(path) || path.includes('..')) {
    return;
  }
  if (/\/(package|tsconfig)\.json$/.test(path) ||
      (/\/src\/[\w./-]+\.ts$/.test(path) && !path.endsWith('.test.ts')) ||
      /\/wasm(-viewer)?\/[\w./-]+\.(wasm|js|ts|sha256|json)$/.test(path) ||
      /^packages\/abr-parser\/tests\/reference\/(abr-parser|abr-writer|binary-reader|binary-writer|descriptor-keys|descriptor-parser|descriptor-serializer|sample-reader|sample-references|types)\.ts$/.test(path) ||
      /^packages\/abr-brush\/tests\/(abrFixture|adobeBrushes)\.ts$/.test(path)) {
    return path;
  }
}

/** Use Taper workspace names without editing the upstream checkout. */
function adapt(path, data) {
  if (!path.endsWith('/package.json') && !path.endsWith('.ts')) {
    return data;
  }
  const text = data.toString().replaceAll('@app-game/', '@taperpaint/');
  if (!path.endsWith('/package.json')) {
    return text;
  }
  const pkg = JSON.parse(text);
  pkg.scripts = { typecheck: 'tsc --noEmit' };
  for (const name of Object.keys(pkg.devDependencies ?? {})) {
    const reference = pkg.name === '@taperpaint/abr-parser' && ['uuid', 'zod'].includes(name);
    if (!reference && !['typescript', '@types/node', '@webgpu/types'].includes(name)) {
      delete pkg.devDependencies[name];
    }
  }
  pkg.devDependencies['@types/node'] = 'catalog:';
  return JSON.stringify(pkg, null, 2) + '\n';
}

function updateChecksums(output) {
  const checksums = (directory) => [...output.keys()]
    .filter((path) => path.startsWith(directory + '/') && !path.startsWith(directory + '/manifest.'))
    .sort()
    .map((path) => [path.slice(directory.length + 1), hash(output.get(path))]);
  for (const directory of ['packages/psd/wasm', 'packages/psd/wasm-viewer']) {
    const entries = checksums(directory).map(([file, digest]) => digest + '  ' + file);
    output.set(directory + '/manifest.sha256', entries.join('\n') + '\n');
  }
  const abr = 'packages/abr-parser/wasm';
  output.set(abr + '/manifest.json', JSON.stringify(Object.fromEntries(checksums(abr)), null, 2) + '\n');
}

function hash(data) {
  return createHash('sha256').update(data).digest('hex');
}

syncFormats();
