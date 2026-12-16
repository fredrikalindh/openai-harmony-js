import { Role } from "./chat.js";

export { HarmonyError } from "./errors.js";
export {
  Author,
  ChannelConfig,
  Conversation,
  DeveloperContent,
  Message,
  ReasoningEffort,
  Role,
  SystemContent,
  TextContent,
  ToolDescription,
  ToolNamespaceConfig,
} from "./chat.js";
export type {
  Content,
  DeveloperContentFields,
  JsonObject,
  JsonValue,
  MessageFields,
  SystemContentFields,
  ToolNamespaces,
} from "./chat.js";
export type { EncodeOptions } from "./formatting.js";
export { HarmonyEncodingName, loadHarmonyEncoding } from "./harmony-encoding.js";
export type { HarmonyEncoding } from "./harmony-encoding.js";
export { jsonSchemaToTypescript } from "./render.js";
export type { RenderConversationConfig, RenderOptions } from "./render.js";
export { StreamableParser, StreamState } from "./parser.js";
export type { ParseOptions, StreamStateData } from "./parser.js";

/**
 * Detects whether the given input likely uses Harmony formatting.
 *
 * Accepts both complete and streaming (partial) strings.
 *
 * @param input The string to inspect.
 * @returns True if the string appears to be Harmony-formatted.
 */
export function isHarmonyFormat(input?: string): boolean {
  if (typeof input !== "string" || input.length === 0) return false;
  const hasStart = input.includes("<|start|>");
  const hasChannel = input.includes("<|channel|>");
  const hasMessage = input.includes("<|message|>");
  const hasEnd = input.includes("<|end|>");
  return (hasStart || hasChannel) && hasChannel && (hasMessage || hasEnd);
}

/**
 * Extracts the latest text for the `analysis` channel from a Harmony-formatted string.
 * Returns an empty string if the input is not Harmony-formatted or lacks analysis content.
 */
export function extractReasoningContent(input: string): string {
  if (!isHarmonyFormat(input)) return "";
  return safeExtractChannel(input, "analysis");
}

/**
 * Extracts the latest text for the `final` channel from a Harmony-formatted string.
 * Falls back to `commentary` if `final` is not present.
 * For non-Harmony content, returns the original input unchanged.
 */
export function extractFinalContent(input: string): string {
  if (!isHarmonyFormat(input)) return input;
  const finalText = safeExtractChannel(input, "final");
  if (finalText.length > 0) return finalText;
  const commentaryText = safeExtractChannel(input, "commentary");
  if (commentaryText.length > 0) return commentaryText;
  return "";
}

/**
 * Extracts the latest text for the `commentary` channel from a Harmony-formatted string.
 * Returns an empty string if the input is not Harmony-formatted or lacks commentary content.
 */
export function extractCommentaryContent(input: string): string {
  if (!isHarmonyFormat(input)) return "";
  return safeExtractChannel(input, "commentary");
}

function safeExtractChannel(input: string, channel: string): string {
  // Use the LAST occurrence while streaming
  const channelTag = "<|channel|>" + channel;
  const idxChannel = input.lastIndexOf(channelTag);
  if (idxChannel < 0) return "";
  const idxMsg = input.indexOf("<|message|>", idxChannel);
  if (idxMsg < 0) return "";
  const start = idxMsg + "<|message|>".length;
  // Find the earliest terminator after start
  const nextEnd = input.indexOf("<|end|>", start);
  const nextStart = input.indexOf("<|start|>", start);
  const nextChannel = input.indexOf("<|channel|>", start);
  let end = input.length;
  if (nextEnd >= 0) end = Math.min(end, nextEnd);
  if (nextStart >= 0) end = Math.min(end, nextStart);
  if (nextChannel >= 0) end = Math.min(end, nextChannel);
  let text = input.slice(start, end);
  // Remove any complete token markers that slipped in
  text = text.replace(/<\|(start|message|end|channel)\|>/g, "");
  // Remove any trailing partial token start like "<|c", "<|ch", or just "<|"
  text = text.replace(/<\|[a-zA-Z]*$/g, "");
  return text.trim();
}

// High-level helpers to mirror Python docs
/** A readonly list of all supported roles. */
export const AllRoles: readonly Role[] = [
  Role.SYSTEM,
  Role.DEVELOPER,
  Role.USER,
  Role.ASSISTANT,
  Role.TOOL,
];

// ---- Streaming support for GPT-OSS Harmony strings ----

/**
 * Result of incrementally parsing a Harmony stream buffer.
 */
export type StreamParseResult = {
  isComplete: boolean;
  currentAnalysis: string;
  currentFinal: string;
  currentCommentary: string;
  lastChannelDetected?: string;
  bufferContent: string;
};

/**
 * Incremental parser for Harmony-formatted streaming content.
 *
 * Feed content chunks with `addContent`, inspect the latest state, and call `reset` to reuse.
 */
export class HarmonyStreamParser {
  private buffer = "";
  private currentChannel: string | undefined = undefined;

  /** Adds content to the internal buffer and returns the latest parse state. */
  addContent(content: string): StreamParseResult {
    this.buffer += content;
    return this.parseCurrentBuffer();
  }

  /** Resets internal state and clears the buffer. */
  reset(): void {
    this.buffer = "";
    this.currentChannel = undefined;
  }

