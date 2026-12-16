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
bun run parity:render  # validates parity/*.json and regenerates parity/README.md
bun run golden:record  # re-records test/golden/cases.jsonl from upstream Python (golden:check compares)
bun run check:ratchets # fails if a ratchet moved the wrong way versus origin/main (or a ref you pass)
```

CI runs all of the above on every pull request. Then, on Node 18, 20 and 22, it installs the packed tarball into an empty project, imports it by name and runs the tests.

## Parity ledger

`parity/` tracks every known difference from upstream as data. `test/parity-ledger.test.ts` validates it and checks that the generated README is current.

- `gaps.json`: one plain-English sentence per gap between upstream and this package, with evidence (`seen` when observed by running code, `code` when found by reading code only) and a status. An id starts with its area's letter: `A` API surface, `R` rendering, `X` parsing, `S` streaming, `T` special tokens, `C` roles and channels, `F` tool schemas, `E` errors.
- `divergences.json`: deliberate differences, either upstream bugs we fix (`U` ids, decision `fix`), upstream quirks we match on purpose (decision `match`), or JS-only features (`J` ids).
- `README.md`: generated from the JSON by `bun run parity:render`; never edit it by hand.

To close a gap, set its `status` to `closed` and list the tests that prove it as `test/<file>.test.ts > <it() or test() title>`, then run `bun run parity:render`. To implement a divergence, set its `status` to `implemented` with the tests that pin our behavior. Record a newly found gap under a new id as `open`.

## Golden cases from upstream

`test/golden/cases.jsonl` holds behavior recorded from upstream Python `openai_harmony` (version pinned in `scripts/golden/requirements.txt`). `scripts/golden/generate.py` runs upstream's own test suite at the matching tag, plus `scripts/golden/test_extra_cases.py`, with a pytest plugin (`golden_recorder.py`) that records every encoding call and every streaming-parser step. A case id is the test name, the method and a hash of the inputs, so adding a scenario never renames other cases. Never edit the recorded cases by hand.

- `test/golden.test.ts` replays every case through `test/golden/subject.ts`, which maps upstream's method names onto our API. Cases for methods the subject doesn't provide yet show as todo.
- When a slice implements a method, add its handler to `subject.ts` and its name to `test/golden/implemented-methods.json`; that list never shrinks.
- `test/golden/expected-failures.json` lists implemented cases that still differ from upstream, each with the open gap or divergence it waits on, written when you see the failure. A listed case that starts matching fails the run until you remove it. Cases tied to a `U` divergence stay listed for good, and the divergence's own tests pin our behavior.
- Where upstream raised, our code must throw a `HarmonyError` whose `code` equals the case's `error_kind` (the kinds are in `golden_recorder.py`).
- `test/golden-harness.test.ts` proves the runner catches planted regressions.
- To add a scenario, write it in `scripts/golden/test_extra_cases.py` and run `bun run golden:record`. Python 3.12 and `pip install -r scripts/golden/requirements.txt` are needed. Where the vocabulary host is blocked, set `TIKTOKEN_ENCODINGS_BASE` to a folder holding `o200k_base.tiktoken`.
- CI's `differential` job re-records the cases with upstream and fails on any difference. The PR gate itself needs no Python.

## Rules the guardrails enforce

- Tests are type-checked with the same strict settings as the source.
- No `any`, no non-null assertions (`!`) and no unused code; prefer `??` over `||` for defaults.
- `switch` statements over unions must list every case; use a `never` check in the `default` branch so a new variant fails to compile until handled.
- Imports go at the top of the module, type-only imports use `import type`.
- `no-console` in library code; scripts under `scripts/` may log.

## Ratchets

Ratchets only move one way. Raise a ratchet in the same pull request that earns it; never lower one to make CI pass.

- Coverage thresholds in `coverage-thresholds.json` only go up.
- Parity only improves: gaps and divergences are never deleted, and a closed gap or implemented divergence never goes back to open or planned. So the number of open gaps only shrinks, apart from newly recorded gaps.
- Golden cases are never deleted unless the pinned upstream tests change, implemented methods stay implemented, and `test/golden/expected-failures.json` only shrinks, apart from cases that are new or newly implemented.
- `scripts/check-ratchets.ts` checks these against the pull request's base commit, and fails if that base ref is missing rather than skipping the check.
- Lint warnings stay at zero (`--max-warnings 0`).
