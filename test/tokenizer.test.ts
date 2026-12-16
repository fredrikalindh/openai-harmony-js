import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { thrown } from "./harmony-error";
import { loadHarmonyEncoding } from "../src/index";
import { O200K_BASE_RANKS, O200K_BASE_SHA256 } from "../src/tokenizer/o200k-base-ranks";

const enc = loadHarmonyEncoding("HARMONY_GPT_OSS");

describe("o200k_harmony tokenizer", () => {
  it("vendors the exact vocabulary upstream pins", () => {
    expect(O200K_BASE_SHA256).toBe(
      "446a9538cb6c348e3516120d7c08b09f57c36495e2acfffe59a5bf8b0cfb1a2d",
    );
    const canonical = O200K_BASE_RANKS.split(" ")
      .map((token, rank) => `${token} ${rank}\n`)
      .join("");
    expect(createHash("sha256").update(canonical).digest("hex")).toBe(O200K_BASE_SHA256);
  });

  it("encodes and decodes text to the same ids as upstream", () => {
    expect(enc.encode("hello world")).toEqual([24912, 2375]);
    const text = "  émoji 🎉 test\n\nfoo 日本語 it's";
    const tokens = enc.encode(text);
    expect(enc.decode(tokens)).toBe(text);
    expect(enc.decodeUtf8(tokens)).toBe(text);
    expect(new TextDecoder().decode(enc.decodeBytes(tokens))).toBe(text);
  });

  it("keeps a leading byte order mark when decoding", () => {
    expect(enc.decode(enc.encode("\ufeffhi"))).toBe("\ufeffhi");
  });

  it("rejects invalid UTF-8 in decodeUtf8 but replaces it in decode", () => {
    const partial = enc.encode("🎉").slice(0, 1);
    expect(thrown(() => enc.decodeUtf8(partial)).code).toBe("INVALID_UTF8");
    expect(enc.decode(partial)).toContain("\ufffd");
    expect(thrown(() => enc.decode([99999999])).code).toBe("INVALID_TOKEN");
  });

  it("maps every special token to its upstream id", () => {
    const ids = {
      "<|startoftext|>": 199998,
      "<|endoftext|>": 199999,
      "<|return|>": 200002,
      "<|constrain|>": 200003,
      "<|channel|>": 200005,
      "<|start|>": 200006,
      "<|end|>": 200007,
      "<|message|>": 200008,
      "<|call|>": 200012,
      "<|reserved_200013|>": 200013,
      "<|reserved_201088|>": 201088,
    };
    for (const [text, id] of Object.entries(ids)) {
      expect(enc.encode(text, { allowedSpecial: [text] })).toEqual([id]);
      expect(enc.isSpecialToken(id)).toBe(true);
    }
    expect(enc.specialTokens()).toHaveLength(201088 - 199998 + 1);
    expect(enc.isSpecialToken(24912)).toBe(false);
    expect(enc.isSpecialToken(201089)).toBe(false);
  });

  it("rejects special-token text unless it is allowed", () => {
    expect(thrown(() => enc.encode("hi <|start|>user")).code).toBe("DISALLOWED_SPECIAL_TOKEN");
    expect(enc.encode("<|start|>user", { allowedSpecial: "all" })).toEqual([200006, 1428]);
    expect(enc.encode("<|start|>user", { disallowedSpecial: [] })).toEqual(
      enc.encodeOrdinary("<|start|>user"),
    );
    const leftmost = thrown(() =>
      enc.encode("a <|end|> b <|start|>", {
        allowedSpecial: ["<|start|>"],
        disallowedSpecial: ["<|start|>", "<|end|>"],
      }),
    );
    expect(leftmost.details).toEqual({ token: "<|end|>" });
    expect(
      thrown(() => enc.encode("say forbidden", { disallowedSpecial: ["forbidden"] })).code,
    ).toBe("DISALLOWED_SPECIAL_TOKEN");
    expect(
      enc.encode("<|start|><|end|>", { allowedSpecial: ["<|start|>"], disallowedSpecial: [] }),
    ).toEqual([200006, ...enc.encodeOrdinary("<|end|>")]);
    expect(enc.encodeOrdinary("<|start|>")).not.toContain(200006);
  });

  it("decodes reserved token ids to their names", () => {
    expect(enc.decode([200014, 201088])).toBe("<|reserved_200014|><|reserved_201088|>");
  });

  it("encodes a long run of one character in near-linear time", () => {
    // One pre-tokenized piece each. The O(n²) scan merge took 5.7 s and 7.2 s on these.
    for (const run of [" ".repeat(50_000), "a".repeat(50_000)]) {
      const started = performance.now();
      const tokens = enc.encodeOrdinary(run);
      expect(performance.now() - started).toBeLessThan(1000);
      expect(enc.decode(tokens)).toBe(run);
    }
  });

  it("reports upstream's stop tokens", () => {
    expect(enc.stopTokens()).toEqual([200002, 200007, 200012]);
    expect(enc.stopTokensForAssistantActions()).toEqual([200002, 200012]);
  });

  it("loads the vocabulary on first use, not when the package is imported", async () => {
    vi.resetModules();
    // Only loading the vocabulary decodes its base64 ranks.
    const atob = vi.spyOn(globalThis, "atob");
    try {
      const fresh = await import("../src/index");
      const encoding = fresh.loadHarmonyEncoding("HarmonyGptOss");
      encoding.specialTokens();
      encoding.stopTokens();
      new fresh.HarmonyStreamParser();
      expect(atob).not.toHaveBeenCalled();
      encoding.encode("a");
      expect(atob).toHaveBeenCalled();
    } finally {
      atob.mockRestore();
    }
  });
});
