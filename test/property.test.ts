import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  Author,
  Conversation,
  HarmonyEncodingName,
  Message,
  Role,
  StreamableParser,
  loadHarmonyEncoding,
} from "../src/index";
import { bytePairMerge } from "../src/tokenizer/bpe";
import { toByteString } from "../src/tokenizer/index";
import { O200K_BASE_RANKS } from "../src/tokenizer/o200k-base-ranks";

const enc = loadHarmonyEncoding(HarmonyEncodingName.HARMONY_GPT_OSS);
/** FC_SEED=<seed> replays a failing run with the seed fast-check printed. */
const RUNS = {
  numRuns: 200,
  ...(process.env["FC_SEED"] ? { seed: Number(process.env["FC_SEED"]) } : {}),
};

function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`missing ${what}`);
  return value;
}
const special = (text: string) =>
  must(enc.encode(text, { allowedSpecial: "all" })[0], `token for ${text}`);
const START = special("<|start|>");
const END = special("<|end|>");
const RETURN = special("<|return|>");
const ASSISTANT_HEAD = enc.encode("<|start|>assistant<|message|>", { allowedSpecial: "all" });

/** The token id of each single byte; o200k_harmony has all 256 among its first ids. */
const BYTE_TOKEN = new Map<number, number>();
for (let id = 0; id < 1024; id += 1) {
  const bytes = enc.decodeBytes([id]);
  const byte = bytes[0];
  if (bytes.length === 1 && byte !== undefined && !BYTE_TOKEN.has(byte)) BYTE_TOKEN.set(byte, id);
}
const byteTokens = (bytes: Iterable<number>) =>
  [...bytes].map((b) => must(BYTE_TOKEN.get(b), `token for byte ${b}`));

/** Header words: no whitespace, `<`, `:` or `=`, which are header syntax. */
const WORD_CHARS = ["a", "b", "c", "x", "y", "z", ".", "_", "-", "é", "東", "0", "1", "2", "3"];
const word = fc.string({ unit: fc.constantFrom(...WORD_CHARS), minLength: 1, maxLength: 8 });
const text = fc.string({ unit: "binary", maxLength: 40 });
const channel = fc.oneof(fc.constantFrom("analysis", "commentary", "final"), word);
/**
 * A message to a recipient, optionally with a content type. A content type needs a recipient:
 * alone it reads back as a recipient, as upstream's does. "all" renders as no recipient (U03).
 */
const call = fc.record({
  recipient: word.filter((w) => w !== "all"),
  contentType: fc.option(
    fc.oneof(
      word,
      word.map((w) => `<|constrain|>${w}`),
    ),
    { nil: undefined },
  ),
});

/** Messages whose headers the renderer writes and the parser reads back unchanged. */
const message: fc.Arbitrary<Message> = fc
  .record({
    role: fc.constantFrom(Role.SYSTEM, Role.DEVELOPER, Role.USER, Role.ASSISTANT, Role.TOOL),
    name: fc.option(word, { nil: undefined }),
    channel: fc.option(channel, { nil: undefined }),
    call: fc.option(call, { nil: undefined }),
    text,
  })
  .map((m) => {
    const author =
      m.role === Role.TOOL
        ? new Author(m.role, `functions.${m.name ?? "f"}`)
        : new Author(m.role, m.name);
    let built = Message.fromAuthorAndContent(author, m.text);
    if (m.channel !== undefined) built = built.withChannel(m.channel);
    if (m.call !== undefined) built = built.withRecipient(m.call.recipient);
    if (m.call?.contentType !== undefined) built = built.withContentType(m.call.contentType);
    return built;
  });
const conversation = fc
  .array(message, { minLength: 1, maxLength: 6 })
  .map((messages) => Conversation.fromMessages(messages));

const toDicts = (messages: readonly Message[]) => messages.map((m) => m.toDict());
const rendered = (c: Conversation) => enc.renderConversation(c, { autoDropAnalysis: false });

/** Feeds tokens one at a time, calling `inspect` after each, and returns the final messages. */
function stream(tokens: readonly number[], inspect: (parser: StreamableParser) => void): Message[] {
  const parser = new StreamableParser(enc, null);
  for (const token of tokens) {
    parser.process(token);
    inspect(parser);
  }
  return parser.processEos().messages;
}

