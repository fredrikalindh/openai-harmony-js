import type { GoldenSubject } from "./run";
import { loadHarmonyEncoding } from "../../src/index";

const encoding = loadHarmonyEncoding("HARMONY_GPT_OSS");

/**
 * Maps upstream's method names onto this package's API, converting between upstream's JSON
 * shapes and ours. Each parity slice adds what it implements and lists it in
 * implemented-methods.json; cases for anything not mapped yet are reported as todo.
 */
export const packageSubject: GoldenSubject = {
  methods: {
    encode: ({ text, allowed_special, disallowed_special }) =>
      encoding.encode(text, {
        allowedSpecial: allowed_special,
        disallowedSpecial: disallowed_special,
      }),
    decode: ({ tokens, errors }) => {
      if (errors !== "replace") throw new Error(`decode errors="${errors}" is not supported`);
      return encoding.decode(tokens);
    },
    decode_utf8: ({ tokens }) => encoding.decodeUtf8(tokens),
    is_special_token: ({ token }) => encoding.isSpecialToken(token),
    stop_tokens: () => encoding.stopTokens(),
    stop_tokens_for_assistant_actions: () => encoding.stopTokensForAssistantActions(),
  },
};
