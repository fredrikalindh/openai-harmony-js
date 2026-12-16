import { describe, expect, it } from "vitest";

import { HarmonyStreamParser, extractFinalContent, extractReasoningContent } from "../src/index";

describe("1.x string helpers on whole streams", () => {
  describe("error scenarios integration", () => {
    it("handles partially corrupted streams gracefully", () => {
      const corruptedStream =
        "<|start|>assistant" +
        "<|channel|>analysis<|message|>Good analysis" +
        "<|CORRUPTED_TOKEN|>" +
        "<|channel|>final<|message|>Still got final content" +
        "<|end|>";

      // Extraction should still work for valid parts
      const analysis = extractReasoningContent(corruptedStream);
      expect(analysis).toContain("Good analysis");

      const final = extractFinalContent(corruptedStream);
      expect(final).toContain("Still got final content");

      // Stream parser should handle gracefully
      const parser = new HarmonyStreamParser();
      const result = parser.addContent(corruptedStream);
      expect(result.isComplete).toBe(true); // Still detects completion
    });

    it("recovers from streaming interruptions", () => {
      const parser = new HarmonyStreamParser();

      // Start streaming
      parser.addContent("<|start|>assistant<|channel|>analysis<|message|>Starting analysis");

      // Simulate connection drop and resume with overlap
      parser.addContent("alysis about the problem<|channel|>final<|message|>Final answer<|end|>");

      const result = parser.addContent("");
      expect(result.isComplete).toBe(true);
      expect(result.currentFinal).toBe("Final answer");
      // Note: Some duplication in analysis is expected in real scenarios
    });
  });
});
