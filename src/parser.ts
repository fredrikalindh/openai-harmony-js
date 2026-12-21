import { Author, Message, Role, TextContent, isRole, type MessageFields } from "./chat.js";
import { HarmonyError } from "./errors.js";
import type { HarmonyEncoding } from "./harmony-encoding.js";
import { isTokenId } from "./tokenizer/index.js";
import { decodeLossy, decodeWholeCharacters } from "./utf8.js";

/**
 * Token-level Harmony parser, ported from upstream's `StreamableParser` in `src/encoding.rs`.
 *
 * Each input is classified as an event (`<|start|>`, `<|message|>`, a stop token, the end of the
 * stream, or any other token) and every state handles every event. State changes happen in the
 * same order as upstream's, so a failed `process` leaves the parser in the state upstream leaves
 * it in.
 */

export type ParseOptions = {
  /** Default true. When false, a message whose `<|message|>` token is missing is recovered. */
  strict?: boolean;
};

/** Upstream's `StreamState` names. */
export const StreamState = {
  EXPECT_START: "ExpectStart",
  HEADER: "Header",
  CONTENT: "Content",
} as const;
export type StreamState = (typeof StreamState)[keyof typeof StreamState];

/** The parser state with its data, in upstream's `state_data` JSON shape. */
export type StreamStateData =
  | { state: "ExpectStart" }
  | { state: "Header"; header_tokens: number[] }
  | {
      state: "Content";
      header: {
        author: { role: Role; name?: string };
        recipient: string | null;
        channel: string | null;
        content_type: string | null;
      };
      content_tokens: number[];
    };

type Header = Pick<MessageFields, "author" | "recipient" | "channel" | "contentType">;

type State = { kind: "ExpectStart" } | { kind: "Header"; headerTokens: number[] } | ContentState;

/**
 * `text` is the content decoded so far. `content_tokens` encodes each decoded run on its own, as
 * upstream does; `contentTokens` holds the encoded runs and `unencodedPieces` the runs since the
 * last `stateData` read.
 */
type ContentState = {
  kind: "Content";
  header: Header;
  text: string;
  contentTokens: number[];
  unencodedPieces: string[];
};

type Event =
  | { kind: "start"; token: number }
  | { kind: "message"; token: number }
  | { kind: "stop"; token: number }
  | { kind: "eos" }
  | { kind: "other"; token: number };

const REPLACEMENT_BYTES = new TextEncoder().encode("\ufffd");
const CHANNEL_MARKER = "<|channel|>";
const CONSTRAIN_MARKER = "<|constrain|>";

/** Rust's `char::is_whitespace` (Unicode White_Space), which differs from JS `\s`. */
const RUST_WHITESPACE = "\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000";
const LEADING_WHITESPACE = new RegExp(`^[${RUST_WHITESPACE}]+`, "u");
const TRAILING_WHITESPACE = new RegExp(`[${RUST_WHITESPACE}]+$`, "u");
const CHANNEL_END = new RegExp(`[${RUST_WHITESPACE}<]`, "u");
/** Rust's `split_ascii_whitespace`: space, tab, LF, form feed and CR, but not vertical tab. */
const ASCII_WHITESPACE = /[ \t\n\f\r]+/;

/* v8 ignore next 4 -- @preserve: exhaustive switches make this unreachable */
function unreachable(value: never, what: string): never {
  throw new HarmonyError("UNREACHABLE", `Unknown ${what}: ${JSON.stringify(value)}`);
}

function rustTrim(text: string): string {
  return text.replace(LEADING_WHITESPACE, "").replace(TRAILING_WHITESPACE, "");
}

function header(
  author: Author,
  recipient: string | undefined,
  channel: string | undefined,
  contentType: string | undefined,
): Header {
  return {
    author,
    ...(recipient === undefined ? {} : { recipient }),
    ...(channel === undefined ? {} : { channel }),
    ...(contentType === undefined ? {} : { contentType }),
  };
}

/**
 * The author, channel and remaining whitespace-separated parts of a header. With `role` undefined
 * the role is read from the first part: a role name, `role:name` for a named non-tool author
 * (divergence U02), or else any name as a tool author (divergence U01; upstream requires a
 * recipient after it).
 */
