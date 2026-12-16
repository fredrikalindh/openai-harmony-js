import type { GoldenSubject } from "./run";
import { Conversation, Message, loadHarmonyEncoding } from "../../src/index";
import type { RenderConversationConfig, Role } from "../../src/index";

const encoding = loadHarmonyEncoding("HarmonyGptOss");

function renderConfig(config: { auto_drop_analysis: boolean } | null): RenderConversationConfig {
  return config === null ? {} : { autoDropAnalysis: config.auto_drop_analysis };
}

/**
 * Maps upstream's method names onto this package's API, converting between upstream's JSON
 * shapes and ours. Each parity slice adds what it implements and lists it in
 * implemented-methods.json; cases for anything not mapped yet are reported as todo.
 */
export const packageSubject: GoldenSubject = {
  methods: {
    render_conversation_for_completion: ({ conversation, next_turn_role, config }) =>
      encoding.renderConversationForCompletion(
        Conversation.fromDict(conversation),
        next_turn_role as Role,
        renderConfig(config),
      ),
    render_conversation: ({ conversation, config }) =>
      encoding.renderConversation(Conversation.fromDict(conversation), renderConfig(config)),
    render_conversation_for_training: ({ conversation, config }) =>
      encoding.renderConversationForTraining(
        Conversation.fromDict(conversation),
        renderConfig(config),
      ),
    render: ({ message, render_options }) =>
      encoding.render(Message.fromDict(message), {
        conversationHasFunctionTools: render_options?.conversation_has_function_tools ?? false,
      }),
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
