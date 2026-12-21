import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { thrown } from "./harmony-error";
import * as harmony from "../src/index";
import {
  Author,
  Conversation,
  HarmonyEncodingName,
  Message,
  Role,
  StreamState,
  StreamableParser,
  loadHarmonyEncoding,
} from "../src/index";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sourceFiles(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

const enc = loadHarmonyEncoding(HarmonyEncodingName.HARMONY_GPT_OSS);
const tokens = (text: string) => enc.encode(text, { allowedSpecial: "all" });
const parse = (text: string, role?: Role, strict = true) =>
  enc.parseMessagesFromCompletionTokens(tokens(text), role, { strict }).map((m) => m.toDict());
const parser = (role?: Role, strict = true) => new StreamableParser(enc, role, { strict });
const token = (special: string) => tokens(special)[0] ?? -1;
const PARROT = [4103, 99, 250]; // "🦜" split across three tokens
const LONE_F0 = 172; // the single byte 0xF0

describe("HarmonyGptOss parser", () => {
  it("parses token ids", () => {
    expect(parse("<|start|>user<|message|>hi<|end|>")).toEqual([
      { role: "user", name: null, content: [{ type: "text", text: "hi" }] },
    ]);
  });

  it("starts inside a header when given the role, and has a strict option", () => {
    expect(parse("<|channel|>final<|message|>4<|return|>", Role.ASSISTANT)).toEqual([
      { role: "assistant", name: null, content: [{ type: "text", text: "4" }], channel: "final" },
    ]);
    const malformed = "<|channel|>final hello<|end|>";
    expect(parse(malformed, Role.ASSISTANT, false)).toEqual([
      {
        role: "assistant",
        name: null,
        content: [{ type: "text", text: "hello" }],
        channel: "final",
      },
    ]);
    expect(thrown(() => parse(malformed, Role.ASSISTANT, true)).code).toBe(
      "UNEXPECTED_EOS_IN_HEADER",
    );
  });

  it("parses back everything the renderer writes", () => {
    const conversation = Conversation.fromMessages([
      Message.fromRoleAndContent(Role.USER, "What is the weather in Tokyo?"),
      Message.fromRoleAndContent(Role.ASSISTANT, "Need a tool.").withChannel("analysis"),
      Message.fromRoleAndContent(Role.ASSISTANT, '{"city":"Tokyo"}')
        .withChannel("commentary")
        .withRecipient("functions.get_weather")
        .withContentType("<|constrain|>json"),
      Message.fromAuthorAndContent(Author.new(Role.TOOL, "functions.get_weather"), "20 °C")
        .withChannel("commentary")
        .withRecipient("assistant"),
      Message.fromAuthorAndContent(Author.new(Role.USER, "bob"), "Thanks!"),
      Message.fromRoleAndContent(Role.ASSISTANT, "  indented\n  answer ").withChannel("final"),
    ]);
    const rendered = enc.renderConversation(conversation, { autoDropAnalysis: false });
    expect(enc.parseMessagesFromCompletionTokens(rendered).map((m) => m.toDict())).toEqual(
      conversation.messages.map((m) => m.toDict()),
    );
  });

  it("keeps the body of a tool call", () => {
    const call =
      "<|channel|>commentary to=functions.get_weather <|constrain|>json<|message|>{}<|call|>";
    expect(parse(call, Role.ASSISTANT)[0]?.["content"]).toEqual([{ type: "text", text: "{}" }]);
  });

  it("extracts channel, recipient and content type, wherever they sit in the header", () => {
    const expected = {
      role: "assistant",
      name: null,
      content: [{ type: "text", text: "{}" }],
      channel: "commentary",
      recipient: "functions.f",
      content_type: "<|constrain|>json",
    };
    expect(
      parse(
        "<|start|>assistant to=functions.f<|channel|>commentary<|constrain|>json<|message|>{}<|call|>",
      ),
    ).toEqual([expected]);
    expect(
      parse(
        "<|start|>assistant<|channel|>commentary to=functions.f<|constrain|>json<|message|>{}<|call|>",
      ),
    ).toEqual([expected]);
  });

  it("reads an unknown header name with a recipient as a tool author", () => {
    expect(
      parse("<|start|>browser.search to=assistant<|channel|>commentary<|message|>r<|end|>"),
    ).toEqual([
      {
        role: "tool",
        name: "browser.search",
        content: [{ type: "text", text: "r" }],
        channel: "commentary",
        recipient: "assistant",
      },
    ]);
  });

  it("reads <|start|> and <|message|> inside content as text, as upstream does", () => {
    expect(parse("<|start|>user<|message|>a<|start|>b<|message|>c<|end|>")[0]?.["content"]).toEqual(
      [{ type: "text", text: "a<|start|>b<|message|>c" }],
    );
  });

  it("ends messages at <|end|>, <|return|> and <|call|> without leaking them into text", () => {
    const messages = parse(
      "<|start|>user<|message|>a<|end|><|start|>assistant<|message|>b<|return|><|start|>assistant to=x<|message|>c<|call|>",
    );
    expect(messages.map((m) => m["content"])).toEqual([
      [{ type: "text", text: "a" }],
      [{ type: "text", text: "b" }],
      [{ type: "text", text: "c" }],
    ]);
  });

  it("recovers a message whose <|message|> token is missing in non-strict mode", () => {
    expect(parse("<|channel|>final to=x hello<|end|>", Role.ASSISTANT, false)).toEqual([
      {
        role: "assistant",
        name: null,
        content: [{ type: "text", text: "to=x hello" }],
        channel: "final",
      },
    ]);
  });

  it("raises on a token before <|start|> and on end of stream inside a header", () => {
    expect(thrown(() => parse("hi")).code).toBe("EXPECTED_START");
    expect(thrown(() => parse("<|end|>")).code).toBe("EXPECTED_START");
    expect(thrown(() => parse("<|message|>")).code).toBe("EXPECTED_START");
    expect(thrown(() => parse("<|start|>assistant<|channel|>final")).code).toBe(
      "UNEXPECTED_EOS_IN_HEADER",
    );
  });

  it("streams tokens with upstream's state and accessors", () => {
    const p = parser(Role.ASSISTANT);
    expect(p.state).toBe(StreamState.HEADER);
    expect(p.currentRole).toBe(Role.ASSISTANT);
    for (const token of tokens(
      "<|channel|>commentary to=functions.f <|constrain|>json<|message|>{",
    )) {
      p.process(token);
    }
    expect(p.state).toBe(StreamState.CONTENT);
    expect([p.currentChannel, p.currentRecipient, p.currentContentType]).toEqual([
      "commentary",
      "functions.f",
      "<|constrain|>json",
    ]);
    expect([p.currentContent, p.lastContentDelta]).toEqual(["{", "{"]);
    expect(p.stateData).toEqual({
      state: "Content",
      header: {
        author: { role: "assistant" },
        recipient: "functions.f",
        channel: "commentary",
        content_type: "<|constrain|>json",
      },
      content_tokens: [90],
    });
    p.process(token("<|call|>"));
    expect(p.state).toBe(StreamState.EXPECT_START);
    expect(p.stateData).toEqual({ state: "ExpectStart" });
    expect(p.messages).toHaveLength(1);
    expect(p.tokens.at(-1)).toBe(token("<|call|>"));
    p.process(token("<|start|>")).process(token("user"));
    expect(p.stateData).toEqual({ state: "Header", header_tokens: [1428] });
    expect(p.encoding).toBe(enc);

    const tool = parser();
    for (const token of tokens("<|start|>functions.f<|message|>")) tool.process(token);
    expect(tool.stateData).toEqual({
      state: "Content",
      header: {
        author: { role: "tool", name: "functions.f" },
        recipient: null,
        channel: null,
        content_type: null,
      },
      content_tokens: [],
    });
  });

  it("spends time per token and per currentContent read that does not grow with the message so far", () => {
    const head = tokens("<|start|>assistant<|message|>");
    const tail = tokens(" word a < b café 😀".repeat(1_500));
    const longContent = tokens("lorem ipsum dolor sit amet ".repeat(20_000));
    const streamTailAfter = (prefix: readonly number[]) => {
      const p = parser();
      for (const token of [...head, ...prefix]) p.process(token);
      const before = p.currentContent;
      const started = performance.now();
      let shown = "";
      for (const token of tail) shown = p.process(token).currentContent;
      const elapsed = performance.now() - started;
      expect(shown.startsWith(before)).toBe(true);
      expect(p.processEos().messages[0]?.content[0]).toEqual({
        type: "text",
        text: enc.decode([...prefix, ...tail]),
      });
      return elapsed;
    };
    streamTailAfter([]);
    let fresh = Infinity;
    let afterLongContent = Infinity;
    for (let run = 0; run < 3; run += 1) {
      fresh = Math.min(fresh, streamTailAfter([]));
      afterLongContent = Math.min(afterLongContent, streamTailAfter(longContent));
    }
    // Decoding or re-encoding the whole message on each token makes these tokens far slower.
    expect(afterLongContent / fresh).toBeLessThan(3);
  }, 60_000);

  it("buffers UTF-8 split across tokens and replaces invalid bytes", () => {
    const head = tokens("<|start|>assistant<|message|>");
    const split = parser();
    for (const token of head) split.process(token);
    const deltas = PARROT.map((token) => split.process(token).lastContentDelta);
    expect(deltas).toEqual([undefined, undefined, "🦜"]);
    expect(split.currentContent).toBe("🦜");

    const invalid = parser();
    for (const token of [...head, LONE_F0, ...tokens("a")]) invalid.process(token);
    expect([invalid.lastContentDelta, invalid.currentContent]).toEqual(["\ufffda", "\ufffda"]);
    invalid.process(token("<|end|>"));
    expect(invalid.messages[0]?.content).toEqual([expect.objectContaining({ text: "\ufffda" })]);

    const cut = parser();
    for (const token of [...head, ...PARROT.slice(0, 2)]) cut.process(token);
    cut.processEos();
    expect(cut.messages[0]?.content).toEqual([expect.objectContaining({ text: "\ufffd" })]);
  });

  it("raises HarmonyErrors with codes for every parse failure", () => {
    expect(thrown(() => parse("<|start|>assistant<|channel|><|message|>x<|end|>")).code).toBe(
      "EMPTY_CHANNEL",
    );
    expect(thrown(() => parse("<|start|><|message|>x<|end|>")).code).toBe("MISSING_ROLE");
    expect(thrown(() => parse("<|start|>assistant to=a b c<|message|>x<|end|>")).code).toBe(
      "HEADER_TRAILING_TOKENS",
    );
    expect(thrown(() => parser("nobody" as Role)).code).toBe("UNKNOWN_ROLE");
    const halfCharacter = [...tokens("<|start|>"), PARROT[0] ?? 0, ...tokens("<|message|>")];
    expect(thrown(() => enc.parseMessagesFromCompletionTokens(halfCharacter)).code).toBe(
      "INVALID_HEADER",
    );
  });

  it("has no 1.x string format or custom delimiters", () => {
    for (const name of ["renderConversation", "parseTokens", "createParser"]) {
      expect(Object.keys(harmony)).not.toContain(name);
    }
    const delimiters = sourceFiles(fileURLToPath(new URL("../src", import.meta.url))).filter(
      (file) => /delimiter/i.test(readFileSync(file, "utf8")),
    );
    expect(delimiters).toEqual([]);
  });

  it("parses a tool message without a recipient", () => {
    expect(parse("<|start|>functions.x<|message|>result<|end|>")).toEqual([
      { role: "tool", name: "functions.x", content: [{ type: "text", text: "result" }] },
    ]);
  });

  it("parses role:name headers into a named author", () => {
    expect(parse("<|start|>user:bob<|message|>hi<|end|>")).toEqual([
      { role: "user", name: "bob", content: [{ type: "text", text: "hi" }] },
    ]);
    expect(parse("<|start|>tool:x<|message|>r<|end|>")[0]?.["name"]).toBe("tool:x");
  });

  it("recovers a message with no <|message|> token when no role was given", () => {
    expect(parse("<|start|>assistant<|channel|>final hello<|end|>", undefined, false)).toEqual([
      {
        role: "assistant",
        name: null,
        content: [{ type: "text", text: "hello" }],
        channel: "final",
      },
    ]);
    expect(parse("<|start|><|end|>", undefined, false)).toEqual([]);
    expect(parse("<|start|> <|end|>", undefined, false)).toEqual([]);
    const undecodable = [...tokens("<|start|>"), LONE_F0, ...tokens("<|end|>")];
    expect(
      thrown(() => enc.parseMessagesFromCompletionTokens(undecodable, null, { strict: false }))
        .code,
    ).toBe("INVALID_UTF8");
  });

  it("recovers a header cut off by the end of the stream in non-strict mode", () => {
    expect(parse("<|start|>assistant<|channel|>final", undefined, false)).toEqual([
      { role: "assistant", name: null, content: [{ type: "text", text: "" }], channel: "final" },
    ]);
    expect(parse("<|start|>", undefined, false)).toEqual([]);
  });

  it("reads a lone <|constrain|> header part as the content type, not the recipient", () => {
    const text = '<|start|>assistant<|channel|>final <|constrain|>json<|message|>{"a":1}<|return|>';
    expect(parse(text)).toEqual([
      {
        role: "assistant",
        name: null,
        content: [{ type: "text", text: '{"a":1}' }],
        channel: "final",
        content_type: "<|constrain|>json",
      },
    ]);
    expect(parse("<|start|>assistant<|constrain|>json<|message|>x<|end|>")[0]).toMatchObject({
      content_type: "<|constrain|>json",
    });
    expect(parse("<|start|>assistant to=functions.f<|message|>x<|end|>")[0]).toMatchObject({
      recipient: "functions.f",
    });
  });

  it("emits the text after an invalid UTF-8 sequence in the same delta", () => {
    const stream = parser();
    for (const token of tokens("<|start|>assistant<|message|>")) stream.process(token);
    const SPACE_AND_LEAD_BYTE = 9552; // " " followed by a byte that starts a character
    const deltas = [SPACE_AND_LEAD_BYTE, ...enc.encodeOrdinary("Hi")].map(
      (token) => stream.process(token).lastContentDelta,
    );
    expect(deltas).toEqual([" ", "\ufffdHi"]);
    stream.process(token("<|end|>"));
    expect(stream.messages[0]?.content).toEqual([expect.objectContaining({ text: " \ufffdHi" })]);

    const twoBad = parser();
    for (const token of tokens("<|start|>assistant<|message|>")) twoBad.process(token);
    const leadBytes = [LONE_F0, LONE_F0, ...enc.encodeOrdinary("a")].map(
      (token) => twoBad.process(token).lastContentDelta,
    );
    expect(leadBytes).toEqual([undefined, "\ufffd", "\ufffda"]);
  });

  it("reads an unknown token id in content as U+FFFD and keeps the rest of the message", () => {
    const hi = enc.encodeOrdinary("Hi");
    const body = [...hi, 300_000, ...hi, ...hi];
    const stream = parser();
    for (const token of tokens("<|start|>assistant<|message|>")) stream.process(token);
    const deltas = body.map((token) => stream.process(token).lastContentDelta);
    expect(deltas).toEqual(["Hi", "\ufffd", "Hi", "Hi"]);
    stream.process(token("<|end|>"));
    expect(stream.messages[0]?.content).toEqual([
      expect.objectContaining({ text: "Hi\ufffdHiHi" }),
    ]);

    const afterHalfCharacter = parser();
    for (const token of tokens("<|start|>assistant<|message|>")) afterHalfCharacter.process(token);
    afterHalfCharacter.process(LONE_F0);
    expect(afterHalfCharacter.process(300_000).lastContentDelta).toBe("\ufffd\ufffd");
  });

  it("rejects token ids that are not whole numbers from 0 to 2^32 - 1, changing nothing", () => {
    const stream = parser();
    for (const token of tokens("<|start|>assistant<|message|>Hi")) stream.process(token);
    const before = [stream.tokens, stream.stateData, stream.lastContentDelta];
    const notIds: unknown[] = [-1, 1.5, 2 ** 32, Number.NaN, Infinity, "12194", null, undefined];
    for (const value of notIds) {
      const error = thrown(() => stream.process(value as number));
      expect([error.code, error.details]).toEqual(["INVALID_TOKEN", { token: value }]);
    }
    expect([stream.tokens, stream.stateData, stream.lastContentDelta]).toEqual(before);
    expect(stream.process(2 ** 32 - 1).lastContentDelta).toBe("\ufffd");
    expect(thrown(() => enc.parseMessagesFromCompletionTokens([-1])).code).toBe("INVALID_TOKEN");
  });

  it("treats only Rust's whitespace as header separators", () => {
    expect(parse("<|start|>assistant\u000bto=x<|message|>y<|end|>")[0]).toMatchObject({
      role: "tool",
      name: "assistant\u000bto=x",
    });
    expect(
      parse("<|start|>assistant<|channel|>final\ufeffx<|message|>y<|end|>")[0]?.["channel"],
    ).toBe("final\ufeffx");
  });
});
