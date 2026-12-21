import { HarmonyError } from "./errors.js";

/**
 * The upstream Harmony message model (upstream `src/chat.rs` and its Python wrapper). `toDict()`
 * returns the shape and key order of upstream Python's `to_dict()`, so `JSON.stringify` of a
 * conversation gives the same JSON document as upstream. Objects are immutable: constructors
 * copy what they are given, and builders return new objects.
 */

export const Role = {
  USER: "user",
  ASSISTANT: "assistant",
  SYSTEM: "system",
  DEVELOPER: "developer",
  TOOL: "tool",
} as const;
export type Role = (typeof Role)[keyof typeof Role];

export const ReasoningEffort = { LOW: "Low", MEDIUM: "Medium", HIGH: "High" } as const;
export type ReasoningEffort = (typeof ReasoningEffort)[keyof typeof ReasoningEffort];

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };
export type JsonObject = Record<string, JsonValue>;

type Raw = Record<string, unknown>;

function invalid(message: string): HarmonyError {
  return new HarmonyError("INVALID_JSON", message);
}

function asRecord(value: unknown, what: string): Raw {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalid(`${what} must be an object`);
  }
  return value as Raw;
}

/** A string field; missing and null both mean absent. */
function optionalString(raw: Raw, key: string, what: string): string | undefined {
  const value = raw[key] ?? undefined;
  if (value !== undefined && typeof value !== "string") {
    throw invalid(`${what}.${key} must be a string`);
  }
  return value;
}

function requiredString(raw: Raw, key: string, what: string): string {
  const value = optionalString(raw, key, what);
  if (value === undefined) throw invalid(`${what}.${key} is required`);
  return value;
}

function isOneOf<T extends string>(value: unknown, options: Record<string, T>): value is T {
  return typeof value === "string" && (Object.values(options) as string[]).includes(value);
}

/** All roles, in the order a conversation usually introduces them. */
export const AllRoles: readonly Role[] = [
  Role.SYSTEM,
  Role.DEVELOPER,
  Role.USER,
  Role.ASSISTANT,
  Role.TOOL,
];

export function isRole(value: unknown): value is Role {
  return isOneOf(value, Role);
}

/** Drops keys whose value is undefined, so they are absent from the JSON, as upstream does. */
function compact(value: Record<string, JsonValue | undefined>): JsonObject {
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, JsonValue] => entry[1] !== undefined),
  );
}

export class Author {
  constructor(
    readonly role: Role,
    readonly name?: string,
  ) {}

  static new(role: Role, name: string): Author {
    return new Author(role, name);
  }
}

export class TextContent {
  readonly type = "text";
  constructor(readonly text: string) {}

  toDict(): JsonObject {
    return { type: "text", text: this.text };
  }
}

/**
 * serde_json's recursion limit. Upstream applies it to the whole message JSON, so it rejects
 * schemas from about 120 levels; this package applies it to the schema alone (U15).
 */
const MAX_SCHEMA_DEPTH = 128;

function schemaTooDeep(): HarmonyError {
  return new HarmonyError(
    "SCHEMA_TOO_DEEP",
    `Tool schema nests objects and arrays more than ${MAX_SCHEMA_DEPTH} levels deep`,
  );
}

/**
 * How many levels of objects and arrays a value nests, given that it sits `depth` levels down.
 * Throws if it contains itself or reaches past MAX_SCHEMA_DEPTH. Heights are memoized so this
 * check stays linear when a schema built in JS shares one object in many places; rendering such a
 * schema still visits each place.
 */
function nestingHeight(
  value: JsonValue,
  depth: number,
  open: Set<object>,
  heights: Map<object, number>,
): number {
  if (typeof value !== "object" || value === null) return 0;
  let height = heights.get(value);
  if (height === undefined) {
    if (open.has(value)) throw new HarmonyError("SCHEMA_CYCLE", "Tool schema contains itself");
    if (depth === MAX_SCHEMA_DEPTH) throw schemaTooDeep();
    open.add(value);
    let deepestChild = 0;
    for (const child of Array.isArray(value) ? value : Object.values(value)) {
      deepestChild = Math.max(deepestChild, nestingHeight(child, depth + 1, open, heights));
    }
    open.delete(value);
    height = deepestChild + 1;
    heights.set(value, height);
  }
  if (depth + height > MAX_SCHEMA_DEPTH) throw schemaTooDeep();
  return height;
}