describe("properties of the renderer and parser", () => {
  it("parses back exactly the messages it rendered", () => {
    fc.assert(
      fc.property(conversation, (c) => {
        expect(toDicts(enc.parseMessagesFromCompletionTokens(rendered(c)))).toEqual(
          toDicts(c.messages),
        );
      }),
      RUNS,
    );
  });

  it("streams completed messages that are always a prefix of the final result", () => {
    fc.assert(
      fc.property(conversation, (c) => {
        const final = toDicts(enc.parseMessagesFromCompletionTokens(rendered(c)));
        const streamed = stream(rendered(c), (parser) => {
          const done = toDicts(parser.messages);
          expect(done).toEqual(final.slice(0, done.length));
        });
        expect(toDicts(streamed)).toEqual(final);
      }),
      RUNS,
    );
  });

  it("streams content deltas that add up to the content so far, which grows toward the final text", () => {
    fc.assert(
      fc.property(conversation, (c) => {
        const final = enc.parseMessagesFromCompletionTokens(rendered(c));
        let deltas = "";
        stream(rendered(c), (parser) => {
          if (parser.state !== "Content") {
            deltas = "";
            return;
          }
          deltas += parser.lastContentDelta ?? "";
          expect(deltas).toBe(parser.currentContent);
          const pending = final[parser.messages.length]?.content[0];
          expect(pending?.type === "text" && pending.text.startsWith(deltas)).toBe(true);
        });
      }),
      RUNS,
    );
  });

  it("parses the same text whether its bytes come in tokens or one byte at a time", () => {
    fc.assert(
      fc.property(text, (body) => {
        const whole = [...ASSISTANT_HEAD, ...enc.encodeOrdinary(body), END];
        const split = [...ASSISTANT_HEAD, ...byteTokens(new TextEncoder().encode(body)), END];
        for (const tokens of [whole, split]) {
          const [parsed] = enc.parseMessagesFromCompletionTokens(tokens);
          expect(parsed?.content).toEqual([expect.objectContaining({ text: body })]);
        }
      }),
      RUNS,
    );
  });

  it("decodes arbitrary bytes streamed one at a time as lossy UTF-8 decoding does", () => {
    const lossy = new TextDecoder("utf-8", { ignoreBOM: true });
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 24 }), fc.boolean(), (bytes, endToken) => {
        const tokens = [...ASSISTANT_HEAD, ...byteTokens(bytes), ...(endToken ? [END] : [])];
        const [parsed] = stream(tokens, () => undefined);
        expect(parsed?.content).toEqual([expect.objectContaining({ text: lossy.decode(bytes) })]);
      }),
      RUNS,
    );
  });

  it("derives completion and training renders from the plain render", () => {
    let endedFinal = 0;
    fc.assert(
      fc.property(
        conversation,
        fc.constantFrom(...Object.values(Role)),
        fc.boolean(),
        (c, next, autoDropAnalysis) => {
          const plain = enc.renderConversation(c, { autoDropAnalysis });
          expect(enc.renderConversationForCompletion(c, next, { autoDropAnalysis })).toEqual([
            ...plain,
            START,
            ...enc.encodeOrdinary(next),
          ]);
          const last = c.messages[c.messages.length - 1];
          const endsFinal = last?.author.role === Role.ASSISTANT && last.channel === "final";
          if (endsFinal) endedFinal += 1;
          expect(enc.renderConversationForTraining(c, { autoDropAnalysis })).toEqual(
            endsFinal ? [...plain.slice(0, -1), RETURN] : plain,
          );
        },
      ),
      RUNS,
    );
    expect(endedFinal).toBeGreaterThan(0);
  });
});

/** Rank of each token's bytes, as a string with one char per byte. */
const RANKS = new Map(O200K_BASE_RANKS.split(" ").map((token, rank) => [atob(token), rank]));

/** The merge 2.0.0 shipped, which rescans every part after each merge: O(n²), but plain. */
function mergeByScan(piece: string, encoder: Map<string, number>): number[] {
  // parts[i] = [start of part i, rank of merging part i with part i + 1]
  const parts: [number, number][] = [];
  for (let i = 0; i <= piece.length; i += 1) parts.push([i, Infinity]);
  const rankAt = (i: number): number => {
    const start = parts[i]?.[0];
    const end = parts[i + 2]?.[0];
    if (start === undefined || end === undefined) return Infinity;
    return encoder.get(piece.slice(start, end)) ?? Infinity;
  };
  parts.forEach((part, i) => (part[1] = rankAt(i)));
  for (;;) {
    let best = -1;
    let bestRank = Infinity;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const rank = parts[i]?.[1] ?? Infinity;
      if (rank < bestRank) {
        best = i;
        bestRank = rank;
      }
    }
    if (best === -1) break;
    parts.splice(best + 1, 1);
    const merged = parts[best];
    const previous = parts[best - 1];
    if (merged !== undefined) merged[1] = rankAt(best);
    if (previous !== undefined) previous[1] = rankAt(best - 1);
  }
  return parts
    .slice(0, -1)
    .map((part, i) => must(encoder.get(piece.slice(part[0], parts[i + 1]?.[0])), "rank"));
}

/** Few distinct characters, so long pieces merge deeply, plus raw bytes that merge little. */
const ALPHABETS = [
  [" "],
  [" ", "\n", "\t"],
  ["a", "b"],
  ["x"],
  ["e", "t", "a", "o", "i", "n", " "],
  ["a", "é", "東", "🎉", " "],
];
const pieceBytes = fc.oneof(
  ...ALPHABETS.map((alphabet) =>
    fc
      .array(fc.constantFrom(...alphabet), { minLength: 1, maxLength: 300 })
      .map((chars) => [...new TextEncoder().encode(chars.join(""))]),
  ),
  fc.array(fc.integer({ min: 0, max: 255 }), { minLength: 1, maxLength: 300 }),
);

describe("properties of the tokenizer", () => {
  it("merges a piece to the same tokens as the quadratic merge 2.0.0 shipped", () => {
    fc.assert(
      fc.property(pieceBytes, (bytes) => {
        const piece = String.fromCharCode(...bytes);
        expect(bytePairMerge(piece, RANKS)).toEqual(mergeByScan(piece, RANKS));
      }),
      RUNS,
    );
  });

  it("spells text as the bytes TextEncoder gives, lone surrogates included", () => {
    const codeUnits = fc.string({ unit: fc.nat(0xffff).map((unit) => String.fromCharCode(unit)) });
    fc.assert(
      fc.property(fc.oneof(fc.string({ unit: "binary" }), codeUnits), (text) => {
        const bytes = new TextEncoder().encode(text);
        expect(toByteString(text)).toBe(String.fromCharCode(...bytes));
      }),
      RUNS,
    );
  });
});
