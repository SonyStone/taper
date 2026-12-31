# Taper

## Correctness

- Reproduce the failure when possible. Trace it to the first place the data or state breaks its contract. Fix it there and cover the original failure with a regression test.
- Use explicit state, format metadata and completion signals. Never substitute a heuristic for a missing contract. Avoid guessed thresholds, arbitrary delays, silent fallbacks and special cases for individual files or devices. If a required fact is missing, expose the missing input or report the unsupported case.
- Verify the result through the affected caller. Keep test assertions and tolerances tied to the intended behavior.

## Checks

Run the checks an occasion asks for. Add `--list` to see them first.

- `pnpm verify change` after an edit: types and unit tests of the changed packages, and the browser tests of their topics. Commit once it passes. Compared with the last commit.
- `pnpm verify merge` before a branch goes into `main`: all types and unit tests, the core browser tests, the board, live drawing and the production build. The GPU verifications run when the branch can change rendering.
- `pnpm verify release` before a release or when asked: everything, with the fuzzers, long sessions and developer tools.

`pnpm verify:on` runs the same on another machine: `TAPER_VERIFY_HOST=user@host pnpm verify:on change`. The board check and the GPU verifications are tuned to macOS and Apple graphics, so run them on a Mac.

After changing rendering, also run its GPU verification by name: `pnpm --filter @taperpaint/studio test:browser layer-masks`. Do not edit files while browser tests run: the dev server reloads the page under them.

- Begin a browser test with `// Covers: ` and the features it covers, by their folders in `apps/studio/src/features`. Give other new code its topic in `apps/studio/scripts/verify-topics.mjs`. A browser test that searches at random, takes minutes or covers developer tools belongs to the `extended` project of `playwright.config.ts`.
- Test behavior a user or caller relies on. Find a layer by its exact name, and count what the test is about: folders and frames are nodes too.
- Prefer a unit test. Add a browser test for what needs the page, and a GPU verification for what needs the device.
- A check must fail when what it guards breaks. Do not add measurements that assert nothing; guard speed through a cause that can be counted, such as tiles drawn.

## Code

- Put the public API and main flow first. Order helpers by first use.
- Keep types near the values and functions they describe.
- Derive types from existing APIs with `Parameters<>` or `ReturnType<>` where that keeps the contract clear.
- Export local declarations where they are defined.
- Use concise JSDoc for public contracts, including defaults, side effects and failure modes that types cannot express.
- Keep behavior in code, tests and JSDoc. Keep plans, specifications and handoffs out of the repository.
- Justify abstractions with concrete callers. Remove unnecessary indirection while preserving public contracts, including those used only by external consumers.

## Package boundaries

Keep the drawing engine and reusable packages independent of Studio. Compose features in the app and consume packages through their public exports. A brush preview should work without loading the editor.

## Adding features

Say everything about a feature in its own folder, and keep one line for it in the list that the rest reads. Do not name it in shared code.

- What the shape tool does: `defineShapeMode`, listed in `features/shape-modes`. One that is chosen in the bar has its kind in `shapeKinds`.
- Commands: next to their controller with `defineOperatorsOf`, whose family `features/operators/paintOperators.ts` lists. A host without the controller, such as a test or the catalogue of parts, needs no stand-in.
- Bars over the canvas: a component that takes its controller and `dispatch`, not a callback for each command. `StageBars` places them.
- What the user is told: a `NoticeFamily` in the feature's folder, with what holds now (`now`) or what to say after a command (`after`), listed in `features/session/sessionNotices.ts`. Report an error to `session.host.errors` with its source, and clear that source once it works again. No toast, timer or alert of its own.
- What a shape can have: `vectorShapeSchema`, and an example of it in `packages/paint-core/tests/fixtures/shapeProperties.ts`. The checks over that list say which writer, painter or operation loses it. Take the paint of another shape as a whole: with `placedPaint` for an outline that runs as the lines of that shape do, and with `paintOf` for one that is made anew of its area.
- What a saved drawing holds that older builds do not know: a named entry of `drawingParts` in `packages/paint-core/src/drawingFormat.ts`. Do not raise a format version.

## PSD and ABR

`formats-sync.json` tracks files imported from `photoshop-formats`. Change those files upstream, commit there, then run `pnpm sync:formats --source <checkout> --ref <commit>` in Taper. Review the generated changes and run the same command with `--check`. Local edits to tracked copies block the next sync.
