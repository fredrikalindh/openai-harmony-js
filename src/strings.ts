import { Conversation, Role, type Message } from "./chat.js";
import { HarmonyError } from "./errors.js";
import { HarmonyEncodingName, loadHarmonyEncoding } from "./harmony-encoding.js";
import { StreamableParser, type ParseOptions } from "./parser.js";

/**
 * Helpers for Harmony completions that arrive as text, for example from servers that return
 * decoded text. Text is encoded with its special tokens and read by `StreamableParser`. Text that
 * does not start with `<|start|>` is read as the continuation of an assistant turn, as a
 * completion after `<|start|>assistant` is.
 */

const enc = loadHarmonyEncoding(HarmonyEncodingName.HARMONY_GPT_OSS);
const SPECIAL_TEXTS = enc.specialTokens();
const STOPS = new Set(enc.stopTokens());
/** `<|return|>` and `<|call|>`: where sampling an assistant's turn stops. */
const TURN_ENDS = new Set(enc.stopTokensForAssistantActions());
const FORMATTING = /<\|(start|channel|message|end|return|call|constrain)\|>/;
const LONGEST_SPECIAL = Math.max(...SPECIAL_TEXTS.map((special) => special.length));

/** The token ids of Harmony text, with its special-token text read as special tokens. */
export function tokenizeCompletionString(input: string): number[] {
  return enc.encode(input, { allowedSpecial: "all" });
}

function startingRole(text: string): Role | null {
  return text.startsWith("<|start|>") ? null : Role.ASSISTANT;
}

/**
 * Parses complete Harmony text into a conversation. Strict by default, like
 * `parseMessagesFromCompletionTokens`; throws a HarmonyError when the text is malformed.
 */
export function parseConversationFromString(
  input: string,
  options: ParseOptions = {},
): Conversation {
  const messages = enc.parseMessagesFromCompletionTokens(
    tokenizeCompletionString(input),
    startingRole(input),
    options,
  );
  return Conversation.fromMessages(messages);
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: HarmonyError };

/** Like `parseConversationFromString`, but returns a HarmonyError instead of throwing it. */
export function tryParseConversationFromString(
  input: string,
  options: ParseOptions = {},
): ParseResult<Conversation> {
  try {
    return { ok: true, value: parseConversationFromString(input, options) };
  } catch (error) {
    if (error instanceof HarmonyError) return { ok: false, error };
    throw error;
  }
}

/**
 * How much of the end of `text` may still grow into a special token or a whole character. A
 * stream also holds back a lone "<"; complete text only a tail that clearly starts one, like "<|".
 */
function heldBackLength(text: string, streaming: boolean): number {
  const last = text.charCodeAt(text.length - 1);
  if (streaming && last >= 0xd800 && last <= 0xdbff) return 1; // half of a surrogate pair
  const window = text.slice(-LONGEST_SPECIAL);
  const open = window.lastIndexOf("<");
  if (open === -1) return 0;
  const tail = window.slice(open);
  if (!streaming && tail.length < 2) return 0;
  return SPECIAL_TEXTS.some((special) => special !== tail && special.startsWith(tail))
    ? tail.length
    : 0;
}

function messageText(message: Message): string {
  return message.content.map((content) => (content.type === "text" ? content.text : "")).join("");
}

/**
 * Whether reading `token` finished a message that ends a turn: `<|return|>` or `<|call|>`, or
 * `<|end|>` after any message but an assistant's analysis or commentary, which more of the same
 * turn follows.
 */
function endsTurn(token: number, finished: Message): boolean {
  if (TURN_ENDS.has(token)) return true;
  if (!STOPS.has(token)) return false;
  const continues = finished.channel === "analysis" || finished.channel === "commentary";
  return finished.author.role !== Role.ASSISTANT || !continues;
}

/**
 * Reads Harmony text as it arrives. Each chunk's text is encoded and fed to one
 * `StreamableParser`, except for a tail that may still become a special token or a whole
 * character. The parser decodes text from bytes, so how the text is split does not change what
 * it reads. Reading stops at the first malformed token, keeping what was read before it.
 */
class TextReader {
  /**
   * The held-back tail, not fed yet. Only this short string is inspected, because V8 copies the
   * whole of a string built with `+=` when it is read.
   */
  private pending = "";
  /** All text fed so far. Only appended to and returned, never read here. */
  private fedText = "";
  private parser: StreamableParser | undefined;
  private failed = false;
  private complete = false;
  private finishedCount = 0;
  private lastFinishedChannel: string | undefined;
  /** The text of the latest finished message on each channel. */
  private finishedText = new Map<string, string>();
  /** The arriving message's text, built from the parser's deltas so a chunk costs its own size. */
  private arriving = "";
  /** Some text fed so far holds a Harmony formatting token. */
  hasMarkers = false;

  constructor(private readonly streaming: boolean) {}

