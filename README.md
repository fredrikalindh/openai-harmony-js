# openai-harmony-js

The [Harmony](https://github.com/openai/harmony) response format of OpenAI's gpt-oss models, in TypeScript: render conversations to token ids, parse completions back into messages, stream them token by token, and read completions that arrive as text.

It mirrors upstream [openai/harmony](https://github.com/openai/harmony) (the Rust library behind the Python `openai_harmony` package) and produces the same token ids, with the `o200k_harmony` vocabulary built in and no runtime dependencies.

[![npm version](https://img.shields.io/npm/v/openai-harmony-js.svg)](https://www.npmjs.com/package/openai-harmony-js)
[![node](https://img.shields.io/node/v/openai-harmony-js.svg)](https://www.npmjs.com/package/openai-harmony-js)
[![license](https://img.shields.io/npm/l/openai-harmony-js.svg)](LICENSE)

Upgrading from 1.x? See the [migration guide](https://github.com/fredrikalindh/openai-harmony-js/blob/main/docs/migration-2.0.md).

### Installation

```bash
npm install openai-harmony-js
```

The package is ESM only and needs Node 18 or later.

### Quick start

Render a conversation into the prompt tokens for the model, then parse the model's completion tokens back into messages.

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
  Message.fromRoleAndContent(
    Role.SYSTEM,
    SystemContent.new().withConversationStartDate("2025-06-28"),
  ),
  Message.fromRoleAndContent(Role.USER, "What is 2 + 2?"),
]);
const prompt = enc.renderConversationForCompletion(conversation, Role.ASSISTANT);
console.log(prompt.length, "tokens");
console.log(enc.decodeUtf8(prompt));

// What the model sends back, as token ids.
const completion = enc.encode(
  "<|channel|>analysis<|message|>Simple arithmetic.<|end|>" +
    "<|start|>assistant<|channel|>final<|message|>2 + 2 = 4.<|return|>",
  { allowedSpecial: "all" },
);
for (const message of enc.parseMessagesFromCompletionTokens(completion, Role.ASSISTANT)) {
  console.log(
    message.channel,
    "->",
    message.content[0]?.type === "text" ? message.content[0].text : "",
  );
}
```

```text
75 tokens
<|start|>system<|message|>You are ChatGPT, a large language model trained by OpenAI.
Knowledge cutoff: 2024-06
Current date: 2025-06-28

Reasoning: medium

# Valid channels: analysis, commentary, final. Channel must be included for every message.<|end|><|start|>user<|message|>What is 2 + 2?<|end|><|start|>assistant
analysis -> Simple arithmetic.
final -> 2 + 2 = 4.
```

### Tools

Function tools go in a developer message. A tool call is an assistant message to a recipient, and the tool's result is a message authored by the tool.

```ts
import {
  Author,
  Conversation,
  DeveloperContent,
  HarmonyEncodingName,
  Message,
  Role,
  SystemContent,
  ToolDescription,
  loadHarmonyEncoding,
} from "openai-harmony-js";

const enc = loadHarmonyEncoding(HarmonyEncodingName.HARMONY_GPT_OSS);

const getWeather = ToolDescription.new("get_weather", "Gets the current weather.", {
  type: "object",
  properties: { location: { type: "string", description: "City name." } },
  required: ["location"],
});
const developer = DeveloperContent.new()
  .withInstructions("Answer briefly.")
  .withFunctionTools([getWeather]);
const call = Message.fromRoleAndContent(Role.ASSISTANT, '{"location": "Tokyo"}')
  .withChannel("commentary")
  .withRecipient("functions.get_weather")
  .withContentType("<|constrain|>json");
const result = Message.fromAuthorAndContent(
  Author.new(Role.TOOL, "functions.get_weather"),
  '{"temp_c": 20}',
)
  .withChannel("commentary")
  .withRecipient("assistant");

const conversation = Conversation.fromMessages([
  Message.fromRoleAndContent(
    Role.SYSTEM,
    SystemContent.new().withConversationStartDate("2025-06-28"),
  ),
  Message.fromRoleAndContent(Role.DEVELOPER, developer),
  Message.fromRoleAndContent(Role.USER, "Weather in Tokyo?"),
  call,
  result,
]);
const text = enc.decodeUtf8(enc.renderConversationForCompletion(conversation, Role.ASSISTANT));
console.log(text.slice(text.indexOf("<|start|>developer")));
```

```text
<|start|>developer<|message|># Instructions

Answer briefly.

# Tools

## functions

namespace functions {

// Gets the current weather.
type get_weather = (_: {
// City name.
location: string,
}) => any;

} // namespace functions<|end|><|start|>user<|message|>Weather in Tokyo?<|end|><|start|>assistant to=functions.get_weather<|channel|>commentary <|constrain|>json<|message|>{"location": "Tokyo"}<|call|><|start|>functions.get_weather to=assistant<|channel|>commentary<|message|>{"temp_c": 20}<|end|><|start|>assistant
```

When the model calls a tool, its completion ends with `<|call|>` (sampling stops at the tokens in `enc.stopTokensForAssistantActions()`), and the parsed message names the tool as its recipient.

```ts
import { HarmonyEncodingName, Role, loadHarmonyEncoding } from "openai-harmony-js";

const enc = loadHarmonyEncoding(HarmonyEncodingName.HARMONY_GPT_OSS);
const completion = enc.encode(
  '<|channel|>commentary to=functions.get_weather <|constrain|>json<|message|>{"location": "Tokyo"}<|call|>',
  { allowedSpecial: "all" },
);
console.log(enc.stopTokensForAssistantActions().includes(completion[completion.length - 1] ?? -1));

for (const message of enc.parseMessagesFromCompletionTokens(completion, Role.ASSISTANT)) {
  const args = message.content[0]?.type === "text" ? message.content[0].text : "";
  if (message.recipient?.startsWith("functions.")) {
    console.log(message.recipient, message.contentType, JSON.parse(args));
  }
}
```

```text
true
functions.get_weather <|constrain|>json { location: 'Tokyo' }
```

### System options and training data

`SystemContent` carries the reasoning effort, dates, built-in tool presets and channels. `renderConversationForTraining` ends a final assistant message with `<|return|>`, as training data does.

```ts
import {
  Conversation,
  HarmonyEncodingName,
  Message,
  ReasoningEffort,
  Role,
  SystemContent,
  loadHarmonyEncoding,
} from "openai-harmony-js";

const enc = loadHarmonyEncoding(HarmonyEncodingName.HARMONY_GPT_OSS);
const system = SystemContent.new().withReasoningEffort(ReasoningEffort.HIGH).withBrowserTool();
const conversation = Conversation.fromMessages([
  Message.fromRoleAndContent(Role.SYSTEM, system),
  Message.fromRoleAndContent(Role.USER, "Hi"),
  Message.fromRoleAndContent(Role.ASSISTANT, "Hello!").withChannel("final"),
]);
const text = enc.decodeUtf8(enc.renderConversationForTraining(conversation));
console.log(
  text.split("\n").filter((line) => line.startsWith("Reasoning") || line.startsWith("## ")),
);
console.log(text.slice(text.lastIndexOf("<|start|>")));
```

```text
[ 'Reasoning: high', '## browser' ]
<|start|>assistant<|channel|>final<|message|>Hello!<|return|>
```

### Streaming completion tokens

`StreamableParser` reads tokens one at a time. It holds back a character split across tokens until it is whole, and tells you which channel the text belongs to.

```ts
import {
  HarmonyEncodingName,
  Role,
  StreamableParser,
  loadHarmonyEncoding,
} from "openai-harmony-js";

const enc = loadHarmonyEncoding(HarmonyEncodingName.HARMONY_GPT_OSS);
const tokens = enc.encode("<|channel|>final<|message|>Tokyo 🦜 20 °C<|return|>", {
  allowedSpecial: "all",
});

const parser = new StreamableParser(enc, Role.ASSISTANT);
const deltas: string[] = [];
for (const token of tokens) {
  parser.process(token);
  if (parser.lastContentDelta !== undefined) deltas.push(parser.lastContentDelta);
}
parser.processEos();
console.log(JSON.stringify(deltas));
console.log(
  parser.messages.map((m) => `${m.channel}: ${JSON.stringify(m.toDict().content)}`).join("\n"),
);
```

```text
["Tokyo"," ","🦜"," ","20"," °","C"]
final: [{"type":"text","text":"Tokyo 🦜 20 °C"}]
```

Pass `{ strict: false }` to recover a message whose `<|message|>` token is missing.

### Completions that arrive as text

Some servers return decoded text rather than token ids. These helpers encode the text with its special tokens and read it with `StreamableParser` in non-strict mode, keeping whatever parsed before malformed text. Text that does not start with `<|start|>` is read as the continuation of an assistant turn. Returned text is exactly what the model wrote, without stop tokens or trimming.

```ts
import {
  HarmonyStreamParser,
  extractFinalContent,
  extractReasoningContent,
  isHarmonyFormat,
} from "openai-harmony-js";

const reply =
  "<|channel|>analysis<|message|>User asks 2 + 2.<|end|>" +
  "<|start|>assistant<|channel|>final<|message|>    indented = 4\n<|return|>";
console.log(isHarmonyFormat(reply));
console.log(JSON.stringify(extractReasoningContent(reply)));
console.log(JSON.stringify(extractFinalContent(reply)));
console.log(extractFinalContent("not Harmony at all"));

// Chunks as a server might send them, split inside special tokens.
const stream = new HarmonyStreamParser();
for (const chunk of ["<|channel|>final<|mes", "sage|>2 + 2", " = 4.<|ret", "urn|>"]) {
  const state = stream.addContent(chunk);
  console.log(JSON.stringify(state.currentFinal), state.isComplete);
}
```

```text
true
"User asks 2 + 2."
"    indented = 4\n"
not Harmony at all
"" false
"2 + 2" false
"2 + 2 = 4." false
"2 + 2 = 4." true
```

`HarmonyStreamParser` feeds each chunk to one parser, so a chunk costs time in proportion to its own length. A reply is complete when it ends a turn: with `<|return|>` or `<|call|>`, or with `<|end|>` after any message but an assistant's analysis or commentary.

### Errors

Every failure is a `HarmonyError` with a `code`, such as `EXPECTED_START`, `HEADER_TRAILING_TOKENS` or `DISALLOWED_SPECIAL_TOKEN`.

```ts
import {
  HarmonyEncodingName,
  HarmonyError,
  loadHarmonyEncoding,
  parseConversationFromString,
  tryParseConversationFromString,
} from "openai-harmony-js";

const enc = loadHarmonyEncoding(HarmonyEncodingName.HARMONY_GPT_OSS);
try {
  enc.encode("hi <|start|>");
} catch (error) {
  if (error instanceof HarmonyError) console.log(error.code);
}

const parsed = tryParseConversationFromString("<|start|>user<|message|>hi<|end|>trailing text");
console.log(parsed.ok ? "parsed" : parsed.error.code);
console.log(
  parseConversationFromString("<|start|>user<|message|>hi<|end|>").messages.length,
  "message",
);
```

```text
DISALLOWED_SPECIAL_TOKEN
EXPECTED_START
1 message
```

### JSON

`Conversation` and `Message` read and write the same JSON as upstream Python's `to_dict()` and `to_json()`.

```ts
import { Conversation, Message, Role } from "openai-harmony-js";

const conversation = Conversation.fromMessages([
  Message.fromRoleAndContent(Role.USER, "Hi"),
  Message.fromRoleAndContent(Role.ASSISTANT, "Hello!").withChannel("final"),
]);
const json = JSON.stringify(conversation);
console.log(json);
console.log(Conversation.fromJson(json).messages.length === 2);
```

```text
{"messages":[{"role":"user","name":null,"content":[{"type":"text","text":"Hi"}]},{"role":"assistant","name":null,"content":[{"type":"text","text":"Hello!"}],"channel":"final"}]}
true
```

### API reference

- `loadHarmonyEncoding(name)` and `HarmonyEncodingName`: the `HarmonyGptOss` encoding, with `name` and `tokenizerName`.
  - Rendering: `render`, `renderConversation`, `renderConversationForCompletion`, `renderConversationForTraining`.
  - Parsing: `parseMessagesFromCompletionTokens`.
  - Tokens: `encode`, `encodeOrdinary`, `decode`, `decodeUtf8`, `decodeBytes`, `isSpecialToken`, `specialTokens`, `stopTokens`, `stopTokensForAssistantActions`.
  - Limits: `nCtx`, `maxMessageTokens`, `maxActionLength`.
- `jsonSchemaToTypescript(schema, indent)`: the TypeScript-like text tool parameters render to. It and `ToolDescription` throw `SCHEMA_TOO_DEEP` for a schema nested more than 128 levels and `SCHEMA_CYCLE` for one that contains itself.
- `StreamableParser(encoding, role?, { strict? })`: `process`, `processEos`, `currentContent`, `currentRole`, `currentChannel`, `currentRecipient`, `currentContentType`, `lastContentDelta`, `messages`, `tokens`, `state` (a `StreamState`) and `stateData`.
- Message model: `Role`, `AllRoles`, `Author`, `TextContent`, `SystemContent`, `DeveloperContent`, `ReasoningEffort`, `ChannelConfig`, `ToolDescription`, `ToolNamespaceConfig`, `Message`, `Conversation`.
- Text helpers: `isHarmonyFormat`, `extractReasoningContent`, `extractFinalContent`, `extractCommentaryContent`, `HarmonyStreamParser`, `tokenizeCompletionString`, `parseConversationFromString`, `tryParseConversationFromString`.
- Errors: `HarmonyError`, with a `code`.
- Types: `Content`, `JsonValue`, `JsonObject`, `MessageFields`, `SystemContentFields`, `DeveloperContentFields`, `ToolNamespaces`, `EncodeOptions`, `RenderOptions`, `RenderConversationConfig`, `ParseOptions`, `StreamStateData`, `StreamParseResult`, `ParseResult`, `HarmonyEncoding`.

Names follow upstream Python's in camelCase: `render_conversation_for_completion` is `renderConversationForCompletion`.

### Where parsing intentionally differs from upstream

These four parsing behaviors are deliberate and are recorded in [parity/divergences.json](parity/divergences.json), with the tests that pin them. Rendering, and so everything the model sees, is unchanged.

- **U10:** `<|channel|>final <|constrain|>json` with no recipient parses with content type `<|constrain|>json` and no recipient. Upstream reads `<|constrain|>json` as the recipient, so a structured final answer looks like a tool call (upstream PR #144).
- **U11:** After an invalid UTF-8 sequence, the rest of that token's text arrives in the same `lastContentDelta`. Upstream holds it back, so text built from deltas can miss text the finished message has (upstream PR #162).
- **U12:** An unknown token id inside a message reads as U+FFFD, and the text after it still arrives. Upstream turns the unknown id and everything after it in the message into one U+FFFD.
- **U13:** `StreamableParser.process` rejects a value that is not a token id (a non-integer, a negative number, or 2^32 or more) with `HarmonyError` `INVALID_TOKEN` and changes nothing. This matches upstream, which rejects the same values; only the error type differs (upstream's Python binding raises `TypeError` or `OverflowError`). 2.0.0 accepted them silently.

### Tool schemas from untrusted sources

Tool schemas often come from untrusted sources such as MCP servers.

- **U15:** A schema nested more than 128 levels deep throws `HarmonyError` `SCHEMA_TOO_DEEP` when a `ToolDescription` is made with it, and one that contains itself throws `SCHEMA_CYCLE`. 2.0.0 rendered schemas from 129 levels up to the stack limit, which upstream rejects, and overflowed the stack beyond that.
- **U16:** Schemas render byte for byte as upstream, so their strings are not escaped: a quote or line break in an enum value, default, example, key, title or description reaches the developer prompt as written and can add lines to it. Check strings from untrusted schemas before rendering them.

### Upstream parity

<!-- parity:differences:start (generated by `bun run parity:render`; edit parity/divergences.json) -->

This package renders and parses token for token as upstream [openai/harmony](https://github.com/openai/harmony) `v0.0.8` does. The entries below are the exceptions, and the upstream quirks it matches on purpose. [parity/README.md](parity/README.md) has the full ledger, including JavaScript-only additions such as the string helpers.

Upstream bugs fixed here:

- **U01:** A tool's reply that names no recipient parses back as a tool message. Upstream renders such messages but raises "Unknown role" when parsing them.
- **U02:** A named author such as `user:bob` parses back into role `user` with name `bob`. Upstream raises "Unknown role".
- **U03:** An assistant message to recipient `all` ends with `<|end|>`. Upstream ends it with `<|call|>`, which makes it look like a tool call.
- **U05:** In non-strict mode, a message whose `<|message|>` token is missing is recovered even when no role was given. Upstream drops it silently.
- **U06:** In non-strict mode, a stream that ends inside a message header is recovered the same way. Upstream raises.
- **U09:** A system message read from upstream's JSON keeps its missing fields absent, so it renders as upstream's Rust core renders it. Upstream Python fills them with defaults.
- **U10:** A header with a `<|constrain|>` content type and no recipient, such as `final <|constrain|>json`, parses with that content type and no recipient. Upstream reads the content type as the recipient.
- **U11:** After an invalid UTF-8 sequence, the rest of that token's text arrives in the same `lastContentDelta`. Upstream holds it back, so text built from deltas can miss text the finished message has.
- **U12:** An unknown token id inside a message reads as U+FFFD, and the text after it still arrives. Upstream turns the unknown id and everything after it in the message into one U+FFFD.
- **U15:** A tool schema nested more than 128 levels deep throws HarmonyError `SCHEMA_TOO_DEEP` when the tool is made, and one that contains itself throws `SCHEMA_CYCLE`. Upstream's limit depends on where the schema sits in the message, and a very deep schema raises Python's RecursionError.

Upstream quirks matched on purpose:

- **U04:** Rendering drops `analysis` messages only before the first `final` message, as upstream's code does, though upstream's docs describe dropping all earlier reasoning.
- **U07:** Tool parameter schemas render to upstream's exact TypeScript-like text, quirks included.
- **U13:** A value that is not a token id, such as -1, 1.5 or 2^32, throws `INVALID_TOKEN` and leaves the parser unchanged, as upstream rejects it. 2.0.0 accepted these values silently and read them as U+FFFD.
- **U16:** Tool schema strings render as written, as upstream renders them: enum values, defaults, examples, property keys, `type` names, titles and descriptions are not escaped. A quote or line break in one can end the type or comment early and add lines to the developer prompt.

Platform differences:

- **U08:** The package is plain TypeScript with no runtime dependencies. Upstream's WebAssembly build is unpublished and does not compile.
- **L01:** A JavaScript number cannot tell `1.0` from `1`, so a whole-number schema default renders as `1` where upstream may render `1.0`.
- **L02:** JavaScript objects put integer-like keys first, so a schema property named `"10"` renders before the others.

<!-- parity:differences:end -->

### How it is verified

- **Golden cases:** every call upstream's own test suite makes, plus extra scenarios, is recorded from upstream Python and replayed against this package ([`test/golden`](test/golden)). CI re-records them to catch drift.
- **Differential fuzzing:** a seeded corpus of random conversations, tool schemas and token streams, generated by upstream Python ([`test/fuzz`](test/fuzz)).
- **Properties:** fast-check checks render-then-parse round trips, streaming consistency and UTF-8 splitting ([`test/property.test.ts`](test/property.test.ts)).
- **Formal model:** a TLA+ model of the streaming parser, checked by TLC for streams of every length, with the TypeScript parser's steps checked against it ([`spec`](spec)).
- **Docs:** every code example in this README and the migration guide runs in CI against the packed package and must print the output shown.

### License

MIT

### Acknowledgements

Built for OpenAI's Harmony format, as specified and implemented in [openai/harmony](https://github.com/openai/harmony).
