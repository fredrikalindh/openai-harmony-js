# Changelog

## Unreleased

- Fixed: encoding a long run of one character, such as 50,000 spaces, took seconds because the byte-pair merge was quadratic in the run's length. The merge now uses a heap, as tiktoken does for long pieces (upstream PRs #148 and #160), and runs in O(n log n); the tokens are unchanged.
- Fixed: `HarmonyStreamParser` took time that grew with everything streamed so far on each chunk, so a 100k-token reply streamed one character at a time took over a minute. It now inspects only the unread tail and keeps the latest text of each channel instead of searching earlier messages, and `encode` with `allowedSpecial: "all"` no longer rebuilds a set of every special token on each call. `bun run bench:stream` times that reply.
- Changed: encoding text is 1.7 to 2.2 times as fast, with the same tokens (more for long texts, where repeated words skip the merge). ASCII pieces are looked up as they are, other pieces are converted to UTF-8 without a `TextEncoder` call each, a piece that needs merging is merged once per call, and the merge reuses its working arrays. `bun run bench:encode` prints tokens per second on prose, code and multilingual text.
- Fixed: reading `StreamableParser.currentContent` decoded the whole message so far, so reading it after every token was quadratic: a 40k-token reply took 54 s. It now returns a running string, and the parser builds `stateData`'s `content_tokens` only when asked instead of re-encoding every token's text as it arrives, so each token costs under 1 µs at any length, down from about 3 µs. `bun run bench:tokens` measures this.
- Changed: importing the package no longer loads the vocabulary, so it takes about 20 ms and adds about 15 MB to a bare Node process, instead of about 360 ms and 110 MB. The vocabulary loads on the first call that encodes or decodes; special and stop tokens work without it. `bun run bench:import` measures this.
- Fixed: a header such as `<|channel|>final <|constrain|>json` with no recipient parses with content type `<|constrain|>json` and no recipient, instead of that text as the recipient (U10, upstream PR #144).
- Fixed: after an invalid UTF-8 sequence, the rest of the token's text arrives in the same `lastContentDelta` instead of being held back (U11, upstream PR #162).
- Fixed: an unknown token id inside a message reads as U+FFFD and the rest of the message is kept, instead of everything after it collapsing into one U+FFFD (U12).
- Changed: the package no longer ships `.js.map` and `.d.ts.map` files. They pointed at TypeScript sources that the package does not include, so debuggers and editors could not use them.
- Changed: `StreamableParser.process` throws `HarmonyError` `INVALID_TOKEN` for a value that is not a token id (a non-integer, a negative number, or 2^32 or more) and leaves the parser unchanged, as upstream rejects these, instead of reading it as U+FFFD (U13).
- Fixed: a tool schema nested more than 128 levels deep throws `HarmonyError` `SCHEMA_TOO_DEEP`, and one that contains itself throws `SCHEMA_CYCLE`, when a `ToolDescription` is made with it or `jsonSchemaToTypescript` renders it, instead of a `RangeError` from overflowing the stack (U15). 2.0.0 rendered schemas from 129 levels up to the stack limit, which upstream also rejects, and making a `ToolDescription` with a cyclic schema used to succeed.

## 2.0.0

A rebuild around upstream [openai/harmony](https://github.com/openai/harmony) `v0.0.8`: the package renders and parses the real `o200k_harmony` token ids, token for token as upstream does. Breaking for most code; the [migration guide](docs/migration-2.0.md) maps every 1.x API.

- Added: the `o200k_harmony` tokenizer (vendored, no dependencies), upstream's message model, renderer, `StreamableParser` and `parseMessagesFromCompletionTokens`.
- Changed: rendering and parsing work on token ids; messages are immutable classes with one channel; the text helpers keep text exactly as written; `HarmonyError` codes name upstream's failure cases; the package has an `exports` map.
- Removed: 1.x's string-token format (`renderConversation`, `parseTokens`, `createParser`), custom delimiters, and `tryParseTokens` (replaced by `tryParseConversationFromString`).
- Fixed: the upstream bugs listed under "Upstream parity" in the README, and the 1.x text helpers' stop-token leaks, trimming, joined segments and user-message detection.

## 1.0.0

The first release: a string-based Harmony renderer, parser and streaming helpers.