/** Throws `SCHEMA_CYCLE` or `SCHEMA_TOO_DEEP` for a schema the renderer cannot walk (U15). */
export function checkSchemaNesting(schema: JsonValue): void {
  nestingHeight(schema, 0, new Set(), new Map());
}

export class ToolDescription {
  readonly parameters: JsonObject | undefined;

  constructor(
    readonly name: string,
    readonly description: string,
    parameters?: JsonObject,
  ) {
    if (parameters !== undefined) checkSchemaNesting(parameters);
    this.parameters = parameters === undefined ? undefined : structuredClone(parameters);
  }

  static new(name: string, description: string, parameters?: JsonObject): ToolDescription {
    return new ToolDescription(name, description, parameters);
  }

  toDict(): JsonObject {
    return compact({
      name: this.name,
      description: this.description,
      parameters: this.parameters === undefined ? undefined : structuredClone(this.parameters),
    });
  }

  static fromDict(value: unknown): ToolDescription {
    const raw = asRecord(value, "tool");
    const parameters = raw["parameters"] ?? undefined;
    return new ToolDescription(
      requiredString(raw, "name", "tool"),
      requiredString(raw, "description", "tool"),
      parameters === undefined
        ? undefined
        : (asRecord(parameters, "tool.parameters") as JsonObject),
    );
  }
}

export class ChannelConfig {
  readonly validChannels: readonly string[];

  constructor(
    validChannels: readonly string[],
    readonly channelRequired: boolean,
  ) {
    this.validChannels = [...validChannels];
  }

  static requireChannels(channels: readonly string[]): ChannelConfig {
    return new ChannelConfig(channels, true);
  }

  toDict(): JsonObject {
    return { valid_channels: [...this.validChannels], channel_required: this.channelRequired };
  }

  static fromDict(value: unknown): ChannelConfig {
    const raw = asRecord(value, "channel_config");
    const channels = raw["valid_channels"];
    if (!Array.isArray(channels) || !channels.every((c) => typeof c === "string")) {
      throw invalid("channel_config.valid_channels must be a list of strings");
    }
    const required = raw["channel_required"];
    if (typeof required !== "boolean") {
      throw invalid("channel_config.channel_required must be a boolean");
    }
    return new ChannelConfig(channels, required);
  }
}

const BROWSER_DESCRIPTION =
  "Tool for browsing.\nThe `cursor` appears in brackets before each browsing display: `[{cursor}]`.\nCite information from the tool using the following format:\n`【{cursor}†L{line_start}(-L{line_end})?】`, for example: `【6†L9-L11】` or `【8†L3】`.\nDo not quote more than 10 words directly from the tool output.\nsources=web (default: web)";
const PYTHON_DESCRIPTION =
  "Use this tool to execute Python code in your chain of thought. The code will not be shown to the user. This tool should be used for internal reasoning, but not for code that is intended to be visible to the user (e.g. when creating plots, tables, or files).\n\nWhen you send a message containing Python code to python, it will be executed in a stateful Jupyter notebook environment. python will respond with the output of the execution or time out after 120.0 seconds. The drive at '/mnt/data' can be used to save and persist user files. Internet access for this session is UNKNOWN. Depends on the cluster.";

