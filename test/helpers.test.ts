import { describe, expect, it } from "vitest";

import { legacyConversation, legacyMessage } from "./legacy-helpers";
import {
  loadHarmonyEncoding,
  HarmonyError,
  type HarmonyConversation,
  type HarmonyMessage,
} from "../src/index";

describe("1.x encoding facade and string-format workflows", () => {
  describe("loadHarmonyEncoding", () => {
    it("loads HARMONY_GPT_OSS encoding", () => {
      const encoding = loadHarmonyEncoding("HARMONY_GPT_OSS");

      expect(encoding).toBeDefined();
      expect(typeof encoding.renderConversationForCompletion).toBe("function");
      expect(typeof encoding.parseMessagesFromCompletionTokens).toBe("function");
    });

    it("throws error for unknown encoding", () => {
      // @ts-expect-error -- unknown encoding names must also be rejected at runtime
      expect(() => loadHarmonyEncoding("UNKNOWN")).toThrow(HarmonyError);
      // @ts-expect-error -- unknown encoding names must also be rejected at runtime
      expect(() => loadHarmonyEncoding("UNKNOWN")).toThrow(/Unknown encoding/);
    });

    it("encoding methods work correctly", () => {
      const encoding = loadHarmonyEncoding("HARMONY_GPT_OSS");

      const conversation: HarmonyConversation = {
        messages: [legacyMessage("user", "Hello")],
      };

      const tokens = encoding.renderConversationForCompletion(conversation, "assistant");
      expect(tokens).toEqual(["<|start|>user", "<|message|>", "text:message:Hello", "<|end|>"]);

      const parsed = encoding.parseMessagesFromCompletionTokens(tokens, "assistant");
      expect(parsed).toEqual(conversation);
    });
  });

  describe("integration scenarios", () => {
    it("full workflow with helpers", () => {
      // Create conversation using helpers
      const conversation = legacyConversation([
        legacyMessage("system", "You are a math tutor"),
        legacyMessage("user", "What is 2+2?"),
        legacyMessage("assistant", [
          { type: "text", channel: "reasoning", text: "Simple addition" },
          { type: "text", channel: "message", text: "2+2 equals 4" },
        ]),
      ]);

      // Load encoding and render
      const encoding = loadHarmonyEncoding("HARMONY_GPT_OSS");
      const tokens = encoding.renderConversationForCompletion(conversation, "assistant");

      // Parse back
      const parsed = encoding.parseMessagesFromCompletionTokens(tokens, "assistant");
      expect(parsed).toEqual(conversation);
    });

    it("handles complex tool call scenario", () => {
      const conversation = legacyConversation([
        legacyMessage("user", "Calculate 15 * 23"),
        legacyMessage("assistant", [
          { type: "text", channel: "reasoning", text: "I need to multiply these numbers" },
          {
            type: "tool_call",
            channel: "tool",
            call: {
              namespace: "calculator",
              name: "multiply",
              arguments: { x: 15, y: 23 },
            },
          },
          { type: "text", channel: "message", text: "The result is 345" },
        ]),
      ]);

      const encoding = loadHarmonyEncoding("HARMONY_GPT_OSS");
      const tokens = encoding.renderConversationForCompletion(conversation, "assistant");
      const parsed = encoding.parseMessagesFromCompletionTokens(tokens, "assistant");

      expect(parsed.messages[1]?.content).toHaveLength(3);
      expect(parsed.messages[1]?.content[1]).toEqual({
        type: "tool_call",
        channel: "tool",
        call: {
          namespace: "calculator",
          name: "multiply",
          arguments: { x: 15, y: 23 },
        },
      });
    });

    it("preserves all content types and channels", () => {
      const channels = ["message", "reasoning", "tool", "function", "error"] as const;
      const messages: HarmonyMessage[] = [];

      // Create messages with each channel type
      for (const channel of channels) {
        if (channel === "tool") {
          messages.push(
            legacyMessage("assistant", {
              type: "tool_call",
              channel: "tool",
              call: { namespace: "test", name: "func", arguments: {} },
            }),
          );
        } else {
          messages.push(
            legacyMessage("assistant", {
              type: "text",
              channel,
              text: `Content for ${channel}`,
            }),
          );
        }
      }

      const conversation = legacyConversation(messages);
      const encoding = loadHarmonyEncoding("HARMONY_GPT_OSS");
      const tokens = encoding.renderConversationForCompletion(conversation, "assistant");
      const parsed = encoding.parseMessagesFromCompletionTokens(tokens, "assistant");

      expect(parsed.messages).toHaveLength(channels.length);
      for (let i = 0; i < channels.length; i++) {
        expect(parsed.messages[i]?.content[0]?.channel).toBe(channels[i]);
      }
    });
  });
});
