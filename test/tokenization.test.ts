import { describe, expect, it } from "vitest";

import { isHarmonyFormat } from "../src/index";

describe("string format detection", () => {
  describe("isHarmonyFormat", () => {
    it("detects harmony format with start/channel/message/end", () => {
      const input = "<|start|>assistant<|channel|>analysis<|message|>thinking<|end|>";
      expect(isHarmonyFormat(input)).toBe(true);
    });

    it("detects harmony format with minimal markers", () => {
      const input = "<|channel|>final<|message|>answer";
      expect(isHarmonyFormat(input)).toBe(true);
    });

    it("rejects non-harmony format", () => {
      expect(isHarmonyFormat("Plain text")).toBe(false);
      expect(isHarmonyFormat("<|start|>user")).toBe(false); // missing channel
      expect(isHarmonyFormat("<|message|>content")).toBe(false); // missing channel
      expect(isHarmonyFormat("")).toBe(false);
      expect(isHarmonyFormat(undefined)).toBe(false);
    });

    it("handles edge cases", () => {
      // @ts-expect-error -- non-string input must also be handled at runtime
      expect(isHarmonyFormat(null)).toBe(false);
      // @ts-expect-error -- non-string input must also be handled at runtime
      expect(isHarmonyFormat(123)).toBe(false);
      // @ts-expect-error -- non-string input must also be handled at runtime
      expect(isHarmonyFormat({})).toBe(false);
    });
  });
});
