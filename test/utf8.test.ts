import { describe, expect, it } from "vitest";

import { checkUtf8, decodeLossy, decodeWholeCharacters } from "../src/utf8";

describe("UTF-8 validation", () => {
  it("reports valid, incomplete and invalid bytes as Rust's from_utf8 does", () => {
    expect(checkUtf8([0x61, 0xc3, 0xa9])).toEqual({ kind: "valid" });
    expect(checkUtf8([0x61, 0xf0, 0x9f, 0xa6])).toEqual({ kind: "incomplete", validUpTo: 1 });
    expect(checkUtf8([0xff])).toEqual({ kind: "invalid", validUpTo: 0, errorLen: 1 });
    expect(checkUtf8([0xe0, 0x80])).toEqual({ kind: "invalid", validUpTo: 0, errorLen: 1 });
    expect(checkUtf8([0xed, 0xa0, 0x80])).toEqual({ kind: "invalid", validUpTo: 0, errorLen: 1 });
    expect(checkUtf8([0xe2, 0x82, 0x28])).toEqual({ kind: "invalid", validUpTo: 0, errorLen: 2 });
    expect(checkUtf8([0x61, 0xf0, 0x9f, 0x98, 0x28])).toEqual({
      kind: "invalid",
      validUpTo: 1,
      errorLen: 3,
    });
    expect(checkUtf8([0xf4, 0x90, 0x80, 0x80])).toEqual({
      kind: "invalid",
      validUpTo: 0,
      errorLen: 1,
    });
  });

  it("decodes every whole character, past invalid sequences, keeping only an unfinished one", () => {
    expect(decodeWholeCharacters([])).toEqual({ pieces: [], rest: [] });
    expect(decodeWholeCharacters([0x61, 0xff, 0x62, 0xc0, 0xf0, 0x9f])).toEqual({
      pieces: ["a", "\ufffd", "b", "\ufffd"],
      rest: [0xf0, 0x9f],
    });
    expect(decodeWholeCharacters([0xff, 0xe2, 0x82, 0xac])).toEqual({
      pieces: ["\ufffd", "\u20ac"],
      rest: [],
    });
    expect(decodeWholeCharacters([0xc3])).toEqual({ pieces: [], rest: [0xc3] });
  });

  it("decodes lossily with one U+FFFD per invalid sequence", () => {
    expect(decodeLossy([0x61, 0xe2, 0x82, 0x28, 0xc3])).toBe("a\ufffd(\ufffd");
  });
});