function parseHeaderStart(
  text: string,
  role: Role | undefined,
): { author: Author; channel: string | undefined; parts: string[] } {
  let headerText = text;
  let channel: string | undefined;
  const channelAt = headerText.indexOf(CHANNEL_MARKER);
  if (channelAt !== -1) {
    const after = headerText.slice(channelAt + CHANNEL_MARKER.length);
    const end = after.search(CHANNEL_END);
    channel = end === -1 ? after : after.slice(0, end);
    if (channel === "") {
      throw new HarmonyError(
        "EMPTY_CHANNEL",
        "channel marker present but no channel value found in header",
      );
    }
    headerText = headerText.slice(0, channelAt) + after.slice(channel.length);
  }
  headerText = rustTrim(headerText);
  if (headerText.includes(CONSTRAIN_MARKER)) {
    headerText = rustTrim(headerText.split(CONSTRAIN_MARKER).join(` ${CONSTRAIN_MARKER}`));
  }
  const parts = headerText.split(ASCII_WHITESPACE).filter((part) => part !== "");

  let resolved: Role;
  let name: string | undefined;
  if (role !== undefined) {
    resolved = role;
  } else {
    const first = parts[0];
    if (first === undefined) {
      throw new HarmonyError("MISSING_ROLE", "message header did not contain a role");
    }
    const colon = first.indexOf(":");
    const prefix = first.slice(0, colon);
    if (isRole(first)) {
      resolved = first;
      // Upstream names a tool author after its header text, even when that text is "tool".
      if (first === Role.TOOL) name = first;
    } else if (colon > 0 && isRole(prefix) && prefix !== Role.TOOL) {
      resolved = prefix;
      name = first.slice(colon + 1);
      parts.shift();
    } else {
      resolved = Role.TOOL;
      name = first;
      parts.shift();
    }
  }
  if (parts[0] === resolved) parts.shift();
  return { author: new Author(resolved, name), channel, parts };
}

/**
 * Takes the recipient and content type off the end of the header parts, as upstream does, except
 * that a lone `<|constrain|>` part is a content type with no recipient (divergence U10; upstream
 * reads it as the recipient).
 */
function takeRecipientAndType(parts: string[]): {
  recipient: string | undefined;
  contentType: string | undefined;
} {
  const last = parts.pop();
  if (last === undefined) return { recipient: undefined, contentType: undefined };
  if (last.startsWith("to=")) return { recipient: last.slice(3), contentType: undefined };
  const lastWasAlone = parts.length === 0;
  if (lastWasAlone && !last.startsWith(CONSTRAIN_MARKER)) {
    return { recipient: last, contentType: undefined };
  }
  const raw = parts.pop();
  const recipient = raw?.startsWith("to=") === true ? raw.slice(3) : raw;
  return { recipient, contentType: last };
}

function textMessage(parsed: Header, text: string): Message {
  return new Message({ ...parsed, content: [new TextContent(text)] });
}

/** Incremental parser that consumes completion tokens one at a time. */
export class StreamableParser {
  readonly encoding: HarmonyEncoding;
  private readonly strict: boolean;
  private readonly startToken: number;
  private readonly messageToken: number;
  private readonly stopTokens: ReadonlySet<number>;
  private nextRole: Role | undefined;
  private currentState: State;
  private readonly allTokens: number[] = [];
  private readonly parsed: Message[] = [];
  private delta: string | undefined;
  private undecodedBytes: number[] = [];

  /**
   * @param role When given, parsing starts inside the header of a message by this role, as after
   *   `renderConversationForCompletion` with that next turn role.
   */
  constructor(encoding: HarmonyEncoding, role?: Role | null, options: ParseOptions = {}) {
    this.encoding = encoding;
    this.strict = options.strict ?? true;
    const special = (text: string) => encoding.encode(text, { allowedSpecial: [text] })[0] ?? -1;
    this.startToken = special("<|start|>");
    this.messageToken = special("<|message|>");
    this.stopTokens = new Set(encoding.stopTokens());
    if (role === undefined || role === null) {
      this.currentState = { kind: "ExpectStart" };
    } else {
      // Untyped JavaScript callers can pass any string.
      const requested: string = role;
      if (!isRole(requested)) {
        throw new HarmonyError("UNKNOWN_ROLE", `Unknown role: ${requested}`);
      }
      this.nextRole = requested;
      this.currentState = { kind: "Header", headerTokens: [] };
    }
  }

