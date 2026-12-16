import { describe, expect, it } from "vitest";

import { loadGolden, type GoldenCase } from "./golden/run";
import {
  Author,
  ChannelConfig,
  Conversation,
  DeveloperContent,
  HarmonyError,
  Message,
  ReasoningEffort,
  Role,
  SystemContent,
  TextContent,
  ToolDescription,
  ToolNamespaceConfig,
} from "../src/index";

const { cases } = loadGolden();

type Recorded = { id: string; kind: "conversation" | "message"; json: unknown };

/** Every conversation and message JSON that upstream Python produced in the recordings. */
function recordedJson(): Recorded[] {
  const out: Recorded[] = [];
  const addMessages = (c: GoldenCase, messages: unknown) => {
    if (Array.isArray(messages)) {
      for (const json of messages) out.push({ id: c.id, kind: "message", json });
    }
  };
  for (const c of cases) {
    if (c.kind === "stream") {
      addMessages(c, c.messages);
      continue;
    }
    const args = c.args as Record<string, unknown>;
    if (args["conversation"] !== undefined) {
      out.push({ id: c.id, kind: "conversation", json: args["conversation"] });
    }
    if (args["message"] !== undefined)
      out.push({ id: c.id, kind: "message", json: args["message"] });
    if (c.method === "parse_messages_from_completion_tokens") addMessages(c, c.result);
  }
  return out;
}

function thrown(fn: () => unknown): HarmonyError {
  try {
    fn();
  } catch (error) {
    if (error instanceof HarmonyError) return error;
    throw new Error(`expected a HarmonyError, got ${String(error)}`);
  }
  throw new Error("expected a HarmonyError, but nothing was thrown");
}

function texts(message: Message): string[] {
  return message.content.map((c) => (c instanceof TextContent ? c.text : c.type));
}