function browserTools(): ToolDescription[] {
  return [
    new ToolDescription(
      "search",
      "Searches for information related to `query` and displays `topn` results.",
      {
        type: "object",
        properties: {
          query: { type: "string" },
          topn: { type: "number", default: 10 },
          source: { type: "string" },
        },
        required: ["query"],
      },
    ),
    new ToolDescription(
      "open",
      "Opens the link `id` from the page indicated by `cursor` starting at line number `loc`, showing `num_lines` lines.\nValid link ids are displayed with the formatting: `【{id}†.*】`.\nIf `cursor` is not provided, the most recent page is implied.\nIf `id` is a string, it is treated as a fully qualified URL associated with `source`.\nIf `loc` is not provided, the viewport will be positioned at the beginning of the document or centered on the most relevant passage, if available.\nUse this function without `id` to scroll to a new location of an opened page.",
      {
        type: "object",
        properties: {
          id: { type: ["number", "string"], default: -1 },
          cursor: { type: "number", default: -1 },
          loc: { type: "number", default: -1 },
          num_lines: { type: "number", default: -1 },
          view_source: { type: "boolean", default: false },
          source: { type: "string" },
        },
      },
    ),
    new ToolDescription(
      "find",
      "Finds exact matches of `pattern` in the current page, or the page given by `cursor`.",
      {
        type: "object",
        properties: { pattern: { type: "string" }, cursor: { type: "number", default: -1 } },
        required: ["pattern"],
      },
    ),
  ];
}

export class ToolNamespaceConfig {
  readonly tools: readonly ToolDescription[];

  constructor(
    readonly name: string,
    readonly description: string | undefined,
    tools: readonly ToolDescription[],
  ) {
    this.tools = [...tools];
  }

  static new(
    name: string,
    description: string | undefined,
    tools: readonly ToolDescription[],
  ): ToolNamespaceConfig {
    return new ToolNamespaceConfig(name, description, tools);
  }

  /** Upstream's built-in browser tool namespace. */
  static browser(): ToolNamespaceConfig {
    return new ToolNamespaceConfig("browser", BROWSER_DESCRIPTION, browserTools());
  }

  /** Upstream's built-in python tool namespace. */
  static python(): ToolNamespaceConfig {
    return new ToolNamespaceConfig("python", PYTHON_DESCRIPTION, []);
  }

  toDict(): JsonObject {
    return compact({
      name: this.name,
      description: this.description,
      tools: this.tools.map((t) => t.toDict()),
    });
  }

  static fromDict(value: unknown): ToolNamespaceConfig {
    const raw = asRecord(value, "tool namespace");
    const name = requiredString(raw, "name", "tool namespace");
    const tools = raw["tools"];
    if (!Array.isArray(tools)) throw invalid(`tool namespace ${name} needs a tools list`);
    return new ToolNamespaceConfig(
      name,
      optionalString(raw, "description", "tool namespace"),
      tools.map((t) => ToolDescription.fromDict(t)),
    );
  }
}

/**
 * Tool namespaces keyed by name. `toDict` keeps insertion order, as upstream Python's `to_dict`
 * does; upstream renders them sorted by name (a Rust BTreeMap), and so must our renderer.
 */
export type ToolNamespaces = ReadonlyMap<string, ToolNamespaceConfig>;

function withNamespace(
  tools: ToolNamespaces | undefined,
  config: ToolNamespaceConfig,
): ToolNamespaces {
  return new Map(tools).set(config.name, config);
}

function toolsToDict(tools: ToolNamespaces | undefined): JsonObject | undefined {
  if (tools === undefined) return undefined;
  return Object.fromEntries([...tools].map(([name, config]) => [name, config.toDict()]));
}

function toolsFromDict(value: unknown): ToolNamespaces | undefined {
  if (value === undefined || value === null) return undefined;
  const raw = asRecord(value, "tools");
  return new Map(
    Object.entries(raw).map(([name, config]) => [name, ToolNamespaceConfig.fromDict(config)]),
  );
}

export type SystemContentFields = {
  modelIdentity?: string;
  reasoningEffort?: ReasoningEffort;
  conversationStartDate?: string;
  knowledgeCutoff?: string;
  channelConfig?: ChannelConfig;
  tools?: ToolNamespaces;
};

