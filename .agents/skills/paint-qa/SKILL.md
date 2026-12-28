---
name: paint-qa
description: Verify changes in the running Taper editor. Use for Studio UI and interaction bugs, pen input and brush latency, layer or mask edits, undo, persistence, and WebGPU rendering regressions.
---

# Taper editor checks

## Reproduce and isolate

1. Use the current checkout's Paint DevTools MCP. If the configured server points elsewhere, start `node apps/studio/scripts/paint-devtools-mcp.mjs` from the repository root over stdio. If several servers match, pass the intended Vite origin as `url` to `paint_launch`.
2. Use `paint_launch` for fresh browser storage. Pass its `sessionId` to editor calls. Drawing and loading autosave, and benchmarks replace redo history. Use disposable documents. An automatically started Vite server has file watching disabled. After edits close your launches and relaunch, or use the URL printed by `pnpm dev` for live updates.
3. Reproduce the issue before editing when possible. Save the input and a screenshot, pixel sample or timing baseline appropriate to the failure.
4. Exercise the changed behavior and an adjacent interaction. Use `paint_wait_settled` before pixel reads and reloads. By default it waits for both rendering and persistence. Inspect `paint_trace` for page, input, worker and WebGPU errors. During hangs request `breadcrumbsOnly`. Always call `paint_close` with your own `launchId`, including after failures.

## Choose checks by behavior

- **UI** — Operate visible controls with Playwright. Inspect full-page screenshots at desktop and tablet sizes with relevant overlays open. Check clipping, hit targets, focus, dismissal and the next action. `paint_screenshot` captures drawing pixels only. Diagnose layering with `paint_ui_state` and `paint_ui_hit_test`.
- **Layers, masks and saves** — Compare the composition and affected pixels before and after the edit. With `paint_document_hash`, check that undo restores the original and redo restores the edit. Wait for the checkpoint, reload, then verify pixels and camera. Use `lego-vertical-slice.spec.ts` for masks and history.
- **Rendering** — Check both worker and main-thread paths. Compare the committed result with the visible canvas. Run the affected GPU verification by name, such as `pnpm --filter @taperpaint/studio test:browser layer-masks`. Inspect any changed image before accepting a new reference.
- **Pen and brushes** — Replay the same input before and after the change. Use a full recording for interactions involving palm contacts, focus, modifiers or tool changes. A pen contact alone omits those events.

## Replay and measure a stroke

1. List takes with `paint_pen_library`, then pass a returned `recordingId` to inspect complete contacts. Indices start at 1. Prefer a dense stroke with raw and coalesced samples for timing. Keep local takes under `apps/studio/recordings` private and unchanged. They may be shared across worktrees.
2. Select the preset and size, confirm them with `paint_state`, and use a transparent drawing for geometry checks. For a portable smoke test pass `{"source":{"recordingId":"fixture:pen-mask","index":1}}` to `paint_pen_replay`. For reversals or hatching, give `paint_pen_generate` a dense contact and reuse the returned `source` across runs.
3. For performance, run `paint_brush_benchmark` on the same starting document. Match the input hash, brush settings, camera, canvas size, device pixel ratio, execution mode and device. Compare per-run p95 and maximum input age, frame cost and over-budget counts. Input age ends at GPU completion notification. Use known budgets for `maxInputP95Ms` and `maxFrameP95Ms`, otherwise compare to baseline. Repeat noisy runs. Report physical tablet and desktop results separately.
4. Check `passed` and the failures list. Check `identicalHashes` for repeatability across runs of the same benchmark. Compare the two benchmarks' `capture.path` files with `paint_stroke_compare` using `expectedPath` and `actualPath`. Save the baseline outside directories cleared by tests. Inspect the diff PNG for lost ink, gaps, shifts and width changes. Scanlines combine all marks they cross. For randomized brushes inspect variation across repeated runs.

## Confirm the fix

From the repository root, preview coverage with `pnpm verify change --list`, which compares with the last commit. If the selection is empty or misses the scenario, choose the relevant test directly. Run `pnpm --filter @taperpaint/studio test:e2e <spec>`, for example `devtools-mcp.spec.ts -g 'MCP pen tools'`. Inspect failure artifacts, repeat the original scenario, and report the environment, measured results and any unverified paths.