  feed(chunk: string): void {
    if (this.failed) return;
    const text = this.pending + chunk;
    const safeEnd = text.length - heldBackLength(text, this.streaming);
    this.pending = text.slice(safeEnd);
    if (safeEnd === 0) return;
    const fresh = text.slice(0, safeEnd);
    this.hasMarkers ||= FORMATTING.test(fresh);
    const parser = (this.parser ??= new StreamableParser(enc, startingRole(text), {
      strict: false,
    }));
    this.fedText += fresh;
    for (const token of tokenizeCompletionString(fresh)) {
      try {
        parser.process(token);
      } catch (error) {
        if (!(error instanceof HarmonyError)) throw error;
        this.failed = true;
        this.complete = false;
        return;
      }
      const message = parser.state === "Content" ? undefined : this.takeFinished(parser);
      if (parser.state === "Content") this.arriving += parser.lastContentDelta ?? "";
      else this.arriving = "";
      this.complete = message !== undefined && endsTurn(token, message);
    }
  }

  /** Records a message the last token finished, if any, and returns it. */
  private takeFinished(parser: StreamableParser): Message | undefined {
    const messages = parser.messages;
    if (messages.length === this.finishedCount) return undefined;
    this.finishedCount = messages.length;
    const message = messages[messages.length - 1];
    if (message === undefined) return undefined;
    this.lastFinishedChannel = message.channel;
    if (message.channel !== undefined) this.finishedText.set(message.channel, messageText(message));
    return message;
  }

  /** All text fed so far, minus the held-back tail. */
  get safeText(): string {
    return this.fedText;
  }

  get isComplete(): boolean {
    return this.complete && this.pending === "";
  }

  /** The message still arriving, if its header is done. */
  get current(): { channel: string | undefined; text: string } | undefined {
    const parser = this.parser;
    if (this.failed || parser?.state !== "Content") return undefined;
    return { channel: parser.currentChannel, text: this.arriving };
  }

  /** The text of the latest message on a channel, the one still arriving included. */
  channelText(channel: string): string | undefined {
    if (this.current?.channel === channel) return this.current.text;
    return this.finishedText.get(channel);
  }

  /** The channel of the message arriving now, or else of the last message read. */
  get lastChannel(): string | undefined {
    return this.current?.channel ?? this.lastFinishedChannel;
  }
}

function read(text: string): TextReader {
  const reader = new TextReader(false);
  reader.feed(text);
  return reader;
}

/**
 * Whether text looks like a Harmony message: a `<|start|>` or `<|channel|>` marker and a
 * `<|message|>` or stop marker. Accepts complete and partial (streaming) text.
 */
export function isHarmonyFormat(input?: string): boolean {
  if (typeof input !== "string" || input.length === 0) return false;
  const opens = input.includes("<|start|>") || input.includes("<|channel|>");
  const body = ["<|message|>", "<|end|>", "<|return|>", "<|call|>"].some((m) => input.includes(m));
  return opens && body;
}

/** The latest `analysis` text, or "" when there is none. Reads non-strictly. */
export function extractReasoningContent(input: string): string {
  return read(input).channelText("analysis") ?? "";
}

/**
 * The latest `final` text, falling back to `commentary`, or "" when there is neither. Text with
 * no Harmony markers comes back unchanged. Reads non-strictly.
 */
export function extractFinalContent(input: string): string {
  const reader = read(input);
  if (!reader.hasMarkers) return input;
  return reader.channelText("final") ?? reader.channelText("commentary") ?? "";
}

/** The latest `commentary` text, or "" when there is none. Reads non-strictly. */
export function extractCommentaryContent(input: string): string {
  return read(input).channelText("commentary") ?? "";
}

/** The state of a text stream after the latest chunk. */
export type StreamParseResult = {
  /**
   * The text so far ends a turn: its last token, `<|return|>`, `<|call|>` or `<|end|>`, ended a
   * message, and that message was not an assistant's analysis or commentary.
   */
  isComplete: boolean;
  /** The latest `analysis` message's text so far, exactly as the model wrote it. */
  currentAnalysis: string;
  /** The latest `final` message's text so far; all the text while it has no Harmony markers. */
  currentFinal: string;
  /** The latest `commentary` message's text so far. */
  currentCommentary: string;
  /** The channel of the message arriving now, or else of the last message read. */
  lastChannelDetected?: string;
  bufferContent: string;
};

/**
 * Incremental reader for Harmony completions that arrive as text chunks. Feed chunks with
 * `addContent`, read the latest state from its result, and call `reset` to reuse it. Each chunk
 * costs time in proportion to its own length.
 */
export class HarmonyStreamParser {
  private buffer = "";
  private reader = new TextReader(true);

  /** Adds a chunk (null and undefined add nothing) and returns the state of the stream. */
  addContent(content: string | null | undefined): StreamParseResult {
    const chunk = content ?? "";
    this.buffer += chunk;
    this.reader.feed(chunk);
    return this.state();
  }

  reset(): void {
    this.buffer = "";
    this.reader = new TextReader(true);
  }

  getBuffer(): string {
    return this.buffer;
  }

  private state(): StreamParseResult {
    const reader = this.reader;
    const buffer = this.buffer;
    if (!reader.hasMarkers) {
      return {
        isComplete: false,
        currentAnalysis: "",
        currentFinal: reader.safeText,
        currentCommentary: "",
        bufferContent: buffer,
      };
    }
    const lastChannel = reader.lastChannel;
    return {
      isComplete: reader.isComplete,
      currentAnalysis: reader.channelText("analysis") ?? "",
      currentFinal: reader.channelText("final") ?? "",
      currentCommentary: reader.channelText("commentary") ?? "",
      ...(lastChannel === undefined ? {} : { lastChannelDetected: lastChannel }),
      bufferContent: buffer,
    };
  }
}
