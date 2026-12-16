import { describe, expect, it } from "vitest";

import {
  HarmonyError,
  HarmonyStreamParser,
  Role,
  extractCommentaryContent,
  extractFinalContent,
  extractReasoningContent,
  isHarmonyFormat,
  loadHarmonyEncoding,
  parseConversationFromString,
  tokenizeCompletionString,
  tryParseConversationFromString,
} from "../src/index";

const ANALYSIS = "<|channel|>analysis<|message|>User asks 2 + 2. Simple.<|end|>";
const FINAL = "<|start|>assistant<|channel|>final<|message|>2 + 2 = 4.<|return|>";
const REPLY = ANALYSIS + FINAL;
const TOOL_CALL =
  '<|channel|>commentary to=functions.get_weather <|constrain|>json<|message|>{"city": "Tokyo"}<|call|>';
const CODE = "```python\ndef f():\n    return 1\n```\n";
const USER = "<|start|>user<|message|>What is 2 + 2?<|end|>";

describe("isHarmonyFormat", () => {
  it("accepts complete and partial Harmony text, including a plain user message", () => {
    expect(isHarmonyFormat(USER)).toBe(true);
    expect(isHarmonyFormat(REPLY)).toBe(true);
    expect(isHarmonyFormat("<|channel|>final<|message|>answer")).toBe(true);
    expect(isHarmonyFormat(TOOL_CALL)).toBe(true);
  });

  it("rejects text without both an opening and a body or stop marker", () => {
    expect(isHarmonyFormat("Plain text")).toBe(false);
    expect(isHarmonyFormat("<|start|>user")).toBe(false);
    expect(isHarmonyFormat("<|message|>content")).toBe(false);
    expect(isHarmonyFormat("")).toBe(false);
    expect(isHarmonyFormat(undefined)).toBe(false);
    // @ts-expect-error -- non-string input must also be handled at runtime
    expect(isHarmonyFormat(123)).toBe(false);
  });
});

describe("extracting text", () => {
  it("returns final text without the stop token and with whitespace intact", () => {
    expect(extractFinalContent(REPLY)).toBe("2 + 2 = 4.");
    const code = `<|channel|>final<|message|>${CODE}<|return|>`;
    expect(extractFinalContent(code)).toBe(CODE);
    expect(extractFinalContent("<|channel|>final<|message|>  indented\n")).toBe("  indented\n");
  });

  it("returns the latest message of each channel, never segments joined together", () => {
    const twoTurns =
      "<|start|>assistant<|channel|>analysis<|message|>first<|end|>" +
      "<|start|>assistant<|channel|>final<|message|>one<|end|>" +
      "<|start|>assistant<|channel|>analysis<|message|>second<|end|>" +
      "<|start|>assistant<|channel|>final<|message|>two<|return|>";
    expect(extractReasoningContent(twoTurns)).toBe("second");
    expect(extractFinalContent(twoTurns)).toBe("two");
    expect(extractReasoningContent(REPLY)).toBe("User asks 2 + 2. Simple.");
  });

  it("falls back from final to commentary, and returns text that is not Harmony unchanged", () => {
    expect(extractFinalContent(TOOL_CALL)).toBe('{"city": "Tokyo"}');
    expect(extractCommentaryContent(TOOL_CALL)).toBe('{"city": "Tokyo"}');
    expect(extractCommentaryContent(REPLY)).toBe("");
    expect(extractFinalContent(ANALYSIS)).toBe("");
    expect(extractFinalContent("just text")).toBe("just text");
    expect(extractReasoningContent("just text")).toBe("");
    expect(extractCommentaryContent("just text")).toBe("");
  });

  it("reads a message still arriving, holding back a special token cut in half", () => {
    expect(extractFinalContent("<|channel|>final<|message|>2 + 2 =")).toBe("2 + 2 =");
    expect(extractFinalContent("<|channel|>final<|message|>4.<|ret")).toBe("4.");
    expect(extractReasoningContent("<|channel|>analysis<|message|>Thinking<")).toBe("Thinking<");
  });

  it("keeps special-token text inside a message's text, as upstream's parser does", () => {
    const text = "<|channel|>final<|message|>A<|channel|>final<|message|>B<|return|>";
    expect(extractFinalContent(text)).toBe("A<|channel|>final<|message|>B");
  });

  it("keeps what parsed before malformed text", () => {
    const broken = `${ANALYSIS}garbage<|start|>assistant<|channel|>final<|message|>lost<|end|>`;
    expect(extractReasoningContent(broken)).toBe("User asks 2 + 2. Simple.");
    expect(extractFinalContent(broken)).toBe("");
  });
});

