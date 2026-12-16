/** UTF-8 helpers shared by the tokenizer and the parser, following Rust's `std::str` semantics. */

/**
 * Rust's `str::from_utf8` outcome: all bytes valid; valid up to a character the bytes stop in the
 * middle of (`Utf8Error::error_len() == None`); or valid up to an invalid sequence of `errorLen`
 * bytes.
 */
export type Utf8Check =
  | { kind: "valid" }
  | { kind: "incomplete"; validUpTo: number }
  | { kind: "invalid"; validUpTo: number; errorLen: number };

/** Validates bytes exactly as Rust does, including which bytes count as one invalid sequence. */
export function checkUtf8(bytes: readonly number[]): Utf8Check {
  const at = (index: number) => bytes[index] ?? 0;
  let i = 0;
  while (i < bytes.length) {
    const first = at(i);
    if (first < 0x80) {
      i += 1;
      continue;
    }
    // The second byte's range depends on the first; later bytes are plain continuation bytes.
    let width: number;
    let low = 0x80;
    let high = 0xbf;
    if (first >= 0xc2 && first <= 0xdf) {
      width = 2;
    } else if (first >= 0xe0 && first <= 0xef) {
      width = 3;
      if (first === 0xe0) low = 0xa0;
      if (first === 0xed) high = 0x9f;
    } else if (first >= 0xf0 && first <= 0xf4) {
      width = 4;
      if (first === 0xf0) low = 0x90;
      if (first === 0xf4) high = 0x8f;
    } else {
      return { kind: "invalid", validUpTo: i, errorLen: 1 };
    }
    for (let k = 1; k < width; k += 1) {
      if (i + k >= bytes.length) return { kind: "incomplete", validUpTo: i };
      const byte = at(i + k);
      const [min, max] = k === 1 ? [low, high] : [0x80, 0xbf];
      if (byte < min || byte > max) return { kind: "invalid", validUpTo: i, errorLen: k };
    }
    i += width;
  }
  return { kind: "valid" };
}

/**
 * Decodes as many bytes as possible: each valid run and each invalid sequence's U+FFFD is its
 * own piece, and only an incomplete character at the end is left over in `rest`.
 */
export function decodeWholeCharacters(bytes: readonly number[]): {
  pieces: string[];
  rest: number[];
} {
  const pieces: string[] = [];
  let rest = bytes;
  for (;;) {
    const check = checkUtf8(rest);
    switch (check.kind) {
      case "valid":
        if (rest.length > 0) pieces.push(decodeLossy(rest));
        return { pieces, rest: [] };
      case "incomplete":
        if (check.validUpTo > 0) pieces.push(decodeLossy(rest.slice(0, check.validUpTo)));
        return { pieces, rest: rest.slice(check.validUpTo) };
      case "invalid":
        if (check.validUpTo > 0) pieces.push(decodeLossy(rest.slice(0, check.validUpTo)));
        pieces.push("\ufffd");
        rest = rest.slice(check.validUpTo + check.errorLen);
        break;
      /* v8 ignore next 4 -- @preserve: the exhaustive switch makes this unreachable */
      default: {
        const unknown: never = check;
        throw new Error(`Unknown UTF-8 check: ${JSON.stringify(unknown)}`);
      }
    }
  }
}

const lossy = new TextDecoder("utf-8", { ignoreBOM: true });
const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Decodes bytes, replacing invalid sequences with U+FFFD as Rust's `from_utf8_lossy` does. */
export function decodeLossy(bytes: ArrayLike<number>): string {
  return lossy.decode(Uint8Array.from(bytes));
}

/** Decodes bytes, throwing a TypeError on invalid UTF-8. */
export function decodeStrict(bytes: Uint8Array): string {
  return strict.decode(bytes);
}