/** Upstream's `SystemContent::default()`. */
const SYSTEM_DEFAULTS: SystemContentFields = {
  modelIdentity: "You are ChatGPT, a large language model trained by OpenAI.",
  reasoningEffort: ReasoningEffort.MEDIUM,
  knowledgeCutoff: "2024-06",
  channelConfig: ChannelConfig.requireChannels(["analysis", "commentary", "final"]),
};

/**
 * Content of a system message. The constructor takes exactly the fields given (an omitted field
 * is absent); `SystemContent.new()` starts from upstream's defaults.
 */
export class SystemContent {
  readonly type = "system_content";
  readonly modelIdentity: string | undefined;
  readonly reasoningEffort: ReasoningEffort | undefined;
  readonly conversationStartDate: string | undefined;
  readonly knowledgeCutoff: string | undefined;
  readonly channelConfig: ChannelConfig | undefined;
  readonly tools: ToolNamespaces | undefined;

  constructor(fields: SystemContentFields = {}) {
    this.modelIdentity = fields.modelIdentity;
    this.reasoningEffort = fields.reasoningEffort;
    this.conversationStartDate = fields.conversationStartDate;
    this.knowledgeCutoff = fields.knowledgeCutoff;
    this.channelConfig = fields.channelConfig;
    this.tools = fields.tools === undefined ? undefined : new Map(fields.tools);
  }

  static new(): SystemContent {
    return new SystemContent(SYSTEM_DEFAULTS);
  }

  private with(patch: SystemContentFields): SystemContent {
    return new SystemContent({ ...this.fields(), ...patch });
  }

  private fields(): SystemContentFields {
    const fields: SystemContentFields = {};
    if (this.modelIdentity !== undefined) fields.modelIdentity = this.modelIdentity;
    if (this.reasoningEffort !== undefined) fields.reasoningEffort = this.reasoningEffort;
    if (this.conversationStartDate !== undefined) {
      fields.conversationStartDate = this.conversationStartDate;
    }
    if (this.knowledgeCutoff !== undefined) fields.knowledgeCutoff = this.knowledgeCutoff;
    if (this.channelConfig !== undefined) fields.channelConfig = this.channelConfig;
    if (this.tools !== undefined) fields.tools = this.tools;
    return fields;
  }

  withModelIdentity(modelIdentity: string): SystemContent {
    return this.with({ modelIdentity });
  }

  withReasoningEffort(reasoningEffort: ReasoningEffort): SystemContent {
    return this.with({ reasoningEffort });
  }

  withConversationStartDate(conversationStartDate: string): SystemContent {
    return this.with({ conversationStartDate });
  }

  withKnowledgeCutoff(knowledgeCutoff: string): SystemContent {
    return this.with({ knowledgeCutoff });
  }

  withChannelConfig(channelConfig: ChannelConfig): SystemContent {
    return this.with({ channelConfig });
  }

  withRequiredChannels(channels: readonly string[]): SystemContent {
    return this.with({ channelConfig: ChannelConfig.requireChannels(channels) });
  }

  withTools(config: ToolNamespaceConfig): SystemContent {
    return this.with({ tools: withNamespace(this.tools, config) });
  }

  withBrowserTool(): SystemContent {
    return this.withTools(ToolNamespaceConfig.browser());
  }

  withPythonTool(): SystemContent {
    return this.withTools(ToolNamespaceConfig.python());
  }

  toDict(): JsonObject {
    return compact({
      model_identity: this.modelIdentity,
      reasoning_effort: this.reasoningEffort,
      conversation_start_date: this.conversationStartDate,
      knowledge_cutoff: this.knowledgeCutoff,
      channel_config: this.channelConfig?.toDict(),
      tools: toolsToDict(this.tools),
      type: "system_content",
    });
  }

