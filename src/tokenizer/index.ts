import { HarmonyError } from "../errors.js";
import { decodeLossy, decodeStrict } from "../utf8.js";
import { bytePairMerge } from "./bpe.js";
import { O200K_BASE_RANKS } from "./o200k-base-ranks.js";

/** The named special tokens of `o200k_harmony`; ids 200014 to 201088 are `<|reserved_N|>`. */
const NAMED_SPECIAL_TOKENS: readonly (readonly [string, number])[] = [
  ["<|startoftext|>", 199998],
  ["<|endoftext|>", 199999],
  ["<|reserved_200000|>", 200000],
  ["<|reserved_200001|>", 200001],
  ["<|return|>", 200002],
  ["<|constrain|>", 200003],
  ["<|reserved_200004|>", 200004],
  ["<|channel|>", 200005],
  ["<|start|>", 200006],
  ["<|end|>", 200007],
  ["<|message|>", 200008],
  ["<|reserved_200009|>", 200009],
  ["<|reserved_200010|>", 200010],
  ["<|reserved_200011|>", 200011],
  ["<|call|>", 200012],
  ["<|reserved_200013|>", 200013],
];
const FIRST_SPECIAL = 199998;
const FIRST_RESERVED = 200014;
const LAST_SPECIAL = 201088;

/**
 * Special-token text to id. Must not need the vocabulary: `strings.ts` reads special and stop
 * tokens at import, and the vocabulary loads only on first use.
 */
const SPECIAL_BY_TEXT = new Map<string, number>(NAMED_SPECIAL_TOKENS);
for (let id = FIRST_RESERVED; id <= LAST_SPECIAL; id += 1) {
  SPECIAL_BY_TEXT.set(`<|reserved_${id}|>`, id);
}

/**
 * Every special token has the form `<|name|>` with no `<` or `|` in the name, so special
 * tokens never overlap and one scan finds exactly what a regex over all of them would.
 */
const SPECIAL_TOKEN_SHAPE = /<\|[^<|]*\|>/g;

