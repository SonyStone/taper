# Taper

## Correctness

- Reproduce the failure when possible. Trace it to the first place the data or state breaks its contract. Fix it there and cover the original failure with a regression test.
- Use explicit state, format metadata and completion signals. Never substitute a heuristic for a missing contract. Avoid guessed thresholds, arbitrary delays, silent fallbacks and special cases for individual files or devices. If a required fact is missing, expose the missing input or report the unsupported case.
- Verify the result through the affected caller. Keep test assertions and tolerances tied to the intended behavior.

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

## PSD and ABR

`formats-sync.json` tracks files imported from `photoshop-formats`. Change those files upstream, commit there, then run `pnpm sync:formats --source <checkout> --ref <commit>` in Taper. Review the generated changes and run the same command with `--check`. Local edits to tracked copies block the next sync.