  /**
   * Reads upstream's JSON. A missing or null field is absent, as in upstream's Rust core; upstream
   * Python's `from_dict` instead restores defaults for fields its own `to_dict` dropped.
   */
  static fromDict(value: unknown): SystemContent {
    const raw = asRecord(value, "system_content");
    const effort = raw["reasoning_effort"] ?? undefined;
    if (effort !== undefined && !isOneOf(effort, ReasoningEffort)) {
      throw invalid(`unknown reasoning_effort ${JSON.stringify(effort)}`);
    }
    const channelConfig = raw["channel_config"] ?? undefined;
    const fields: SystemContentFields = {};
    const text = (key: string) => optionalString(raw, key, "system_content");
    const modelIdentity = text("model_identity");
    const conversationStartDate = text("conversation_start_date");
    const knowledgeCutoff = text("knowledge_cutoff");
    const tools = toolsFromDict(raw["tools"]);
    if (modelIdentity !== undefined) fields.modelIdentity = modelIdentity;
    if (effort !== undefined) fields.reasoningEffort = effort;
    if (conversationStartDate !== undefined) fields.conversationStartDate = conversationStartDate;
    if (knowledgeCutoff !== undefined) fields.knowledgeCutoff = knowledgeCutoff;
    if (channelConfig !== undefined) fields.channelConfig = ChannelConfig.fromDict(channelConfig);
    if (tools !== undefined) fields.tools = tools;
    return new SystemContent(fields);
  }
}

export type DeveloperContentFields = { instructions?: string; tools?: ToolNamespaces };

/** Content of a developer message: instructions and the tools the developer provides. */
export class DeveloperContent {
  readonly type = "developer_content";
  readonly instructions: string | undefined;
  readonly tools: ToolNamespaces | undefined;

  constructor(fields: DeveloperContentFields = {}) {
    this.instructions = fields.instructions;
    this.tools = fields.tools === undefined ? undefined : new Map(fields.tools);
  }

  static new(): DeveloperContent {
    return new DeveloperContent();
  }

  private with(patch: DeveloperContentFields): DeveloperContent {
    const fields: DeveloperContentFields = {};
    if (this.instructions !== undefined) fields.instructions = this.instructions;
    if (this.tools !== undefined) fields.tools = this.tools;
    return new DeveloperContent({ ...fields, ...patch });
  }

  withInstructions(instructions: string): DeveloperContent {
    return this.with({ instructions });
  }

  withTools(config: ToolNamespaceConfig): DeveloperContent {
    return this.with({ tools: withNamespace(this.tools, config) });
  }

  /** Adds the `functions` namespace, the one gpt-oss calls on the commentary channel. */
  withFunctionTools(tools: readonly ToolDescription[]): DeveloperContent {
    return this.withTools(new ToolNamespaceConfig("functions", undefined, tools));
  }

  toDict(): JsonObject {
    return compact({
      instructions: this.instructions,
      tools: toolsToDict(this.tools),
      type: "developer_content",
    });
  }

  static fromDict(value: unknown): DeveloperContent {
    const raw = asRecord(value, "developer_content");
    const fields: DeveloperContentFields = {};
    const instructions = optionalString(raw, "instructions", "developer_content");
    const tools = toolsFromDict(raw["tools"]);
    if (instructions !== undefined) fields.instructions = instructions;
    if (tools !== undefined) fields.tools = tools;
    return new DeveloperContent(fields);
  }
}

export type Content = TextContent | SystemContent | DeveloperContent;

function contentFromDict(value: unknown): Content {
  const raw = asRecord(value, "content");
  const type = raw["type"];
  switch (type) {
    case "text":
      return new TextContent(requiredString(raw, "text", "text content"));
    case "system_content":
      return SystemContent.fromDict(raw);
    case "developer_content":
      return DeveloperContent.fromDict(raw);
    default:
      throw invalid(`unknown content type ${JSON.stringify(type)}`);
  }
}

export type MessageFields = {
  author: Author;
  content: readonly Content[];
  channel?: string;
  recipient?: string;
  contentType?: string;
};

export class Message {
  readonly author: Author;
  readonly content: readonly Content[];
  readonly channel: string | undefined;
  readonly recipient: string | undefined;
  readonly contentType: string | undefined;

