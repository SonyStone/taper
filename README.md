# Taper

An infinite canvas for drawing and painting with a pressure-sensitive pen. Taper runs in a WebGPU browser and saves drawings locally. Use **File → Save drawing** to keep a portable `.paint` file.

## Run locally

Use Node 22.14 or newer and pnpm 10.32.1. Run from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open the localhost URL printed by Vite. The editor works without a server account, Rust toolchain or sibling checkout.

| Command | Result |
| --- | --- |
| `pnpm build` | Production PWA in `apps/studio/dist` |
| `pnpm build:all` | Studio and a minimal brush preview |
| `pnpm typecheck` | TypeScript checks across the workspace |
| `pnpm test` | Workspace tests |
| `pnpm build:smoke` | Build and import synthetic brushes in system Chrome |
| `pnpm build:android` | Debug APK with the bundled editor, using JDK 17 and Android SDK 35 |

## Workspaces

- [Studio](apps/studio/README.md) hosts the editor, PWA, test harnesses and pen recording tools.
- [Core](packages/paint-core/README.md) provides the drawing runtime. [Brush preview](packages/brush-preview/README.md) embeds it independently of Studio. Run `pnpm --filter @taperpaint/brush-preview-demo dev` to try it.
- [Live](packages/paint-live/README.md) runs an optional Bun relay for shared drawing sessions.
- [Android](apps/android/README.md) hosts the built editor in a WebView.

Workspace packages are private and their APIs are experimental. The PSD and ABR runtimes include prebuilt WASM. Maintainers update them from a committed photoshop-formats checkout with `pnpm sync:formats --source /path/to/photoshop-formats --ref <commit>`. The importer builds from a temporary source snapshot using Rust 1.92.0 with the wasm32-unknown-unknown target and wasm-bindgen-cli 0.2.100. It records the revision, build recipe and file hashes in `formats-sync.json`. Use `pnpm sync:formats --check` to verify the committed files without recompiling. Normal installs and builds need none of these tools.

`packages/geometry` is Rust in this repository, with the module built from it beside it. After a change of `packages/geometry/rust`, run `pnpm --filter @taperpaint/geometry build:wasm` with Rust 1.92.0 and its wasm32-unknown-unknown target; a test fails while the two do not belong together. When its dependencies change, bring `licenses/geometry-wasm.txt` up to date.

Tests use generated [computed](scripts/create-test-brushes.mjs) and [sampled](scripts/create-sampled-brush.ts) brush packs and licensed [PSD samples](tests/fixtures/psd/NOTICE). Additional compatibility tests require local samples. Set `ABR_FIXTURE_DIRECTORY` to check a directory of brush packs. Set `TAPER_ADOBE_TESTS=1` to enable the core benchmark tests that download and cache the Adobe Megapack.

The [PSD export tests](packages/paint-core/src/psdFile.research.test.ts) generate 66 small documents in memory and compare their layers and linear composites with Photoshop 26.0.0. Run `TAPER_PSD_EXPORT_DIR="$PWD/.tmp/psds" pnpm --filter @taperpaint/core exec vitest run src/psdFile.research.test.ts` to keep the documents. Use a fresh output directory each time. The historical research archive is optional and separate.

## License

Original Taper code is available under [MIT](LICENSE). See [third-party notices](NOTICE) for dependencies, assets and format codecs. Web distributions include `notices.txt` and `dependencies.txt`.