  /** Returns the full raw buffer accumulated so far. */
  getBuffer(): string {
    return this.buffer;
  }

  private parseCurrentBuffer(): StreamParseResult {
    const hasHarmonyMarkers =
      this.buffer.includes("<|start|>") ||
      this.buffer.includes("<|channel|>") ||
      this.buffer.includes("<|message|>");

    if (!hasHarmonyMarkers) {
      return {
        isComplete: false,
        currentAnalysis: "",
        currentFinal: this.buffer,
        currentCommentary: "",
        bufferContent: this.buffer,
      };
    }

    this.detectCurrentChannel();

    // Build a window covering only the last assistant message (complete or in-progress)
    // so earlier messages (e.g., previous finals) don't leak into current state.
    const lastStartIdx = this.buffer.lastIndexOf("<|start|>");
    let windowStart = 0;
    if (lastStartIdx >= 0) windowStart = lastStartIdx;
    // If the role isn't assistant, we still keep the same logic; tests depend on last segment only
    const endAfterStartIdx = this.buffer.indexOf("<|end|>", windowStart);
    const windowEnd =
      endAfterStartIdx >= 0 ? endAfterStartIdx + "<|end|>".length : this.buffer.length;
    const messageWindow = this.buffer.slice(windowStart, windowEnd);

    let currentAnalysis = this.collectChannelText(messageWindow, "analysis");
    let currentFinal = this.collectChannelText(messageWindow, "final");
    let currentCommentary = this.collectChannelText(messageWindow, "commentary");

    // If there's in-progress content (no end after last message marker), append to the active channel
    const incompleteContent = this.extractIncompleteContentFromWindow(messageWindow);
    if (incompleteContent.length > 0 && this.currentChannel) {
      if (this.currentChannel === "analysis") {
        currentAnalysis = currentAnalysis.length
          ? currentAnalysis + "\n" + incompleteContent
          : incompleteContent;
      } else if (this.currentChannel === "final") {
        currentFinal = currentFinal.length
          ? currentFinal + "\n" + incompleteContent
          : incompleteContent;
      } else if (this.currentChannel === "commentary") {
        currentCommentary = currentCommentary.length
          ? currentCommentary + "\n" + incompleteContent
          : incompleteContent;
      }
    }

    // Prefer the most recent segment for the currently active channel
    if (typeof this.currentChannel === "string") {
      const lastOnly = this.collectLastChannelText(messageWindow, this.currentChannel);
      if (this.currentChannel === "analysis" && lastOnly.length > 0) {
        currentAnalysis = lastOnly;
      } else if (this.currentChannel === "final" && lastOnly.length > 0) {
        currentFinal = lastOnly;
      } else if (this.currentChannel === "commentary" && lastOnly.length > 0) {
        currentCommentary = lastOnly;
      }
    }

    const isComplete =
      (this.buffer.match(/<\|start\|>/g) ?? []).length ===
        (this.buffer.match(/<\|end\|>/g) ?? []).length &&
      (this.buffer.match(/<\|start\|>/g) ?? []).length > 0;

    const result: StreamParseResult = {
      isComplete,
      currentAnalysis,
      currentFinal,
      currentCommentary,
      bufferContent: this.buffer,
    };
    if (typeof this.currentChannel === "string") {
      result.lastChannelDetected = this.currentChannel;
    }
    return result;
  }

  private detectCurrentChannel(): void {
    const matches = [...this.buffer.matchAll(/<\|channel\|>([^<\s]+)/g)];
    if (matches.length > 0) {
      const channel = matches[matches.length - 1]?.[1];
      if (typeof channel === "string" && channel.length > 0) {
        this.currentChannel = channel;
      }
    }
  }

  private extractIncompleteContentFromWindow(win: string): string {
    const all = [...win.matchAll(/<\|message\|>/g)];
    const last = all[all.length - 1];
    if (last === undefined) return "";
    const idxBase = typeof last.index === "number" ? last.index : -1;
    const tokenLength = typeof last[0] === "string" ? last[0].length : 0;
    const idx = idxBase >= 0 ? idxBase + tokenLength : -1;
    if (idx < 0) return "";
    const after = win.slice(idx);
    const endMatch = /<\|end\|>/.exec(after);
    if (endMatch) return "";
    return after.trim();
  }

  private collectChannelText(input: string, channel: string): string {
    const re = new RegExp(
      String.raw`<\|channel\|>${channel}<\|message\|>(.*?)(?:(?=<\|channel\|>)|<\|end\|>|$)`,
      "gs",
    );
    const parts: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(input)) !== null) {
      const text = typeof m[1] === "string" ? m[1].trim() : "";
      if (text.length > 0) parts.push(text);
    }
    return parts.join("\n");
  }

  private collectLastChannelText(input: string, channel: string): string {
    const re = new RegExp(
      String.raw`<\|channel\|>${channel}<\|message\|>(.*?)(?:(?=<\|channel\|>)|<\|end\|>|$)`,
      "gs",
    );
    let last = "";
    let m: RegExpExecArray | null;
    while ((m = re.exec(input)) !== null) {
      const text = typeof m[1] === "string" ? m[1].trim() : "";
      if (text.length > 0) last = text;
    }
    return last;
  }
}