  /**
   * Consumes one token. An id that is not a whole number from 0 to 2^32 - 1 (upstream's `u32`)
   * throws `INVALID_TOKEN` and changes nothing (divergence U13).
   */
  process(token: number): this {
    // Untyped JavaScript callers can pass any value.
    if (!isTokenId(token)) {
      throw new HarmonyError("INVALID_TOKEN", `Invalid token id: ${String(token)}`, { token });
    }
    this.allTokens.push(token);
    this.handle(this.classify(token));
    return this;
  }

  /** Signals the end of the stream, completing a message in progress. */
  processEos(): this {
    this.handle({ kind: "eos" });
    return this;
  }

  private classify(token: number): Event {
    if (token === this.startToken) return { kind: "start", token };
    if (token === this.messageToken) return { kind: "message", token };
    if (this.stopTokens.has(token)) return { kind: "stop", token };
    return { kind: "other", token };
  }

  private handle(event: Event): void {
    const state = this.currentState;
    switch (state.kind) {
      case "ExpectStart":
        this.onExpectStart(event);
        return;
      case "Header":
        this.onHeader(state.headerTokens, event);
        return;
      case "Content":
        this.onContent(state, event);
        return;
      default:
        return unreachable(state, "parser state");
    }
  }

  private onExpectStart(event: Event): void {
    switch (event.kind) {
      case "start":
        this.currentState = { kind: "Header", headerTokens: [] };
        return;
      case "eos":
        // The end of the stream between messages is fine.
        return;
      case "message":
      case "stop":
      case "other":
        throw new HarmonyError(
          "EXPECTED_START",
          `Unexpected token ${event.token} while expecting start token ${this.startToken}`,
        );
      default:
        return unreachable(event, "parser event");
    }
  }

  private onHeader(headerTokens: number[], event: Event): void {
    switch (event.kind) {
      case "message": {
        // Upstream sets ExpectStart before parsing (a borrow-checker workaround), so a header
        // that fails to parse leaves the parser in ExpectStart with its role still pending.
        this.currentState = { kind: "ExpectStart" };
        const parsed = this.parseHeader(headerTokens);
        this.nextRole = undefined;
        this.currentState = {
          kind: "Content",
          header: parsed,
          text: "",
          contentTokens: [],
          unencodedPieces: [],
        };
        return;
      }
      case "start":
      case "other":
        headerTokens.push(event.token);
        return;
      case "stop":
        // Strict mode keeps a stop token as header text, as upstream does.
        if (this.strict) headerTokens.push(event.token);
        else this.recoverHeader(headerTokens);
        return;
      case "eos":
        if (this.strict) {
          throw new HarmonyError(
            "UNEXPECTED_EOS_IN_HEADER",
            "Unexpected EOS while waiting for message header to complete",
          );
        }
        this.recoverHeader(headerTokens);
        return;
      default:
        return unreachable(event, "parser event");
    }
  }

  private parseHeader(headerTokens: readonly number[]): Header {
    let text: string;
    try {
      text = this.encoding.decodeUtf8(headerTokens);
    } catch (error) {
      // Upstream reports only "could not decode header", for invalid UTF-8 and unknown ids alike.
      throw new HarmonyError("INVALID_HEADER", "could not decode header", { cause: error });
    }
    const { author, channel, parts } = parseHeaderStart(text, this.nextRole);
    const { recipient, contentType } = takeRecipientAndType(parts);
    if (parts.length > 0) {
      throw new HarmonyError(
        "HEADER_TRAILING_TOKENS",
        `unexpected tokens remaining in message header: ${JSON.stringify(parts.join(" "))}`,
      );
    }
    return header(author, recipient, channel, contentType);
  }

  /**
   * Non-strict mode: a stop token or the end of the stream before `<|message|>`. The header's
   * role and channel are kept and the rest of its text becomes the content. Upstream recovers
   * only when a role was given and raises at the end of the stream; this also recovers with no
   * role (U05) and at the end of the stream (U06). A header with no text holds no message.
   */
  private recoverHeader(headerTokens: readonly number[]): void {
    if (headerTokens.length > 0) {
      const text = this.encoding.decodeUtf8(headerTokens);
      if (this.nextRole !== undefined || rustTrim(text) !== "") {
        const { author, channel, parts } = parseHeaderStart(text, this.nextRole);
        const recovered = header(author, undefined, channel, undefined);
        this.parsed.push(textMessage(recovered, parts.join(" ")));
      }
    }
    this.currentState = { kind: "ExpectStart" };
    this.nextRole = undefined;
  }

