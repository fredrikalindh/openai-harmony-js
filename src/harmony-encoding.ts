import type { Conversation, Message, Role } from "./chat.js";
import { HarmonyError } from "./errors.js";
import {
  encodeText,
  stopTokens,
  stopTokensForAssistantActions,
  type EncodeOptions,
} from "./formatting.js";
import { parseMessagesFromCompletionTokens, type ParseOptions } from "./parser.js";
import {
  renderConversation,
  renderConversationForCompletion,
  renderConversationForTraining,
  renderMessage,
  type RenderConversationConfig,
  type RenderOptions,
} from "./render.js";
import {
  decode,
  decodeBytes,
  decodeUtf8,
  encodeOrdinary,
  isSpecialToken,
  specialTokens,
} from "./tokenizer/index.js";

/** Encoding names, as upstream Python's `HarmonyEncodingName`. */
export const HarmonyEncodingName = { HARMONY_GPT_OSS: "HarmonyGptOss" } as const;

/** The HarmonyGptOss encoding: upstream's `HarmonyEncoding` with camelCase methods. */
export type HarmonyEncoding = {
  readonly name: "HarmonyGptOss";
  readonly tokenizerName: "o200k_harmony";
  readonly nCtx: number;
  readonly maxMessageTokens: number;
  readonly maxActionLength: number;
  /** Renders one message. */
  readonly render: (message: Message, options?: RenderOptions) => number[];
  /** Renders a conversation without a trailing role. */
  readonly renderConversation: (
    conversation: Conversation,
    config?: RenderConversationConfig,
  ) => number[];
  /** Renders a conversation followed by `<|start|>{nextTurnRole}`, ready for sampling. */
  readonly renderConversationForCompletion: (
    conversation: Conversation,
    nextTurnRole: Role,
    config?: RenderConversationConfig,
  ) => number[];
  /** Renders a conversation for training; a final assistant message ends with `<|return|>`. */
  readonly renderConversationForTraining: (
    conversation: Conversation,
    config?: RenderConversationConfig,
  ) => number[];
  /**
   * Parses completion tokens into messages. With `role`, parsing starts inside the header of a
   * message by that role, as after `renderConversationForCompletion`.
   */
  readonly parseMessagesFromCompletionTokens: (
    tokens: Iterable<number>,
    role?: Role | null,
    options?: ParseOptions,
  ) => Message[];
  /** Encodes text; special-token text raises unless allowed. */
  readonly encode: (text: string, options?: EncodeOptions) => number[];
  /** Encodes text treating special-token text as ordinary text. */
  readonly encodeOrdinary: (text: string) => number[];
  /** Decodes token ids, replacing invalid UTF-8 with U+FFFD. */
  readonly decode: (tokens: readonly number[]) => string;
  /** Decodes token ids, throwing a HarmonyError (INVALID_UTF8) on invalid UTF-8. */
  readonly decodeUtf8: (tokens: readonly number[]) => string;
  readonly decodeBytes: (tokens: readonly number[]) => Uint8Array;
  readonly isSpecialToken: (token: number) => boolean;
  readonly specialTokens: () => string[];
  readonly stopTokens: () => number[];
  readonly stopTokensForAssistantActions: () => number[];
};

const N_CTX = 1_048_576;
const MAX_ACTION_LENGTH = 524_288;

const HARMONY_GPT_OSS: HarmonyEncoding = Object.freeze({
  name: "HarmonyGptOss",
  tokenizerName: "o200k_harmony",
  nCtx: N_CTX,
  maxMessageTokens: N_CTX - MAX_ACTION_LENGTH,
  maxActionLength: MAX_ACTION_LENGTH,
  render: renderMessage,
  renderConversation,
  renderConversationForCompletion,
  renderConversationForTraining,
  parseMessagesFromCompletionTokens: (
    tokens: Iterable<number>,
    role?: Role | null,
    options?: ParseOptions,
  ) => parseMessagesFromCompletionTokens(HARMONY_GPT_OSS, tokens, role, options),
  encode: encodeText,
  encodeOrdinary,
  decode,
  decodeUtf8,
  decodeBytes,
  isSpecialToken,
  specialTokens,
  stopTokens,
  stopTokensForAssistantActions,
});

/** Every accepted name; "HARMONY_GPT_OSS" is how 1.x of this package spelled it. */
const ENCODINGS = {
  HarmonyGptOss: HARMONY_GPT_OSS,
  HARMONY_GPT_OSS: HARMONY_GPT_OSS,
} as const;

export type HarmonyEncodingName = keyof typeof ENCODINGS;

/** Loads an encoding by name. Only HarmonyGptOss exists. */
export function loadHarmonyEncoding(name: HarmonyEncodingName): HarmonyEncoding {
  // Untyped JavaScript callers can pass any string.
  const requested: string = name;
  if (!Object.prototype.hasOwnProperty.call(ENCODINGS, requested)) {
    throw new HarmonyError("UNKNOWN_ENCODING", `Invalid HarmonyEncodingName: ${requested}`);
  }
  return ENCODINGS[name];
}
