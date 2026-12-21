# Migrating from 1.x to 2.0

Version 2.0 rebuilds the package around upstream [openai/harmony](https://github.com/openai/harmony): it renders and parses the real `o200k_harmony` token ids, where 1.x worked on arrays of strings in a format of its own. Prompts rendered by 2.0 are the tokens gpt-oss models were trained on, token for token.

Most code changes in three ways:

- Conversations are built from `Message` and `Conversation` objects with upstream's fields, and a message has one channel, rather than one per content chunk.
- Rendering and parsing go through the encoding from `loadHarmonyEncoding` and work on token ids. Text helpers remain for completions that arrive as text.
- The text helpers return text exactly as the model wrote it.

## API changes

| 1.x                                                                                                                                | 2.0                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `renderConversation(conversation)` returning strings                                                                               | `enc.renderConversation(conversation)` or `enc.renderConversationForCompletion(conversation, Role.ASSISTANT)` returning token ids; `enc.decodeUtf8(tokens)` gives the text |
| `parseTokens(tokens)`, `createParser()`                                                                                            | `enc.parseMessagesFromCompletionTokens(tokens, role?)`, or `new StreamableParser(enc, role?)` token by token                                                               |
| `tokenizeCompletionString(text)` returning strings                                                                                 | `tokenizeCompletionString(text)` returning token ids                                                                                                                       |
| `parseConversationFromString(text)` returning plain objects                                                                        | `parseConversationFromString(text)` returning a `Conversation`                                                                                                             |
| `tryParseTokens(tokens)`                                                                                                           | `tryParseConversationFromString(text)`, which returns `{ ok: false, error }` instead of throwing                                                                           |
| `Message.fromRoleAndContent`, `Conversation.fromMessages` returning plain objects                                                  | Same names, returning immutable `Message` and `Conversation` instances; change them with `withChannel`, `withRecipient` and the other `with*` methods                      |
| `HarmonyConversation`, `HarmonyMessage`, `HarmonyContentChunk`, `HarmonyToolCall` types                                            | `Conversation`, `Message`, `TextContent`, `SystemContent`, `DeveloperContent` classes                                                                                      |
| `HarmonyRole`, `HarmonyChannel`                                                                                                    | `Role` (`Role.USER` is `"user"`); a channel is a string on the message                                                                                                     |
| Custom delimiters (`HarmonyDelimiters`, the `delimiters` option)                                                                   | Removed: with a fixed vocabulary, delimiters are special tokens                                                                                                            |
| `RenderOptions` (`{ delimiters }`)                                                                                                 | `RenderOptions` is now `{ conversationHasFunctionTools }`, upstream's render option                                                                                        |
| `HarmonyEncoding` with string-token methods                                                                                        | `HarmonyEncoding` with token-id methods, as listed in the README                                                                                                           |
| `loadHarmonyEncoding("HARMONY_GPT_OSS")`                                                                                           | Still accepted; `HarmonyEncodingName.HARMONY_GPT_OSS` is `"HarmonyGptOss"`, upstream's name                                                                                |
| `isHarmonyFormat`, `extractReasoningContent`, `extractFinalContent`, `extractCommentaryContent`, `HarmonyStreamParser`, `AllRoles` | Same names, with the behavior changes below                                                                                                                                |

## Imports

The package declares an `exports` map: import from `"openai-harmony-js"` only. Deep imports such as `"openai-harmony-js/dist/index.js"` no longer resolve. The package is ESM; `require("openai-harmony-js")` works only where Node can `require` ES modules without a flag (Node 20.19 or later in the 20 line, or 22.12 or later).

## Messages and channels

In 1.x a message was `{ role, content: [{ type: "text", channel, text }] }`, and `Message.fromRoleAndContent(role, "text")` put the text on channel `message`. In 2.0 the channel belongs to the message, and a new message has none until you set it. 1.x's channels map onto upstream's like this:

| 1.x chunk channel  | 2.0 message channel                                     |
| ------------------ | ------------------------------------------------------- |
| `message`          | `final` for an assistant's answer; none for other roles |
| `reasoning`        | `analysis`                                              |
| `tool`, `function` | `commentary`, on a message to the tool (below)          |
| `error`            | No equivalent; Harmony has no error channel             |

```ts
import {
  Conversation,
  HarmonyEncodingName,
  Message,
  Role,
  loadHarmonyEncoding,
} from "openai-harmony-js";

const enc = loadHarmonyEncoding(HarmonyEncodingName.HARMONY_GPT_OSS);
const conversation = Conversation.fromMessages([
  Message.fromRoleAndContent(Role.USER, "Hello!"),
  Message.fromRoleAndContent(Role.ASSISTANT, "Let me think.").withChannel("analysis"),
  Message.fromRoleAndContent(Role.ASSISTANT, "Hi there.").withChannel("final"),
]);

const tokens = enc.renderConversation(conversation, { autoDropAnalysis: false });
console.log(tokens.slice(0, 5));
console.log(enc.decodeUtf8(tokens));
```

```text
[ 200006, 1428, 200008, 13225, 0 ]
<|start|>user<|message|>Hello!<|end|><|start|>assistant<|channel|>analysis<|message|>Let me think.<|end|><|start|>assistant<|channel|>final<|message|>Hi there.<|end|>
```

## Tool calls

A 1.x `{ type: "tool_call", call: { namespace, name, arguments }, channel: "tool" }` chunk becomes an assistant message on channel `commentary`, addressed to `namespace.name`, with the arguments as JSON text. The tool's answer is a message authored by the tool.

```ts
import {
  Author,
  Conversation,
  HarmonyEncodingName,
  Message,
  Role,
  loadHarmonyEncoding,
} from "openai-harmony-js";

const enc = loadHarmonyEncoding(HarmonyEncodingName.HARMONY_GPT_OSS);
const call = { namespace: "functions", name: "get_weather", arguments: { location: "Tokyo" } };

const callMessage = Message.fromRoleAndContent(Role.ASSISTANT, JSON.stringify(call.arguments))
  .withChannel("commentary")
  .withRecipient(`${call.namespace}.${call.name}`)
  .withContentType("<|constrain|>json");
const answer = Message.fromAuthorAndContent(
  Author.new(Role.TOOL, `${call.namespace}.${call.name}`),
  '{"temp_c": 20}',
)
  .withChannel("commentary")
  .withRecipient("assistant");

const tokens = enc.renderConversation(Conversation.fromMessages([callMessage, answer]));
console.log(enc.decodeUtf8(tokens));
for (const message of enc.parseMessagesFromCompletionTokens(tokens)) {
  console.log(message.author.role, message.author.name ?? "-", "->", message.recipient);
}
```

```text
<|start|>assistant to=functions.get_weather<|channel|>commentary <|constrain|>json<|message|>{"location":"Tokyo"}<|call|><|start|>functions.get_weather to=assistant<|channel|>commentary<|message|>{"temp_c": 20}<|end|>
assistant - -> functions.get_weather
tool functions.get_weather -> assistant
```

## Parsing

1.x parsed its own string format. 2.0 parses the token ids a model emits, or Harmony text with `parseConversationFromString`.

```ts
import {
  HarmonyEncodingName,
  Role,
  loadHarmonyEncoding,
  parseConversationFromString,
} from "openai-harmony-js";

const enc = loadHarmonyEncoding(HarmonyEncodingName.HARMONY_GPT_OSS);
const text =
  "<|channel|>analysis<|message|>Think.<|end|><|start|>assistant<|channel|>final<|message|>Done.<|return|>";

const fromTokens = enc.parseMessagesFromCompletionTokens(
  enc.encode(text, { allowedSpecial: "all" }),
  Role.ASSISTANT,
);
const fromText = parseConversationFromString(text);
for (const message of fromText.messages) console.log(JSON.stringify(message.toDict()));
console.log(fromTokens.length === fromText.messages.length);
```

```text
{"role":"assistant","name":null,"content":[{"type":"text","text":"Think."}],"channel":"analysis"}
{"role":"assistant","name":null,"content":[{"type":"text","text":"Done."}],"channel":"final"}
true
```

## Text helper behavior

- The `extract*` helpers return the latest message on their channel exactly as written. 1.x trimmed whitespace, which broke indented code, and left `<|return|>` in the text.
- `HarmonyStreamParser` no longer trims or joins segments with newlines. `isComplete` follows turn ends rather than counts of `<|start|>` and `<|end|>`, so a reply ending in `<|return|>` or `<|call|>` now completes; the README gives the exact rule.
- `isHarmonyFormat` accepts any message, such as a plain user message; 1.x required `<|channel|>`.
- 1.x accepted `<|channel|>` switches inside one message (`…<|message|>A<|channel|>final<|message|>B`), which is not valid Harmony. 2.0 reads that as one message whose text holds the markers, as upstream does: each message needs its own `<|start|>`.

```ts
import { HarmonyStreamParser, extractFinalContent, isHarmonyFormat } from "openai-harmony-js";

const code = "<|channel|>final<|message|>    return 1\n<|return|>";
console.log(JSON.stringify(extractFinalContent(code)));
console.log(isHarmonyFormat("<|start|>user<|message|>Hi<|end|>"));

const stream = new HarmonyStreamParser();
stream.addContent("<|channel|>final<|message|>Done.");
console.log(stream.addContent("<|return|>").isComplete);
```

```text
"    return 1\n"
true
true
```

## Errors

`HarmonyError` keeps its `code` field, but the codes now name upstream's failure cases. The 1.x parsing codes map like this:

| 1.x code                            | 2.0 code                                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `UNEXPECTED_TOKEN`, `UNKNOWN_TOKEN` | `EXPECTED_START` (a token where a message should start), `INVALID_TOKEN` (an id outside the vocabulary) |
| `INVALID_ROLE`                      | `MISSING_ROLE`; an unknown name is read as a tool author instead                                        |
| `INVALID_TEXT`, `INVALID_CHANNEL`   | `HEADER_TRAILING_TOKENS`, `EMPTY_CHANNEL`, `INVALID_HEADER`, `UNEXPECTED_EOS_IN_HEADER`                 |
| `INVALID_TOOL`, `INVALID_TOOL_ARGS` | None: tool arguments are message text, which the package does not parse as JSON                         |
| `UNKNOWN_ENCODING`                  | `UNKNOWN_ENCODING`                                                                                      |

```ts
import { tryParseConversationFromString } from "openai-harmony-js";

const result = tryParseConversationFromString("<|start|>assistant<|channel|>final");
console.log(result.ok ? "parsed" : result.error.code);
```

```text
UNEXPECTED_EOS_IN_HEADER
```