  private onContent(state: ContentState, event: Event): void {
    switch (event.kind) {
      case "start":
      case "message":
      case "other":
        this.decodeContentToken(event.token, state);
        return;
      case "stop":
      case "eos":
        this.finishMessage(state);
        return;
      default:
        return unreachable(event, "parser event");
    }
  }

  private finishMessage(state: ContentState): void {
    this.parsed.push(textMessage(state.header, state.text + decodeLossy(this.undecodedBytes)));
    this.currentState = { kind: "ExpectStart" };
    this.delta = undefined;
    this.undecodedBytes = [];
  }

  /**
   * Adds a token's bytes to the content once they form whole characters. Each invalid sequence
   * becomes U+FFFD and decoding goes on past it, so only an incomplete character at the end waits
   * for the next token (divergence U11; upstream holds back everything after the first invalid
   * sequence). An id with no bytes reads as U+FFFD (divergence U12; upstream holds it, and every
   * token after it, until the message ends).
   */
  private decodeContentToken(token: number, state: ContentState): void {
    let tokenBytes: Uint8Array;
    try {
      tokenBytes = this.encoding.decodeBytes([token]);
    } catch {
      // U+FFFD's first byte (0xEF) never continues a character, so bytes still waiting for one
      // become their own U+FFFD before it.
      tokenBytes = REPLACEMENT_BYTES;
    }
    const { pieces, rest } = decodeWholeCharacters([...this.undecodedBytes, ...tokenBytes]);
    const delta = pieces.join("");
    state.unencodedPieces.push(...pieces);
    state.text += delta;
    this.undecodedBytes = rest;
    this.delta = delta === "" ? undefined : delta;
  }

  /** The text of the message in progress so far. */
  get currentContent(): string {
    const state = this.currentState;
    return state.kind === "Content" ? state.text : "";
  }

  /** The role of the message in progress, once known. */
  get currentRole(): Role | undefined {
    const state = this.currentState;
    return state.kind === "Content" ? state.header.author.role : this.nextRole;
  }

  get currentChannel(): string | undefined {
    const state = this.currentState;
    return state.kind === "Content" ? state.header.channel : undefined;
  }

  get currentRecipient(): string | undefined {
    const state = this.currentState;
    return state.kind === "Content" ? state.header.recipient : undefined;
  }

  get currentContentType(): string | undefined {
    const state = this.currentState;
    return state.kind === "Content" ? state.header.contentType : undefined;
  }

  /** The text the last token added, or undefined when it completed no character. */
  get lastContentDelta(): string | undefined {
    return this.delta;
  }

  /** The completed messages so far. */
  get messages(): Message[] {
    return [...this.parsed];
  }

  /** Every token consumed so far, stop tokens included. */
  get tokens(): number[] {
    return [...this.allTokens];
  }

  get state(): StreamState {
    return this.currentState.kind;
  }

  /** Encodes the runs decoded since the last call and returns a copy of all content tokens. */
  private encodeNewPieces(state: ContentState): number[] {
    for (const piece of state.unencodedPieces) {
      for (const id of this.encoding.encodeOrdinary(piece)) state.contentTokens.push(id);
    }
    state.unencodedPieces = [];
    return [...state.contentTokens];
  }

  get stateData(): StreamStateData {
    const state = this.currentState;
    switch (state.kind) {
      case "ExpectStart":
        return { state: state.kind };
      case "Header":
        return { state: state.kind, header_tokens: [...state.headerTokens] };
      case "Content": {
        const { author, recipient, channel, contentType } = state.header;
        return {
          state: state.kind,
          header: {
            author:
              author.name === undefined
                ? { role: author.role }
                : { role: author.role, name: author.name },
            recipient: recipient ?? null,
            channel: channel ?? null,
            content_type: contentType ?? null,
          },
          content_tokens: this.encodeNewPieces(state),
        };
      }
      default:
        return unreachable(state, "parser state");
    }
  }
}

/** Parses completion tokens into messages; `role` starts parsing inside that role's header. */
export function parseMessagesFromCompletionTokens(
  encoding: HarmonyEncoding,
  tokens: Iterable<number>,
  role?: Role | null,
  options: ParseOptions = {},
): Message[] {
  const parser = new StreamableParser(encoding, role, options);
  for (const token of tokens) parser.process(token);
  parser.processEos();
  return parser.messages;
}
