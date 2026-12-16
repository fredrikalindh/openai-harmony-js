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

### Extracting reasoning/final text from streams

GPT‑OSS models often stream Harmony strings that contain channels like `analysis`, `final`, and `commentary`. Use these helpers to extract text safely at any time:

```ts
import { extractReasoningContent, extractFinalContent } from "openai-harmony-js";

const streamed = "...<|channel|>analysis<|message|>thinking...<|end|>...";
const analysis = extractReasoningContent(streamed); // "thinking..."
const final = extractFinalContent(streamed); // prefers `final`, falls back to `commentary`
```

### Incremental string parser (1.x)

Use `HarmonyStreamParser` to accumulate partial chunks and get incremental snapshots (current analysis/final/commentary, last channel, and completeness):

```ts
import { HarmonyStreamParser } from "openai-harmony-js";

const stream = new HarmonyStreamParser();

// In your streaming loop, call addContent with the latest chunk
const result1 = stream.addContent("<|start|>assistant<|channel|>analysis<|message|>plan");
// result1.currentAnalysis === "plan" (partial)

const result2 = stream.addContent(" more<|end|>");
// result2.currentAnalysis === "plan more"
// result2.isComplete indicates whether <|start|> and <|end|> counts match

// Access the full buffer if needed
const full = stream.getBuffer();
```

### API reference (surface)

- `loadHarmonyEncoding(name)`: the `HarmonyGptOss` encoding, with `render`, `renderConversation`, `renderConversationForCompletion`, `renderConversationForTraining`, `parseMessagesFromCompletionTokens`, `encode`, `encodeOrdinary`, `decode`, `decodeUtf8`, `stopTokens` and `stopTokensForAssistantActions`
- `StreamableParser(encoding, role?, { strict? })`: `process`, `processEos`, `currentContent`, `currentRole`, `currentChannel`, `currentRecipient`, `currentContentType`, `lastContentDelta`, `messages`, `tokens`, `state` and `stateData`
- Message model: `Role`, `Author`, `TextContent`, `SystemContent`, `DeveloperContent`, `ToolDescription`, `ToolNamespaceConfig`, `ChannelConfig`, `Message`, `Conversation`
- String helpers: `isHarmonyFormat(input)`, `extractReasoningContent(input)`, `extractFinalContent(input)`, `extractCommentaryContent(input)` and `HarmonyStreamParser`
- Errors: `HarmonyError`, with a `code` such as `EXPECTED_START` or `HEADER_TRAILING_TOKENS`

### Requirements

- Node.js 18 or newer
- ESM only (use `import` syntax)

### License

MIT — see `LICENSE`.

### Acknowledgements

This project mirrors concepts from the Harmony format by OpenAI and aims for parity with the Python reference where practical.