describe("Harmony message model", () => {
  it("reads and rewrites every conversation and message upstream recorded to the same JSON", () => {
    const recorded = recordedJson();
    expect(recorded.length).toBeGreaterThan(50);
    for (const { id, kind, json } of recorded) {
      const value = kind === "conversation" ? Conversation.fromDict(json) : Message.fromDict(json);
      expect(JSON.stringify(value), id).toBe(JSON.stringify(json));
    }
  });

  it("builds the same JSON as upstream Python's builders", () => {
    const recording = cases.find((c) =>
      c.id.startsWith("test_extra_cases::test_data_model_conversation::render_conversation@"),
    );
    if (recording?.kind !== "call" || recording.method !== "render_conversation") {
      throw new Error("the data-model recording is missing; run bun run golden:record");
    }
    const system = SystemContent.new()
      .withReasoningEffort(ReasoningEffort.HIGH)
      .withConversationStartDate("2025-06-28")
      .withBrowserTool()
      .withPythonTool()
      .withRequiredChannels(["analysis", "final"]);
    const developer = DeveloperContent.new()
      .withInstructions("Always respond in riddles")
      .withFunctionTools([
        ToolDescription.new("get_location", "Gets the location of the user."),
        ToolDescription.new("get_current_weather", "Gets the current weather.", {
          type: "object",
          properties: {
            location: { type: "string" },
            format: { type: "string", enum: ["celsius", "fahrenheit"], default: "celsius" },
          },
          required: ["location"],
        }),
      ]);
    const conversation = Conversation.fromMessages([
      Message.fromRoleAndContent(Role.SYSTEM, system),
      Message.fromRoleAndContent(Role.DEVELOPER, developer),
      Message.fromRoleAndContent(Role.USER, "What is the weather in Tokyo? 東京 🌧"),
      Message.fromRoleAndContent(Role.ASSISTANT, '{"location": "Tokyo"}')
        .withChannel("commentary")
        .withRecipient("functions.get_current_weather")
        .withContentType("<|constrain|>json"),
      Message.fromAuthorAndContent(
        Author.new(Role.TOOL, "functions.get_current_weather"),
        '{"temperature": 20}',
      )
        .withRecipient("assistant")
        .withChannel("commentary"),
      Message.fromRoleAndContents(Role.ASSISTANT, [
        new TextContent("It is "),
        new TextContent("20 degrees."),
      ]).withChannel("final"),
    ]);
    expect(JSON.stringify(conversation)).toBe(JSON.stringify(recording.args.conversation));
    expect(Conversation.fromJson(JSON.stringify(conversation))).toEqual(conversation);
  });

  it("names tool authors after the tool and keeps channels as free strings", () => {
    const tool = Message.fromAuthorAndContent(Author.new(Role.TOOL, "browser.search"), "{}");
    expect(tool.toDict()).toEqual({
      role: "tool",
      name: "browser.search",
      content: [{ type: "text", text: "{}" }],
    });
    expect(Message.fromRoleAndContent(Role.ASSISTANT, "x").withChannel("my-channel").channel).toBe(
      "my-channel",
    );
  });

  it("returns new objects from builders", () => {
    const base = Message.fromRoleAndContent(Role.USER, "hi");
    const changed = base.withChannel("final").addingContent(new TextContent("more"));
    expect(base.channel).toBeUndefined();
    expect(texts(base)).toEqual(["hi"]);
    expect(texts(changed)).toEqual(["hi", "more"]);
    const system = SystemContent.new();
    expect(system.withBrowserTool().tools?.has("browser")).toBe(true);
    expect(system.tools).toBeUndefined();
  });

  it("is not changed by later changes to the inputs it was built from", () => {
    const contents = [new TextContent("a")];
    const message = Message.fromRoleAndContents(Role.USER, contents);
    contents.push(new TextContent("b"));
    expect(texts(message)).toEqual(["a"]);

    const parameters = { type: "object", properties: {} };
    const tool = ToolDescription.new("f", "F.", parameters);
    parameters.type = "changed";
    expect(tool.toDict()).toEqual({
      name: "f",
      description: "F.",
      parameters: { type: "object", properties: {} },
    });

    const tools = [tool];
    const developer = DeveloperContent.new().withFunctionTools(tools);
    tools.push(ToolDescription.new("g", "G."));
    expect(developer.tools?.get("functions")?.tools).toHaveLength(1);
  });

  it("sets every system field with its builder", () => {
    const system = new SystemContent()
      .withModelIdentity("You are a test.")
      .withKnowledgeCutoff("2025-01")
      .withChannelConfig(new ChannelConfig(["final"], false))
      .withReasoningEffort(ReasoningEffort.LOW);
    expect(system.toDict()).toEqual({
      model_identity: "You are a test.",
      reasoning_effort: "Low",
      knowledge_cutoff: "2025-01",
      channel_config: { valid_channels: ["final"], channel_required: false },
      type: "system_content",
    });
  });

  it("serializes tool namespaces in insertion order, as upstream Python's to_dict does", () => {
    const custom = ToolNamespaceConfig.new("myns", undefined, [ToolDescription.new("f", "F.")]);
    const developer = DeveloperContent.new().withTools(custom).withFunctionTools([]);
    expect(Object.keys(developer.toDict()["tools"] ?? {})).toEqual(["myns", "functions"]);
    expect(DeveloperContent.fromDict(developer.toDict()).toDict()).toEqual(developer.toDict());
  });

  it("ships upstream's built-in browser and python tool namespaces", () => {
    const browser = ToolNamespaceConfig.browser();
    expect(browser.tools.map((t) => t.name)).toEqual(["search", "open", "find"]);
    expect(ToolNamespaceConfig.python().tools).toEqual([]);
    expect(ChannelConfig.requireChannels(["final"]).toDict()).toEqual({
      valid_channels: ["final"],
      channel_required: true,
    });
  });

  it("reads absent system fields as absent, like upstream's Rust core", () => {
    const bare = SystemContent.fromDict({ type: "system_content" });
    expect(bare.modelIdentity).toBeUndefined();
    expect(bare.channelConfig).toBeUndefined();
    expect(bare.toDict()).toEqual({ type: "system_content" });
    expect(
      SystemContent.fromDict({ type: "system_content", model_identity: null }).toDict(),
    ).toEqual({ type: "system_content" });
    expect(SystemContent.new().modelIdentity).toBe(
      "You are ChatGPT, a large language model trained by OpenAI.",
    );
  });

  it("accepts the Rust form with string content", () => {
    expect(texts(Message.fromDict({ role: "user", content: "hi" }))).toEqual(["hi"]);
    expect(thrown(() => Message.fromDict({ role: "robot", content: "hi" })).code).toBe(
      "UNKNOWN_ROLE",
    );
  });

  it.each([
    ["a message that is not an object", () => Message.fromDict("not an object")],
    ["content that is a number", () => Message.fromDict({ role: "user", content: 1 })],
    [
      "an unknown content type",
      () => Message.fromDict({ role: "user", content: [{ type: "image" }] }),
    ],
    [
      "text content without text",
      () => Message.fromDict({ role: "user", content: [{ type: "text" }] }),
    ],
    [
      "a channel that is not a string",
      () => Message.fromDict({ role: "user", content: "hi", channel: 1 }),
    ],
    ["a tool without a description", () => ToolDescription.fromDict({ name: "f" })],
    ["channels that are not strings", () => ChannelConfig.fromDict({ valid_channels: [1] })],
    ["a missing channel_required", () => ChannelConfig.fromDict({ valid_channels: ["final"] })],
    ["a namespace without a name", () => ToolNamespaceConfig.fromDict({ tools: [] })],
    ["a namespace without tools", () => ToolNamespaceConfig.fromDict({ name: "ns" })],
    [
      "an unknown reasoning effort",
      () => SystemContent.fromDict({ type: "system_content", reasoning_effort: "max" }),
    ],
    ["messages that are not a list", () => Conversation.fromDict({ messages: 1 })],
    ["text that is not JSON", () => Conversation.fromJson("{")],
  ])("rejects %s", (_label, read) => {
    expect(thrown(read).code).toBe("INVALID_JSON");
  });
});
