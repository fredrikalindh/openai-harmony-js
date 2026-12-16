import { HarmonyError } from "../errors.js";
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
  specialByText: Map<string, number>;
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
  const specialByText = new Map<string, number>(NAMED_SPECIAL_TOKENS);
  for (let id = FIRST_RESERVED; id <= LAST_SPECIAL; id += 1) {
    specialByText.set(`<|reserved_${id}|>`, id);
  }
  for (const [text, id] of specialByText) decoder.set(id, utf8.encode(text));
  vocabulary = { encoder, decoder, specialByText };
  return vocabulary;
}

function toBinaryString(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += String.fromCharCode(byte);
  return out;
}

/** tiktoken's byte-pair merge: repeatedly join the adjacent pair with the lowest rank. */
function bytePairEncode(piece: string, encoder: Map<string, number>): number[] {
  const whole = encoder.get(piece);
  if (whole !== undefined) return [whole];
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
  const tokens: number[] = [];
  for (let i = 0; i < parts.length - 1; i += 1) {
    const rank = encoder.get(piece.slice(parts[i]?.[0], parts[i + 1]?.[0]));
    if (rank === undefined) {
      throw new HarmonyError("INVALID_VOCABULARY", "A byte has no rank in the vocabulary");
    }
    tokens.push(rank);
  }
  return tokens;
}

/** Encodes text with no special-token handling: `<|start|>` becomes ordinary text tokens. */
export function encodeOrdinary(text: string): number[] {
  const { encoder } = loadVocabulary();
  const tokens: number[] = [];
  for (const match of text.matchAll(PRE_TOKENIZER)) {
    appendAll(tokens, bytePairEncode(toBinaryString(utf8.encode(match[0])), encoder));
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
  const { specialByText } = loadVocabulary();
  const tokens: number[] = [];
  let start = 0;
  for (const match of text.matchAll(SPECIAL_TOKEN_SHAPE)) {
    const id = specialByText.get(match[0]);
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
  return loadVocabulary().specialByText.get(text);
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
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(decodeBytes(tokens));
}

/** Decodes tokens to text, throwing a HarmonyError with code INVALID_UTF8 on invalid UTF-8. */
export function decodeUtf8(tokens: readonly number[]): string {
  const bytes = decodeBytes(tokens);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new HarmonyError("INVALID_UTF8", "Invalid utf-8 sequence in the decoded tokens");
  }
}

export function isSpecialToken(token: number): boolean {
  return Number.isInteger(token) && token >= FIRST_SPECIAL && token <= LAST_SPECIAL;
}

/** Every special token's text, including the reserved ones. */
export function specialTokens(): string[] {
  return [...loadVocabulary().specialByText.keys()];
}
