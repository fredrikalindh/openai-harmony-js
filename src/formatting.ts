import { HarmonyError } from "./errors.js";
import { encode, specialTokenId, specialTokens } from "./tokenizer/index.js";

/** The formatting tokens the HarmonyGptOss encoding maps (upstream `src/registry.rs`). */
export const FORMATTING_TOKENS = {
  start: "<|start|>",
  message: "<|message|>",
  end: "<|end|>",
  return: "<|return|>",
  call: "<|call|>",
  channel: "<|channel|>",
  constrain: "<|constrain|>",
} as const;

export type FormattingToken = keyof typeof FORMATTING_TOKENS;

export function formattingTokenId(token: FormattingToken): number {
  const id = specialTokenId(FORMATTING_TOKENS[token]);
  if (id === undefined) throw new HarmonyError("UNMAPPED_TOKEN", `${token} is not a special token`);
  return id;
}

/** Tokens that end sampling: `<|return|>`, `<|end|>` and `<|call|>`, in ascending id order. */
export function stopTokens(): number[] {
  return [formattingTokenId("return"), formattingTokenId("end"), formattingTokenId("call")];
}

/** Tokens that end sampling for an assistant action: `<|return|>` and `<|call|>`. */
export function stopTokensForAssistantActions(): number[] {
  return [formattingTokenId("return"), formattingTokenId("call")];
}

export type EncodeOptions = {
  /** Special tokens to encode as special tokens; "all" allows every one. Default: none. */
  allowedSpecial?: "all" | Iterable<string>;
  /**
   * Text that raises instead of being encoded. "all" (the default) means every special token
   * that is not allowed, so user input cannot inject one; `[]` encodes it as ordinary text.
   */
  disallowedSpecial?: "all" | Iterable<string>;
};

function disallowedError(token: string): HarmonyError {
  return new HarmonyError(
    "DISALLOWED_SPECIAL_TOKEN",
    `Encountered text corresponding to disallowed special token '${token}'.\n` +
      `To encode it as a special token, pass it in \`allowedSpecial\`, e.g. \`allowedSpecial: ["${token}"]\`.\n` +
      "To encode it as ordinary text, leave it out of `disallowedSpecial`; `disallowedSpecial: []` turns the check off.",
    { token },
  );
}

/** Upstream Python's `HarmonyEncoding.encode`, including its special-token check. */
export function encodeText(text: string, options: EncodeOptions = {}): number[] {
  const allowed =
    options.allowedSpecial === "all" ? new Set(specialTokens()) : new Set(options.allowedSpecial);
  const isAllowed = (token: string) => allowed.has(token);
  const disallowed = options.disallowedSpecial ?? "all";
  if (disallowed === "all") {
    return encode(text, isAllowed, (token) => {
      if (!isAllowed(token)) throw disallowedError(token);
    });
  }
  let first: { token: string; index: number } | undefined;
  for (const token of disallowed) {
    const index = text.indexOf(token);
    if (index !== -1 && (first === undefined || index < first.index)) first = { token, index };
  }
  if (first !== undefined) throw disallowedError(first.token);
  return encode(text, isAllowed);
}