describe("HarmonyStreamParser", () => {
  it("reports replies ending in <|return|> or <|call|> as complete, without the stop token", () => {
    const parser = new HarmonyStreamParser();
    const result = parser.addContent(REPLY);
    expect(result).toEqual({
      isComplete: true,
      currentAnalysis: "User asks 2 + 2. Simple.",
      currentFinal: "2 + 2 = 4.",
      currentCommentary: "",
      lastChannelDetected: "final",
      bufferContent: REPLY,
    });
    parser.reset();
    const call = parser.addContent(TOOL_CALL);
    expect(call.isComplete).toBe(true);
    expect(call.currentCommentary).toBe('{"city": "Tokyo"}');
    expect(new HarmonyStreamParser().addContent(USER).isComplete).toBe(true);
  });

  it("streams chunk by chunk, with text exactly as written and completeness only at the end", () => {
    const chunks = [
      "<|channel|>analysis<|mes",
      "sage|>  step one\n",
      "  step two<|end|>",
      "<|start|>assist",
      "ant<|channel|>final<|message|>",
      CODE,
      "<|return|>",
    ];
    const parser = new HarmonyStreamParser();
    const results = chunks.map((chunk) => parser.addContent(chunk));
    expect(results.map((r) => r.isComplete)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
    expect(results[1]?.currentAnalysis).toBe("  step one\n");
    expect(results[1]?.lastChannelDetected).toBe("analysis");
    expect(results[2]?.currentAnalysis).toBe("  step one\n  step two");
    expect(results[4]?.lastChannelDetected).toBe("final");
    expect(results[5]?.currentFinal).toBe(CODE);
    expect(results[6]?.currentFinal).toBe(CODE);
    expect(parser.getBuffer()).toBe(chunks.join(""));
  });

  it("is not complete while a message or header is open or the text is malformed", () => {
    const states = [
      "<|channel|>final<|message|>4",
      "<|start|>assistant",
      `${REPLY}<|start|>assistant<|channel|>`,
      `${USER}garbage`,
    ];
    for (const text of states)
      expect(new HarmonyStreamParser().addContent(text).isComplete).toBe(false);
  });

  it("passes text without Harmony markers through as final text", () => {
    const parser = new HarmonyStreamParser();
    expect(parser.addContent("Hello ")).toEqual({
      isComplete: false,
      currentAnalysis: "",
      currentFinal: "Hello ",
      currentCommentary: "",
      bufferContent: "Hello ",
    });
    expect(parser.addContent(null).currentFinal).toBe("Hello ");
    expect(parser.addContent(undefined).bufferContent).toBe("Hello ");
    parser.reset();
    expect(parser.getBuffer()).toBe("");
  });
});

describe("HarmonyStreamParser edge cases", () => {
  it("only completes a turn on a token that finished a message", () => {
    const complete = (text: string) => new HarmonyStreamParser().addContent(text).isComplete;
    expect(complete("<|end|>")).toBe(false);
    expect(complete("<|start|><|end|>")).toBe(false);
    expect(complete("<|start|>user<|end|>")).toBe(true);
    expect(complete("<|start|>assistant<|message|>hi<|end|>")).toBe(true);
    expect(complete("<|start|>assistant<|channel|>commentary<|message|>note<|end|>")).toBe(false);
  });

  it("holds back markers, a lone '<' and characters split between chunks", () => {
    const parser = new HarmonyStreamParser();
    expect(parser.addContent("<").currentFinal).toBe("");
    expect(parser.addContent("|chan").currentFinal).toBe("");
    expect(parser.addContent("nel|>final<|message|>🦜"[0] ?? "")).toEqual(
      expect.objectContaining({ currentFinal: "" }),
    );
    const emoji = "🦜";
    const stream = new HarmonyStreamParser();
    stream.addContent("<|channel|>final<|message|>a");
    expect(stream.addContent(emoji.slice(0, 1)).currentFinal).toBe("a");
    expect(stream.addContent(emoji.slice(1)).currentFinal).toBe(`a${emoji}`);
    expect(stream.addContent("<|ret").currentFinal).toBe(`a${emoji}`);
    expect(stream.addContent("urn|>").isComplete).toBe(true);
  });

  it("reports the last message's channel while the next header arrives", () => {
    const parser = new HarmonyStreamParser();
    parser.addContent(ANALYSIS);
    expect(parser.addContent("<|start|>assistant<|channel|>fin").lastChannelDetected).toBe(
      "analysis",
    );
    expect(parser.addContent("al<|message|>x").lastChannelDetected).toBe("final");
  });

  it("costs each chunk time in proportion to its own length, not to the text or messages read before it", () => {
    const open = "<|start|>assistant<|channel|>analysis<|message|>";
    const tail = " word a < b".repeat(900);
    const longText = `${open}${"lorem ipsum dolor sit amet ".repeat(37_000)}`;
    const manyMessages = `${open}x<|end|>`.repeat(10_000) + open;
    const streamTailAfter = (prefix: string, analysisBeforeTail: string) => {
      const parser = new HarmonyStreamParser();
      parser.addContent(prefix);
      const started = performance.now();
      let last = parser.addContent("");
      for (const char of tail) last = parser.addContent(char);
      const elapsed = performance.now() - started;
      expect(last.currentAnalysis).toBe(analysisBeforeTail + tail);
      return elapsed;
    };
    streamTailAfter(open, "");
    let fresh = Infinity;
    let afterLongText = Infinity;
    let afterManyMessages = Infinity;
    for (let run = 0; run < 3; run += 1) {
      fresh = Math.min(fresh, streamTailAfter(open, ""));
      afterLongText = Math.min(
        afterLongText,
        streamTailAfter(longText, longText.slice(open.length)),
      );
      afterManyMessages = Math.min(afterManyMessages, streamTailAfter(manyMessages, ""));
    }
    // Work that grows with what was read so far makes these chunks several times slower.
    expect(afterLongText / fresh).toBeLessThan(3);
    expect(afterManyMessages / fresh).toBeLessThan(3);
  }, 60_000);
});

describe("parsing completion strings", () => {
  it("tokenizes text with its special tokens as token ids", () => {
    const enc = loadHarmonyEncoding("HarmonyGptOss");
    expect(tokenizeCompletionString(USER)).toEqual(enc.encode(USER, { allowedSpecial: "all" }));
  });

  it("parses complete text into a conversation, starting in an assistant header unless it opens with <|start|>", () => {
    const reply = parseConversationFromString(REPLY);
    expect(reply.messages.map((m) => [m.author.role, m.channel])).toEqual([
      [Role.ASSISTANT, "analysis"],
      [Role.ASSISTANT, "final"],
    ]);
    expect(parseConversationFromString(USER).messages[0]?.author.role).toBe(Role.USER);
    const lenient = parseConversationFromString("<|channel|>final hello<|end|>", { strict: false });
    expect(lenient.messages[0]?.content).toEqual([expect.objectContaining({ text: "hello" })]);
  });

  it("returns parse failures with their HarmonyError code instead of throwing", () => {
    expect(() => parseConversationFromString("garbage")).toThrow(HarmonyError);
    const failed = tryParseConversationFromString(`${USER}garbage`);
    expect(failed.ok ? "ok" : failed.error.code).toBe("EXPECTED_START");
    const parsed = tryParseConversationFromString(REPLY);
    expect(parsed.ok && parsed.value.messages.length).toBe(2);
  });
});
