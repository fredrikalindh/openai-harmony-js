# openai-harmony-js

TypeScript/JavaScript utilities for the GPT‑OSS Harmony format: renderers, parsers, tokenizers, and streaming helpers.

[OpenAI Harmony reference](https://github.com/openai/harmony)

[![npm version](https://img.shields.io/npm/v/openai-harmony-js.svg)](https://www.npmjs.com/package/openai-harmony-js)
[![node](https://img.shields.io/node/v/openai-harmony-js.svg)](https://www.npmjs.com/package/openai-harmony-js)
[![license](https://img.shields.io/npm/l/openai-harmony-js.svg)](LICENSE)

### Features

- Render conversations to `o200k_harmony` token ids, identical to upstream openai/harmony
- Parse completion token ids back into messages, in one call or token by token with `StreamableParser`
- Encode and decode text with the vendored `o200k_harmony` tokenizer, no extra dependencies
- Detect Harmony-formatted strings and extract "analysis", "final" and "commentary" text from them
- ESM-first, TypeScript types included, Node ≥ 18

### Installation

```bash
npm install openai-harmony-js
# or
yarn add openai-harmony-js
# or
pnpm add openai-harmony-js
# or
bun add openai-harmony-js
```

### Quick start

```ts
import {
  Conversation,
  HarmonyEncodingName,
  Message,
  Role,
  SystemContent,
  loadHarmonyEncoding,
} from "openai-harmony-js";

const enc = loadHarmonyEncoding(HarmonyEncodingName.HARMONY_GPT_OSS);
const conversation = Conversation.fromMessages([
  Message.fromRoleAndContent(Role.SYSTEM, SystemContent.new()),
  Message.fromRoleAndContent(Role.USER, "What is 2 + 2?"),
]);

// Token ids to send to the model.
const prompt = enc.renderConversationForCompletion(conversation, Role.ASSISTANT);

// The model's completion tokens, parsed back into messages.
const completion = enc.encode("<|channel|>final<|message|>4<|return|>", { allowedSpecial: "all" });
const messages = enc.parseMessagesFromCompletionTokens(completion, Role.ASSISTANT);
```

### Streaming completion tokens

`StreamableParser` consumes tokens one at a time, buffers UTF-8 split across tokens, and exposes the message in progress:

```ts
import { StreamableParser } from "openai-harmony-js";

const parser = new StreamableParser(enc, Role.ASSISTANT);
for (const token of completion) {
  parser.process(token);
  if (parser.lastContentDelta !== undefined) process.stdout.write(parser.lastContentDelta);
}
parser.processEos();
console.log(parser.messages, parser.currentChannel, parser.state);
```

Pass `{ strict: false }` to recover messages whose `<|message|>` token is missing.

### Completions that arrive as text

Some servers return decoded text rather than token ids. These helpers encode the text with its special tokens and read it with `StreamableParser` in non-strict mode, keeping whatever parsed before malformed text. `HarmonyStreamParser` feeds each chunk to one parser, so a chunk costs time in proportion to its own length. Text is returned as the model wrote it: no stop tokens, no trimming. Text that does not start with `<|start|>` is read as the continuation of an assistant turn.

```ts
import { extractFinalContent, extractReasoningContent } from "openai-harmony-js";

const reply =
  "<|channel|>analysis<|message|>User asks 2 + 2.<|end|>" +
  "<|start|>assistant<|channel|>final<|message|>2 + 2 = 4.<|return|>";
extractReasoningContent(reply); // "User asks 2 + 2."
extractFinalContent(reply); // "2 + 2 = 4." (falls back to commentary; non-Harmony text comes back unchanged)
```

`HarmonyStreamParser` takes text chunks and reports the latest message of each channel. A reply is complete when it ends a turn: with `<|return|>` or `<|call|>`, or with `<|end|>` after any message but an assistant's analysis or commentary.

```ts
import { HarmonyStreamParser } from "openai-harmony-js";

const stream = new HarmonyStreamParser();
stream.addContent("<|channel|>final<|message|>2 + 2"); // currentFinal "2 + 2", isComplete false
stream.addContent(" = 4.<|return|>"); // currentFinal "2 + 2 = 4.", isComplete true
```

`parseConversationFromString(text)` parses complete text into a `Conversation`, and `tryParseConversationFromString(text)` returns `{ ok: false, error }` instead of throwing.

### API reference (surface)

- `loadHarmonyEncoding(name)`: the `HarmonyGptOss` encoding, with `render`, `renderConversation`, `renderConversationForCompletion`, `renderConversationForTraining`, `parseMessagesFromCompletionTokens`, `encode`, `encodeOrdinary`, `decode`, `decodeUtf8`, `stopTokens` and `stopTokensForAssistantActions`
- `StreamableParser(encoding, role?, { strict? })`: `process`, `processEos`, `currentContent`, `currentRole`, `currentChannel`, `currentRecipient`, `currentContentType`, `lastContentDelta`, `messages`, `tokens`, `state` and `stateData`
- Message model: `Role`, `Author`, `TextContent`, `SystemContent`, `DeveloperContent`, `ToolDescription`, `ToolNamespaceConfig`, `ChannelConfig`, `Message`, `Conversation`
- Text helpers: `isHarmonyFormat`, `extractReasoningContent`, `extractFinalContent`, `extractCommentaryContent`, `HarmonyStreamParser`, `tokenizeCompletionString`, `parseConversationFromString` and `tryParseConversationFromString`
- Errors: `HarmonyError`, with a `code` such as `EXPECTED_START` or `HEADER_TRAILING_TOKENS`

### Upstream parity

<!-- parity:differences:start (generated by `bun run parity:render`; edit parity/divergences.json) -->

This package renders and parses token for token as upstream [openai/harmony](https://github.com/openai/harmony) `v0.0.8` does. The entries below are the exceptions, and two upstream quirks it matches on purpose. [parity/README.md](parity/README.md) has the full ledger, including JavaScript-only additions such as the string helpers.

Upstream bugs fixed here:

- **U01:** A tool's reply that names no recipient parses back as a tool message. Upstream renders such messages but raises "Unknown role" when parsing them.
- **U02:** A named author such as `user:bob` parses back into role `user` with name `bob`. Upstream raises "Unknown role".
- **U03:** An assistant message to recipient `all` ends with `<|end|>`. Upstream ends it with `<|call|>`, which makes it look like a tool call.
- **U05:** In non-strict mode, a message whose `<|message|>` token is missing is recovered even when no role was given. Upstream drops it silently.
- **U06:** In non-strict mode, a stream that ends inside a message header is recovered the same way. Upstream raises.
- **U09:** A system message read from upstream's JSON keeps its missing fields absent, so it renders as upstream's Rust core renders it. Upstream Python fills them with defaults.

Upstream quirks matched on purpose:

- **U04:** Rendering drops `analysis` messages only before the first `final` message, as upstream's code does, though upstream's docs describe dropping all earlier reasoning.
- **U07:** Tool parameter schemas render to upstream's exact TypeScript-like text, quirks included.

Platform differences:

- **U08:** The package is plain TypeScript with no runtime dependencies. Upstream's WebAssembly build is unpublished and does not compile.
- **L01:** A JavaScript number cannot tell `1.0` from `1`, so a whole-number schema default renders as `1` where upstream may render `1.0`.
- **L02:** JavaScript objects put integer-like keys first, so a schema property named `"10"` renders before the others.

<!-- parity:differences:end -->

### Requirements

- Node.js 18 or newer
- ESM only (use `import` syntax)

### License

MIT — see `LICENSE`.

### Acknowledgements

This project mirrors concepts from the Harmony format by OpenAI and aims for parity with the Python reference where practical.
