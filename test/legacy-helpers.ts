import type {
  HarmonyContentChunk,
  HarmonyConversation,
  HarmonyMessage,
  HarmonyRole,
} from "../src/index";

/** Builds a 1.x string-format message; the 2.0 renderer and parser replace this format. */
export function legacyMessage(
  role: HarmonyRole,
  content: string | HarmonyContentChunk | HarmonyContentChunk[],
): HarmonyMessage {
  const chunks: HarmonyContentChunk[] = Array.isArray(content)
    ? content
    : typeof content === "string"
      ? [{ type: "text", channel: "message", text: content }]
      : [content];
  return { role, content: chunks };
}

export function legacyConversation(messages: HarmonyMessage[]): HarmonyConversation {
  return { messages };
}
