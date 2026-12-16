# Changelog

## Unreleased

- Fixed: encoding a long run of one character, such as 50,000 spaces, took seconds because the byte-pair merge was quadratic in the run's length. The merge now uses a heap, as tiktoken does for long pieces (upstream PRs #148 and #160), and runs in O(n log n); the tokens are unchanged.

## 2.0.0

A rebuild around upstream [openai/harmony](https://github.com/openai/harmony) `v0.0.8`: the package renders and parses the real `o200k_harmony` token ids, token for token as upstream does. Breaking for most code; the [migration guide](docs/migration-2.0.md) maps every 1.x API.

- Added: the `o200k_harmony` tokenizer (vendored, no dependencies), upstream's message model, renderer, `StreamableParser` and `parseMessagesFromCompletionTokens`.
- Changed: rendering and parsing work on token ids; messages are immutable classes with one channel; the text helpers keep text exactly as written; `HarmonyError` codes name upstream's failure cases; the package has an `exports` map.
- Removed: 1.x's string-token format (`renderConversation`, `parseTokens`, `createParser`), custom delimiters, and `tryParseTokens` (replaced by `tryParseConversationFromString`).
- Fixed: the upstream bugs listed under "Upstream parity" in the README, and the 1.x text helpers' stop-token leaks, trimming, joined segments and user-message detection.

## 1.0.0

The first release: a string-based Harmony renderer, parser and streaming helpers.
