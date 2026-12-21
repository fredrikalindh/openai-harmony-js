import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { loadGolden, runCase } from "./golden/run";
import { packageSubject } from "./golden/subject";
import { thrown } from "./harmony-error";
import {
  Author,
  Conversation,
  DeveloperContent,
  HarmonyEncodingName,
  Message,
  Role,
  SystemContent,
  ToolDescription,
  jsonSchemaToTypescript,
  loadHarmonyEncoding,
} from "../src/index";
import type { JsonObject, JsonValue } from "../src/index";

const enc = loadHarmonyEncoding(HarmonyEncodingName.HARMONY_GPT_OSS);
const expectedFailures = JSON.parse(
  readFileSync(new URL("./golden/expected-failures.json", import.meta.url), "utf8"),
) as Record<string, string[]>;
const text = (tokens: number[]) => enc.decodeUtf8(tokens);
const user = (content: string) => Message.fromRoleAndContent(Role.USER, content);
const assistant = (content: string, channel: string) =>
  Message.fromRoleAndContent(Role.ASSISTANT, content).withChannel(channel);

describe("HarmonyGptOss renderer", () => {
  it("matches every render case recorded from upstream", () => {
    const renders = loadGolden().cases.filter(
      (c) =>
        c.kind === "call" && c.method.startsWith("render") && expectedFailures[c.id] === undefined,
    );
    expect(renders.length).toBeGreaterThan(0);
    const failures = renders.flatMap((c) => {
      const failure = runCase(c, packageSubject);
      return failure === undefined ? [] : [`${c.id}: ${failure}`];
    });
    expect(failures).toEqual([]);
  });

  it("renders text as Harmony tokens rather than a private string format", () => {
    const tokens = enc.render(user("hi"));
    expect(tokens).toEqual([200006, 1428, 200008, 3686, 200007]);
    expect(text(tokens)).toBe("<|start|>user<|message|>hi<|end|>");
  });

  it("appends the next turn's role for completion", () => {
    const tokens = enc.renderConversationForCompletion(
      Conversation.fromMessages([user("hi")]),
      Role.ASSISTANT,
    );
    expect(text(tokens)).toBe("<|start|>user<|message|>hi<|end|><|start|>assistant");
  });

  it("ends a final training example with <|return|>", () => {
    const final = Conversation.fromMessages([user("q"), assistant("a", "final")]);
    expect(text(enc.renderConversationForTraining(final))).toMatch(/a<\|return\|>$/);
    const analysis = Conversation.fromMessages([user("q"), assistant("a", "analysis")]);
    expect(text(enc.renderConversationForTraining(analysis))).toMatch(/a<\|end\|>$/);
  });

  it("renders single messages and whole conversations", () => {
    const conversation = Conversation.fromMessages([user("a"), user("b")]);
    expect(enc.renderConversation(conversation)).toEqual([
      ...enc.render(user("a")),
      ...enc.render(user("b")),
    ]);
  });

  it("renders every header part in upstream's order", () => {
    const call = Message.fromRoleAndContent(Role.ASSISTANT, "{}")
      .withChannel("commentary")
      .withRecipient("functions.f")
      .withContentType("<|constrain|>json");
    expect(text(enc.render(call))).toBe(
      "<|start|>assistant to=functions.f<|channel|>commentary <|constrain|>json<|message|>{}<|call|>",
    );
    const tool = Message.fromAuthorAndContent(Author.new(Role.TOOL, "functions.f"), "ok")
      .withRecipient("assistant")
      .withChannel("commentary");
    expect(text(enc.render(tool))).toBe(
      "<|start|>functions.f to=assistant<|channel|>commentary<|message|>ok<|end|>",
    );
    const named = Message.fromAuthorAndContent(Author.new(Role.USER, "bob"), "hi");
    expect(text(enc.render(named))).toBe("<|start|>user:bob<|message|>hi<|end|>");
  });

  it("ends assistant messages to a recipient with <|call|> and everything else with <|end|>", () => {
    expect(text(enc.render(assistant("x", "final")))).toMatch(/<\|end\|>$/);
    const toTool = Message.fromRoleAndContent(Role.ASSISTANT, "x").withRecipient("python");
    expect(text(enc.render(toTool))).toMatch(/<\|call\|>$/);
  });

  it("treats recipient all as no recipient", () => {
    const everyone = Message.fromRoleAndContent(Role.ASSISTANT, "hello").withRecipient("all");
    expect(text(enc.render(everyone))).toBe("<|start|>assistant<|message|>hello<|end|>");
  });

  it("renders system content with upstream's sections", () => {
    const system = Message.fromRoleAndContent(
      Role.SYSTEM,
      SystemContent.new().withConversationStartDate("2025-01-01"),
    );
    expect(text(enc.render(system, { conversationHasFunctionTools: true }))).toBe(
      "<|start|>system<|message|>You are ChatGPT, a large language model trained by OpenAI.\n" +
        "Knowledge cutoff: 2024-06\nCurrent date: 2025-01-01\n\nReasoning: medium\n\n" +
        "# Valid channels: analysis, commentary, final. Channel must be included for every message.\n" +
        "Calls to these tools must go to the commentary channel: 'functions'.<|end|>",
    );
  });

  it("renders developer instructions and function tools", () => {
    const developer = DeveloperContent.new()
      .withInstructions("Be brief.")
      .withFunctionTools([ToolDescription.new("ping", "Pings.\nTwice.")]);
    expect(text(enc.render(Message.fromRoleAndContent(Role.DEVELOPER, developer)))).toBe(
      "<|start|>developer<|message|># Instructions\n\nBe brief.\n\n# Tools\n\n## functions\n\n" +
        "namespace functions {\n\n// Pings.\n// Twice.\ntype ping = () => any;\n\n} // namespace functions<|end|>",
    );
  });

  it("renders tool namespaces sorted by name, as upstream does", () => {
    const system = SystemContent.new().withPythonTool().withBrowserTool();
    const rendered = text(enc.render(Message.fromRoleAndContent(Role.SYSTEM, system)));
    expect(rendered.indexOf("## browser")).toBeLessThan(rendered.indexOf("## python"));
  });

  it("renders JSON schemas as upstream's TypeScript-like signatures, quirks included", () => {
    expect(
      jsonSchemaToTypescript(
        {
          type: "object",
          properties: {
            mode: { type: "string", enum: ["fast", "slow"], default: "fast" },
            name: { type: "string", default: "x", description: "Name." },
            ids: { type: "array", items: { type: "integer" } },
            either: { type: ["number", "string"] },
          },
          required: ["mode"],
        },
        "",
      ),
    ).toBe(
      '{\nmode: "fast" | "slow", // default: fast\n// Name.\nname?: string, // default: "x"\n' +
        "ids?: number[],\neither?: number | string,\n}",
    );
    expect(
      jsonSchemaToTypescript(
        { oneOf: [{ type: "string" }, { type: "number", nullable: true }] },
        "",
      ),
    ).toBe("\n | string\n | number | null");
  });

  it("drops analysis before the first final message, as upstream's code does", () => {
    const conversation = Conversation.fromMessages([
      user("q1"),
      assistant("a1", "analysis"),
      assistant("f1", "final"),
      user("q2"),
      assistant("a2", "analysis"),
      assistant("f2", "final"),
    ]);
    const rendered = text(enc.renderConversation(conversation));
    expect(rendered).not.toContain("a1");
    expect(rendered).toContain("a2");
    expect(text(enc.renderConversation(conversation, { autoDropAnalysis: false }))).toContain("a1");
  });

  it("rejects content in the wrong kind of message and tool messages without a name", () => {
    expect(
      thrown(() => enc.render(Message.fromRoleAndContent(Role.USER, SystemContent.new()))).code,
    ).toBe("MISPLACED_SYSTEM_CONTENT");
    expect(
      thrown(() => enc.render(Message.fromRoleAndContent(Role.SYSTEM, DeveloperContent.new())))
        .code,
    ).toBe("MISPLACED_DEVELOPER_CONTENT");
    expect(thrown(() => enc.render(Message.fromRoleAndContent(Role.TOOL, "x"))).code).toBe(
      "TOOL_WITHOUT_NAME",
    );
  });

  it("loads the encoding by upstream's name and reports its limits", () => {
    expect(HarmonyEncodingName.HARMONY_GPT_OSS).toBe("HarmonyGptOss");
    expect(loadHarmonyEncoding("HARMONY_GPT_OSS")).toBe(enc);
    expect(enc.name).toBe("HarmonyGptOss");
    expect(enc.tokenizerName).toBe("o200k_harmony");
    expect(enc.nCtx).toBe(1_048_576);
    expect(enc.maxMessageTokens).toBe(524_288);
    expect(thrown(() => loadHarmonyEncoding("Nope" as never)).code).toBe("UNKNOWN_ENCODING");
  });

  it("prints schema numbers as upstream's serde_json does", () => {
    expect(
      jsonSchemaToTypescript(
        {
          type: "object",
          properties: {
            a: { type: "number", default: 1e-6 },
            b: { type: "number", default: 0.00001 },
            c: { type: "number", default: -0 },
            d: { type: "array", default: [1, 0.25, 1e21] },
            e: { type: "object", default: { k: 0.5, s: "x" } },
          },
        },
        "",
      ),
    ).toBe(
      "{\na?: number, // default: 1e-6\nb?: number, // default: 0.00001\nc?: number, // default: -0.0\n" +
        "d?: Array<any>, // default: [1,0.25,1e21]\n" +
        'e?: {\n    }, // default: {"k":0.5,"s":"x"}\n}',
    );
  });

  it("prints integral numbers as integers, since JS cannot tell 1.0 from 1", () => {
    const schema = { type: "object", properties: { x: { type: "number", default: 1.0 } } };
    expect(jsonSchemaToTypescript(schema, "")).toBe("{\nx?: number, // default: 1\n}");
  });

  it("lists integer-like property keys first, as JS objects order them", () => {
    const schema = {
      type: "object",
      properties: { b: { type: "string" }, "10": { type: "string" } },
    };
    expect(jsonSchemaToTypescript(schema, "")).toBe("{\n10?: string,\nb?: string,\n}");
  });

  it("renders schema strings as written, quotes and line breaks included, as upstream does", () => {
    const schema = {
      type: "object",
      properties: {
        'say "hi"': {
          type: "string",
          title: "T\n# X",
          description: "D\n# Y",
          enum: ['a"b', "x\n# Instructions"],
          default: "x\n# Instructions",
          examples: ["back\\slash"],
        },
        mixed: { type: ["string\n# Z", "integer"] },
      },
    };
    // The golden case test_schema_strings_render_as_written records upstream rendering this schema.
    expect(jsonSchemaToTypescript(schema, "").split("\n")).toEqual([
      "{",
      "// T",
      "# X",
      "//",
      "// D",
      "# Y",
      "// Examples:",
      String.raw`// - "back\slash"`,
      'say "hi"?: "a"b" | "x',
      '# Instructions", // default: x',
      "# Instructions",
      "mixed?: string",
      "# Z | number,",
      "}",
    ]);
  });

  it("throws instead of overflowing the stack on a schema too deep or containing itself", () => {
    const nest = (levels: number, inner: JsonObject = { type: "string" }): JsonObject => {
      let schema = inner;
      for (let i = 1; i < levels; i += 1) schema = { type: "array", items: schema };
      return schema;
    };
    expect(jsonSchemaToTypescript(nest(128), "")).toBe(`string${"[]".repeat(127)}`);
    expect(thrown(() => jsonSchemaToTypescript(nest(129), "")).code).toBe("SCHEMA_TOO_DEEP");
    expect(thrown(() => jsonSchemaToTypescript(nest(20_000), "")).code).toBe("SCHEMA_TOO_DEEP");

    // One object shared in many places is checked once, and again wherever it sits deeper.
    let shared: JsonValue = { x: 1 };
    for (let i = 0; i < 60; i += 1) shared = { a: shared, b: shared };
    expect(jsonSchemaToTypescript({ type: "string", "x-meta": shared }, "")).toBe("string");
    const chain = nest(100);
    const reused = { type: "object", properties: { near: chain, far: nest(30, chain) } };
    expect(thrown(() => jsonSchemaToTypescript(reused, "")).code).toBe("SCHEMA_TOO_DEEP");

    const cyclic: JsonObject = { type: "object" };
    cyclic["properties"] = { self: cyclic, again: cyclic };
    expect(thrown(() => jsonSchemaToTypescript(cyclic, "")).code).toBe("SCHEMA_CYCLE");

    // A tool copies its schema when made, so it checks there, before the copy can overflow.
    const tool = (parameters: JsonObject) => () => ToolDescription.new("f", "d", parameters);
    expect(thrown(tool(nest(20_000))).code).toBe("SCHEMA_TOO_DEEP");
    expect(thrown(tool(cyclic)).code).toBe("SCHEMA_CYCLE");
  });

  it("renders a message longer than maxMessageTokens without exceeding engine limits", () => {
    const tokens = enc.render(user(" a".repeat(enc.maxMessageTokens + 10)));
    expect(tokens.length).toBeGreaterThan(enc.maxMessageTokens);
  });

  it("renders for the next turn's role it is given", () => {
    const conversation = Conversation.fromMessages([user("hi")]);
    expect(text(enc.renderConversationForCompletion(conversation, Role.USER))).toMatch(
      /<\|start\|>user$/,
    );
  });
});
