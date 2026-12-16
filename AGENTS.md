# AGENTS.md

Guidance for agents and contributors working on `openai-harmony-js`.

## Direction

This package is being rewritten as 2.0.0 to mirror upstream [openai/harmony](https://github.com/openai/harmony) (Rust core and Python bindings, reference release `v0.0.8`). The 2.0.0 API works on integer token ids from the `o200k_harmony` vocabulary, which is vendored into this repository: do not add a tokenizer dependency. Custom delimiters go away; the string helpers (`extract*`, `isHarmonyFormat`, `HarmonyStreamParser`) stay, rebuilt on the real tokenizer and parser.

## Upstream is a reference, not a spec

- Anything the model sees (rendered prompts, tool schema text, special tokens and their ids) must match upstream byte for byte, including upstream quirks. Rendering with `auto_drop_analysis` follows upstream's code, not its docs.
- When upstream is wrong (for example a message it renders but cannot parse back), fix it here as a recorded divergence: a test that pins our behavior and a note that names the upstream behavior and why we differ. Never copy an upstream bug silently, and never diverge silently.
- Verify claims about upstream by running upstream Python `openai_harmony` (pinned version), not from memory.

## Commands

Bun is pinned through `packageManager` in `package.json`; the published package supports Node 18 and newer.

```bash
bun install --frozen-lockfile
bun run typecheck      # src, test and config files, strict
bun run lint           # type-aware ESLint, zero warnings allowed
bun run format:check
bun run test           # Vitest with coverage thresholds
bun run build          # emits dist/ from src/ only (tsconfig.build.json)
bun run check:ratchets # fails if coverage thresholds dropped versus origin/main (or a ref you pass)
```

CI runs all of the above on every pull request. Then, on Node 18, 20 and 22, it installs the packed tarball into an empty project, imports it by name and runs the tests.

## Rules the guardrails enforce

- Tests are type-checked with the same strict settings as the source.
- No `any`, no non-null assertions (`!`) and no unused code; prefer `??` over `||` for defaults.
- `switch` statements over unions must list every case; use a `never` check in the `default` branch so a new variant fails to compile until handled.
- Imports go at the top of the module, type-only imports use `import type`.
- `no-console` in library code; scripts under `scripts/` may log.

## Ratchets

Ratchets only move one way. Raise a ratchet in the same pull request that earns it; never lower one to make CI pass.

- Coverage thresholds in `coverage-thresholds.json` only go up (checked by `scripts/check-ratchets.mjs`, which fails if the base ref is missing rather than skipping the check).
- Lint warnings stay at zero (`--max-warnings 0`).