// Upstream's o200k pattern, ported to JS regex syntax. JS `\s` is not Unicode White_Space
// (it lacks U+0085 and includes U+FEFF), and JS has no inline `(?i:...)`, whose Unicode case
// folding also lets "s" match "ſ" (U+017F); both are spelled out explicitly here.
const WS = "\\t-\\r \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const CONTRACTIONS = "(?:'[sSſ]|'[tT]|'[rR][eE]|'[vV][eE]|'[mM]|'[lL][lL]|'[dD])?";
const PRE_TOKENIZER = new RegExp(
  [
    `[^\\r\\n\\p{L}\\p{N}]?[\\p{Lu}\\p{Lt}\\p{Lm}\\p{Lo}\\p{M}]*[\\p{Ll}\\p{Lm}\\p{Lo}\\p{M}]+${CONTRACTIONS}`,
    `[^\\r\\n\\p{L}\\p{N}]?[\\p{Lu}\\p{Lt}\\p{Lm}\\p{Lo}\\p{M}]+[\\p{Ll}\\p{Lm}\\p{Lo}\\p{M}]*${CONTRACTIONS}`,
    "\\p{N}{1,3}",
    ` ?[^${WS}\\p{L}\\p{N}]+[\\r\\n/]*`,
    `[${WS}]*[\\r\\n]+`,
    `[${WS}]+(?![^${WS}])`,
    `[${WS}]+`,
  ].join("|"),
  "gu",
);

type Vocabulary = {
  /** Token bytes, as a string with one char per byte, to rank. */
  encoder: Map<string, number>;
  /** Id to bytes, for ordinary and special tokens alike. */
  decoder: Map<number, Uint8Array>;
};

const utf8 = new TextEncoder();
let vocabulary: Vocabulary | undefined;

function loadVocabulary(): Vocabulary {
  if (vocabulary !== undefined) return vocabulary;
  const encoder = new Map<string, number>();
  const decoder = new Map<number, Uint8Array>();
  O200K_BASE_RANKS.split(" ").forEach((token, rank) => {
    const binary = atob(token);
    encoder.set(binary, rank);
    decoder.set(
      rank,
      Uint8Array.from(binary, (char) => char.charCodeAt(0)),
    );
  });
  for (const [text, id] of SPECIAL_BY_TEXT) decoder.set(id, utf8.encode(text));
  vocabulary = { encoder, decoder };
  return vocabulary;
}

/**
 * The UTF-8 bytes of `text` as a string with one char per byte, the form the vocabulary's keys
 * take. ASCII text is its own byte string. A lone surrogate becomes U+FFFD, as in TextEncoder.
 */
export function toByteString(text: string): string {
  let i = 0;
  while (i < text.length && text.charCodeAt(i) < 0x80) i += 1;
  if (i === text.length) return text;
  const chars = String.fromCharCode;
  let out = text.slice(0, i);
  for (; i < text.length; i += 1) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdfff) {
      const low = text.charCodeAt(i + 1);
      if (code <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        i += 1;
      } else {
        code = 0xfffd;
      }
    }
    if (code < 0x80) out += chars(code);
    else if (code < 0x800) out += chars(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) {
      out += chars(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out += chars(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return out;
}

/** Encodes text with no special-token handling: `<|start|>` becomes ordinary text tokens. */
export function encodeOrdinary(text: string): number[] {
  const { encoder } = loadVocabulary();
  const tokens: number[] = [];
  // Words recur within a text, so each piece that needs merging is merged once per call.
  const merged = new Map<string, number[]>();
  for (const [piece] of text.matchAll(PRE_TOKENIZER)) {
    const bytes = toByteString(piece);
    const whole = encoder.get(bytes);
    if (whole !== undefined) {
      tokens.push(whole);
      continue;
    }
    let parts = merged.get(bytes);
    if (parts === undefined) {
      parts = bytePairMerge(bytes, encoder);
      merged.set(bytes, parts);
    }
    appendAll(tokens, parts);
  }
  return tokens;
}

/** Appends without spreading, which would exceed the engine's argument limit on long inputs. */
export function appendAll(out: number[], items: readonly number[]): void {
  for (const item of items) out.push(item);
}

/**
 * Encodes text, turning the special tokens that `isAllowed` accepts into their ids and
 * leaving other special-token text as ordinary text. `onSpecial` sees each special token
 * found, in order, before it is encoded, and may throw to reject it.
 */
export function encode(
  text: string,
  isAllowed: (token: string) => boolean,
  onSpecial?: (token: string) => void,
): number[] {
  const tokens: number[] = [];
  let start = 0;
  for (const match of text.matchAll(SPECIAL_TOKEN_SHAPE)) {
    const id = SPECIAL_BY_TEXT.get(match[0]);
    if (id === undefined) continue;
    onSpecial?.(match[0]);
    if (!isAllowed(match[0])) continue;
    appendAll(tokens, encodeOrdinary(text.slice(start, match.index)));
    tokens.push(id);
    start = match.index + match[0].length;
  }
  appendAll(tokens, encodeOrdinary(text.slice(start)));
  return tokens;
}

/** The id of a special token's text, or undefined when it is not a special token. */
export function specialTokenId(text: string): number | undefined {
  return SPECIAL_BY_TEXT.get(text);
}

/** The raw bytes of a token sequence. Special tokens decode to their text. */
export function decodeBytes(tokens: readonly number[]): Uint8Array {
  const { decoder } = loadVocabulary();
  const parts: Uint8Array[] = [];
  let length = 0;
  for (const token of tokens) {
    const bytes = decoder.get(token);
    if (bytes === undefined) {
      throw new HarmonyError("INVALID_TOKEN", `Invalid token for decoding: ${token}`, { token });
    }
    parts.push(bytes);
    length += bytes.length;
  }
  const out = new Uint8Array(length);
  let offset = 0;
  for (const bytes of parts) {
    out.set(bytes, offset);
    offset += bytes.length;
  }
  return out;
}

/** Decodes tokens to text, replacing invalid UTF-8 with U+FFFD. */
export function decode(tokens: readonly number[]): string {
  return decodeLossy(decodeBytes(tokens));
}

/** Decodes tokens to text, throwing a HarmonyError with code INVALID_UTF8 on invalid UTF-8. */
export function decodeUtf8(tokens: readonly number[]): string {
  const bytes = decodeBytes(tokens);
  try {
    return decodeStrict(bytes);
  } catch {
    throw new HarmonyError("INVALID_UTF8", "Invalid utf-8 sequence in the decoded tokens");
  }
}

/** Whether a value can be a token id: a whole number that fits upstream's `u32` ids. */
export function isTokenId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff;
}

export function isSpecialToken(token: number): boolean {
  return Number.isInteger(token) && token >= FIRST_SPECIAL && token <= LAST_SPECIAL;
}

/** Every special token's text, including the reserved ones. */
export function specialTokens(): string[] {
  return [...SPECIAL_BY_TEXT.keys()];
}
