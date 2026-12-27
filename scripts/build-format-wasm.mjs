import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

/** Build the three release modules from tracked sources without modifying the codec checkout. */
export function buildFormatWasm(source, commit, output) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'taper-wasm-')));
  try {
    const crates = ['psd-rs', 'abr-rs', 'psd-wasm', 'abr-wasm'];
    const paths = crates.flatMap((name) => ['src', 'Cargo.toml', 'Cargo.lock'].map((file) => name + '/' + file));
    const archive = execFileSync('git', ['-C', source, 'archive', commit, '--', ...paths], {
      maxBuffer: 64 * 1024 ** 2
    });
    execFileSync('tar', ['-xf', '-', '-C', root], { input: archive });

    const version = execFileSync('wasm-bindgen', ['--version'], { encoding: 'utf8' }).trim();
    if (version !== 'wasm-bindgen 0.2.100') {
      throw new Error('Expected wasm-bindgen 0.2.100, got ' + version);
    }

    const legacy = useOriginalProfile(root);
    build('abr-wasm', 'abr_codec_wasm', 'packages/abr-parser/wasm/pkg');
    build('psd-wasm', 'psd_codec_wasm', 'packages/psd/wasm');
    enableGeneratedGray(root);
    build('psd-wasm', 'psd_viewer_wasm', 'packages/psd/wasm-viewer', true);

    function build(crate, name, destination, viewer = false) {
      const cwd = join(root, crate);
      const env = {
        ...process.env,
        CARGO_TARGET_DIR: join(root, 'target'),
        CARGO_ENCODED_RUSTFLAGS: [
          '--remap-path-prefix=' + homedir() + '=/build/home',
          '--remap-path-prefix=' + root + '=/build/formats'
        ].join('\x1f')
      };
      const target = 'wasm32-unknown-unknown';
      execFileSync(
        'cargo',
        ['+1.92.0', 'build', '--locked', '--release', '--target', target, ...(viewer ? ['--features', 'viewer'] : [])],
        { cwd, env, stdio: 'inherit' }
      );
      const artifact = join(env.CARGO_TARGET_DIR, target, 'release', crate.split('-')[0] + '_codec_wasm.wasm');
      execFileSync('wasm-bindgen', ['--target', 'web', '--out-dir', root, '--out-name', name, artifact], { cwd });
      for (const suffix of ['.js', '.d.ts', '_bg.wasm', '_bg.wasm.d.ts']) {
        const file = name + suffix;
        const bytes = readFileSync(join(root, file));
        if (
          bytes.includes(legacy) ||
          [homedir(), root, '/Users/', '/private/var/folders/'].some((path) => bytes.includes(path))
        ) {
          throw new Error('Private build path or unapproved profile in ' + file);
        }
        if (suffix === '_bg.wasm' && !WebAssembly.validate(bytes)) {
          throw new Error('Invalid module ' + file);
        }
        const data =
          crate === 'abr-wasm' && suffix === '.d.ts'
            ? '/// <reference lib="esnext.disposable" />\n' + bytes.toString()
            : bytes;
        output.set(destination + '/' + file, data);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Recognize the input-only profile by digest. Use the unchanged HP profile for preview generation. */
function useOriginalProfile(root) {
  const path = join(root, 'psd-rs/src/data/canonical-srgb.icc');
  const legacy = readFileSync(path);
  const profile = readFileSync(new URL('../packages/paint-core/src/assets/sRGB.icc', import.meta.url));
  const digest = createHash('sha256').update(legacy).digest('hex');
  if (
    digest !== '3f6d674174f3804eb0dabdac90ae17486e898c5063a66f861c116ea033da8301' ||
    createHash('sha256').update(profile).digest('hex') !==
      '2b3aa1645779a9e634744faf9b01e9102b0c9b88fd6deced7934df86b949af7e'
  ) {
    throw new Error('Review the sRGB profiles before updating the codecs');
  }

  replace(
    root,
    'editor/source_host.rs',
    'profile.data.as_slice() == include_bytes!("../data/canonical-srgb.icc")',
    'crate::sha256::hex(&crate::sha256::digest(&profile.data)) == "' + digest + '"'
  );
  replace(
    root,
    'composite/cached_stroke.rs',
    'psd.resources.get(1039).map(|resource| resource.data.as_slice()) != Some(include_bytes!("../data/canonical-srgb.icc").as_slice())',
    'psd.resources.get(1039).is_none_or(|resource| crate::sha256::hex(&crate::sha256::digest(&resource.data)) != "' +
      digest +
      '")'
  );
  writeFileSync(path, profile);
  return legacy;
}

/** Mirror the upstream viewer-only profile admission in build-generated-gray-viewer.py. */
function enableGeneratedGray(root) {
  const original = '36e45d8233e46507c30d93d594d3a1310cc9438cd5bb2b86ffea8a52e5dd9d18';
  const generated = 'f45efa5dcc28302290d20e00e54867b150a9f58761ba33edaa2d0da07850f5c8';
  replace(root, 'cms/ace.rs', '| "' + original + '"', '| "' + original + '" | "' + generated + '"');
  replace(
    root,
    'cms/ace.rs',
    'source_sha256.starts_with("36e45d"),',
    'source_sha256 == "' + original + '" || source_sha256 == "' + generated + '",'
  );
}

function replace(root, file, from, to) {
  const path = join(root, 'psd-rs/src', file);
  const text = readFileSync(path, 'utf8');
  if (text.split(from).length !== 2) {
    throw new Error('Review upstream codec changes in ' + file);
  }
  writeFileSync(path, text.replace(from, to));
}