  constructor(fields: MessageFields) {
    this.author = fields.author;
    this.content = [...fields.content];
    this.channel = fields.channel;
    this.recipient = fields.recipient;
    this.contentType = fields.contentType;
  }

  static fromAuthorAndContent(author: Author, content: string | Content): Message {
    return new Message({
      author,
      content: [typeof content === "string" ? new TextContent(content) : content],
    });
  }

  static fromRoleAndContent(role: Role, content: string | Content): Message {
    return Message.fromAuthorAndContent(new Author(role), content);
  }

  static fromRoleAndContents(role: Role, contents: readonly Content[]): Message {
    return new Message({ author: new Author(role), content: contents });
  }

  private fields(): MessageFields {
    const fields: MessageFields = { author: this.author, content: this.content };
    if (this.channel !== undefined) fields.channel = this.channel;
    if (this.recipient !== undefined) fields.recipient = this.recipient;
    if (this.contentType !== undefined) fields.contentType = this.contentType;
    return fields;
  }

  addingContent(content: string | Content): Message {
    const next = typeof content === "string" ? new TextContent(content) : content;
    return new Message({ ...this.fields(), content: [...this.content, next] });
  }

  withChannel(channel: string): Message {
    return new Message({ ...this.fields(), channel });
  }

  withRecipient(recipient: string): Message {
    return new Message({ ...this.fields(), recipient });
  }

  withContentType(contentType: string): Message {
    return new Message({ ...this.fields(), contentType });
  }

  /** Upstream Python's `Message.to_dict()`: the author's role and name come first. */
  toDict(): JsonObject {
    return compact({
      role: this.author.role,
      name: this.author.name ?? null,
      content: this.content.map((c) => c.toDict()),
      channel: this.channel,
      recipient: this.recipient,
      content_type: this.contentType,
    });
  }

  toJSON(): JsonObject {
    return this.toDict();
  }

  /** Reads upstream's message JSON, including the Rust form where content is a plain string. */
  static fromDict(value: unknown): Message {
    const raw = asRecord(value, "message");
    const role = raw["role"];
    if (!isOneOf(role, Role)) {
      throw new HarmonyError("UNKNOWN_ROLE", `Unknown role: ${JSON.stringify(role)}`, { role });
    }
    const content = raw["content"];
    let contents: Content[];
    if (typeof content === "string") contents = [new TextContent(content)];
    else if (Array.isArray(content)) contents = content.map(contentFromDict);
    else throw invalid("message content must be a string or a list");
    const fields: MessageFields = {
      author: new Author(role, optionalString(raw, "name", "message")),
      content: contents,
    };
    const channel = optionalString(raw, "channel", "message");
    const recipient = optionalString(raw, "recipient", "message");
    const contentType = optionalString(raw, "content_type", "message");
    if (channel !== undefined) fields.channel = channel;
    if (recipient !== undefined) fields.recipient = recipient;
    if (contentType !== undefined) fields.contentType = contentType;
    return new Message(fields);
  }
}

export class Conversation {
  readonly messages: readonly Message[];

  constructor(messages: readonly Message[]) {
    this.messages = [...messages];
  }

  static fromMessages(messages: readonly Message[]): Conversation {
    return new Conversation(messages);
  }

  [Symbol.iterator](): Iterator<Message> {
    return this.messages[Symbol.iterator]();
  }

  toDict(): { messages: JsonObject[] } {
    return { messages: this.messages.map((m) => m.toDict()) };
  }

  toJSON(): { messages: JsonObject[] } {
    return this.toDict();
  }

  static fromDict(value: unknown): Conversation {
    const messages = asRecord(value, "conversation")["messages"];
    if (!Array.isArray(messages)) throw invalid("conversation.messages must be a list");
    return new Conversation(messages.map((m) => Message.fromDict(m)));
  }

  /** Parses conversation JSON text, such as upstream Python's `Conversation.to_json()`. */
  static fromJson(text: string): Conversation {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (error) {
      throw invalid(`conversation JSON does not parse: ${String(error)}`);
    }
    return Conversation.fromDict(value);
  }
}
