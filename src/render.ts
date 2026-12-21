import type {
  Content,
  Conversation,
  DeveloperContent,
  JsonValue,
  Message,
  Role,
  SystemContent,
  ToolNamespaces,
} from "./chat.js";
import { checkSchemaNesting } from "./chat.js";
import { HarmonyError } from "./errors.js";
import { formattingTokenId } from "./formatting.js";
import { appendAll, encodeOrdinary } from "./tokenizer/index.js";

/**
 * Rendering of messages into `o200k_harmony` token ids, ported from upstream `src/encoding.rs`.
 * Text is encoded in the same separate pieces upstream encodes it in (role, `:name`,
 * ` to=recipient`, channel, content type, each content), because token boundaries depend on
 * where the pieces start. Like upstream's `render_into`, every helper appends to one output
 * array.
 */

export type RenderOptions = {
  /** Adds the "Calls to these tools must go to the commentary channel" line to system content. */
  conversationHasFunctionTools?: boolean;
};

export type RenderConversationConfig = {
  /**
   * Drops analysis messages before the first `final` message when the last assistant message
   * is `final`. Default true. This follows upstream's code, which keeps analysis from middle
   * turns, rather than its docs (divergence U04, matched on purpose).
   */
  autoDropAnalysis?: boolean;
};

const REASONING_EFFORT_TEXT = { Low: "low", Medium: "medium", High: "high" } as const;

/** Rust's `str::lines()`: a line ends at "\n" or "\r\n"; a final empty line is dropped. */
function rustLines(text: string): string[] {
  const parts = text.split("\n");
  const last = parts.pop() ?? "";
  const lines = parts.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  if (last !== "") lines.push(last);
  return lines;
}

/** Orders strings by code point, which is the UTF-8 byte order Rust's BTreeMap uses. */
function compareCodePoints(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const left = a.codePointAt(i) ?? 0;
    const right = b.codePointAt(j) ?? 0;
    if (left !== right) return left - right;
    i += left > 0xffff ? 2 : 1;
    j += right > 0xffff ? 2 : 1;
  }
  return a.length - i - (b.length - j);
}

/**
 * A number as serde_json's `Display` prints it: integers as digits, other numbers in ryu's
 * layout (`1e16`, `1000000000000000.0`, `0.00001`, `1e-6`, `-0.0`). A JS number cannot tell
 * `1.0` from `1`, so integral values print as integers (limitation L01).
 */
function serdeNumber(n: number): string {
  if (!Number.isFinite(n)) return "null";
  if (Object.is(n, -0)) return "-0.0";
  if (Number.isInteger(n) && n > -(2 ** 63) && n < 2 ** 64) return BigInt(n).toString();
  const [mantissa = "", exponent = "0"] = n.toExponential().split("e");
  const sign = mantissa.startsWith("-") ? "-" : "";
  const digits = mantissa.replace("-", "").replace(".", "");
  const point = Number(exponent) + 1; // digits[0..point] come before the decimal point
  const zeros = point - digits.length;
  let out: string;
  if (zeros >= 0 && point <= 16) out = `${digits}${"0".repeat(zeros)}.0`;
  else if (point > 0 && point <= 16) out = `${digits.slice(0, point)}.${digits.slice(point)}`;
  else if (point > -5 && point <= 0) out = `0.${"0".repeat(-point)}${digits}`;
  else if (digits.length === 1) out = `${digits}e${point - 1}`;
  else out = `${digits.slice(0, 1)}.${digits.slice(1)}e${point - 1}`;
  return sign + out;
}

/** serde_json's compact `Display` of a value. */
function display(value: JsonValue): string {
  if (typeof value === "number") return serdeNumber(value);
  if (Array.isArray(value)) return `[${value.map(display).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}:${display(v)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

/** serde_json's `Value::get`: a key of an object, or undefined for anything else. */
function get(value: JsonValue | undefined, key: string): JsonValue | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined;
}

function asString(value: JsonValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function isEnum(schema: JsonValue): boolean {
  const values = get(schema, "enum");
  return Array.isArray(values) && values.length > 0;
}

function withNullable(typeText: string, schema: JsonValue): string {
  const nullable = get(schema, "nullable") === true;
  return nullable && !typeText.includes("null") ? `${typeText} | null` : typeText;
}

/**
 * The default comment of a schema-level `oneOf` variant. Quirk kept from upstream (U07): a string
 * default of an enum prints JSON-quoted here, but unquoted at property level.
 */
function topLevelDefaultComment(value: JsonValue, schema: JsonValue): string {
  return typeof value === "string" && !isEnum(schema)
    ? `default: "${value}"`
    : `default: ${display(value)}`;
}

/** The default comment at property level. Quirk kept from upstream (U07): enum strings unquoted. */
function propertyDefaultComment(value: JsonValue, schema: JsonValue): string {
  if (typeof value === "string")
    return isEnum(schema) ? `default: ${value}` : `default: "${value}"`;
  return `default: ${display(value)}`;
}

/** One `oneOf` variant: `{type} // {comments}`, with the given rule for its default comment. */
function variantLine(
  variant: JsonValue,
  indent: string,
  description: string | undefined,
  defaultComment: (value: JsonValue, schema: JsonValue) => string,
): string {
  let out = withNullable(schemaText(variant, `${indent}   `), variant);
  const trailing: string[] = [];
  if (description !== undefined) trailing.push(description);
  const fallback = get(variant, "default");
  if (fallback !== undefined) trailing.push(defaultComment(fallback, variant));
  if (trailing.length > 0) out += ` // ${trailing.join(" ")}`;
  return out;
}

/**
 * Upstream's JSON Schema to TypeScript-like signature renderer. Its quirks are kept on purpose
 * (divergence U07): model prompts depend on these exact bytes. A schema nested too deep or
 * containing itself throws (U15).
 */
export function jsonSchemaToTypescript(schema: JsonValue, indent: string): string {
  checkSchemaNesting(schema);
  return schemaText(schema, indent);
}

function schemaText(schema: JsonValue, indent: string): string {
  const oneOf = get(schema, "oneOf");
  if (Array.isArray(oneOf)) {
    return oneOf
      .map((variant) => {
        const description = asString(get(variant, "description"));
        return `\n${indent} | ${variantLine(variant, indent, description, topLevelDefaultComment)}`;
      })
      .join("");
  }

  const type = get(schema, "type");
  if (Array.isArray(type)) {
    const names = type
      .filter((t): t is string => typeof t === "string")
      .map((t) => (t === "integer" ? "number" : t));
    if (names.length > 0) return names.join(" | ");
  }

  if (typeof type !== "string") return "any";
  switch (type) {
    case "object":
      return objectToTypescript(schema, indent);
    case "string": {
      const values = get(schema, "enum");
      const names = Array.isArray(values)
        ? values.filter((v): v is string => typeof v === "string").map((v) => `"${v}"`)
        : [];
      return names.length > 0 ? names.join(" | ") : "string";
    }
    case "number":
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    case "array": {
      const items = get(schema, "items");
      return items === undefined ? "Array<any>" : `${schemaText(items, indent)}[]`;
    }
    default:
      return "any";
  }
}

function objectToTypescript(schema: JsonValue, indent: string): string {
  let out = "";
  const description = asString(get(schema, "description"));
  if (description !== undefined) out += `${indent}// ${description}\n`;
  out += "{\n";
  const properties = get(schema, "properties");
  if (typeof properties === "object" && properties !== null && !Array.isArray(properties)) {
    const requiredList = get(schema, "required");
    const required = new Set(
      Array.isArray(requiredList)
        ? requiredList.filter((r): r is string => typeof r === "string")
        : [],
    );
    // JS objects list integer-like keys first, so their order can differ from upstream (L02).
    for (const [key, value] of Object.entries(properties)) {
      const optional = required.has(key) ? "" : "?";
      // Quirk kept from upstream (U07): any `oneOf` key, even one that is not a list, hides
      // the property's description and default comments.
      const oneOf = get(value, "oneOf");
      const hasOneOfKey = oneOf !== undefined;
      const propertyDescription = asString(get(value, "description"));
      const title = asString(get(value, "title"));
      if (title !== undefined) out += `${indent}// ${title}\n${indent}//\n`;
      if (!hasOneOfKey && propertyDescription !== undefined) {
        out += `${indent}// ${propertyDescription}\n`;
      }
      const examples = get(value, "examples");
      if (Array.isArray(examples) && examples.length > 0) {
        out += `${indent}// Examples:\n`;
        for (const example of examples) {
          if (typeof example === "string") out += `${indent}// - "${example}"\n`;
        }
      }

      if (Array.isArray(oneOf)) {
        // The description goes above the property unless the first variant repeats it.
        const repeated =
          propertyDescription !== undefined &&
          asString(get(oneOf[0], "description")) === propertyDescription;
        const describedAbove = !repeated && propertyDescription !== undefined;
        if (describedAbove) out += `${indent}// ${propertyDescription}\n`;
        const fallback = get(value, "default");
        if (fallback !== undefined) {
          out += `${indent}// ${propertyDefaultComment(fallback, value)}\n`;
        }
        out += `${indent}${key}${optional}:\n`;
        oneOf.forEach((variant, i) => {
          const own = asString(get(variant, "description"));
          const shown =
            (i === 0 && describedAbove) || own === propertyDescription ? undefined : own;
          out += `${indent} | ${variantLine(variant, indent, shown, propertyDefaultComment)}\n`;
        });
        out += `${indent},\n`;
        continue;
      }

      out += `${indent}${key}${optional}: `;
      out += withNullable(schemaText(value, `${indent}    `), value);
      out += ",";
      const fallback = get(value, "default");
      if (!hasOneOfKey && fallback !== undefined) {
        out += ` // ${propertyDefaultComment(fallback, value)}`;
      }
      out += "\n";
    }
  }
  return `${out}${indent}}`;
}

function toolsSection(tools: ToolNamespaces): string {
  const sections = ["# Tools"];
  const namespaces = [...tools.values()].sort((a, b) => compareCodePoints(a.name, b.name));
  for (const namespace of namespaces) {
    const lines = [`## ${namespace.name}\n`];
    const hasTools = namespace.tools.length > 0;
    for (const line of rustLines(namespace.description ?? "")) {
      lines.push(hasTools ? `// ${line}` : line);
    }
    if (hasTools) {
      lines.push(`namespace ${namespace.name} {\n`);
      for (const tool of namespace.tools) {
        for (const line of rustLines(tool.description)) lines.push(`// ${line}`);
        lines.push(
          tool.parameters === undefined
            ? `type ${tool.name} = () => any;\n`
            : `type ${tool.name} = (_: ${jsonSchemaToTypescript(tool.parameters, "")}) => any;\n`,
        );
      }
      lines.push(`} // namespace ${namespace.name}`);
    }
    sections.push(lines.join("\n"));
  }
  return sections.join("\n\n");
}

function systemText(system: SystemContent, options: RenderOptions): string {
  const sections: string[] = [];
  const top: string[] = [];
  if (system.modelIdentity !== undefined) top.push(system.modelIdentity);
  if (system.knowledgeCutoff !== undefined) top.push(`Knowledge cutoff: ${system.knowledgeCutoff}`);
  if (system.conversationStartDate !== undefined) {
    top.push(`Current date: ${system.conversationStartDate}`);
  }
  if (top.length > 0) sections.push(top.join("\n"));
  if (system.reasoningEffort !== undefined) {
    sections.push(`Reasoning: ${REASONING_EFFORT_TEXT[system.reasoningEffort]}`);
  }
  if (system.tools !== undefined && system.tools.size > 0)
    sections.push(toolsSection(system.tools));
  const channels = system.channelConfig;
  if (channels !== undefined && channels.validChannels.length > 0) {
    let header = `# Valid channels: ${channels.validChannels.join(", ")}.`;
    if (channels.channelRequired) header += " Channel must be included for every message.";
    if (options.conversationHasFunctionTools === true) {
      header += "\nCalls to these tools must go to the commentary channel: 'functions'.";
    }
    sections.push(header);
  }
  return sections.join("\n\n");
}

function developerText(developer: DeveloperContent): string {
  const sections: string[] = [];
  if (developer.instructions !== undefined) sections.push("# Instructions", developer.instructions);
  if (developer.tools !== undefined && developer.tools.size > 0) {
    sections.push(toolsSection(developer.tools));
  }
  return sections.join("\n\n");
}

function contentText(content: Content, message: Message, options: RenderOptions): string {
  switch (content.type) {
    case "text":
      return content.text;
    case "system_content":
      if (message.author.role !== "system") {
        throw new HarmonyError(
          "MISPLACED_SYSTEM_CONTENT",
          `SystemContent may only appear in system messages, found in ${message.author.role}`,
        );
      }
      return systemText(content, options);
    case "developer_content":
      if (message.author.role !== "developer") {
        throw new HarmonyError(
          "MISPLACED_DEVELOPER_CONTENT",
          `DeveloperContent may only appear in developer messages, found in ${message.author.role}`,
        );
      }
      return developerText(content);
    default: {
      const unknown: never = content;
      throw new HarmonyError("UNKNOWN_CONTENT", `Unknown content ${String(unknown)}`);
    }
  }
}

/** The message's recipient; one that addresses everyone counts as none (divergence U03). */
function recipientOf(message: Message): string | undefined {
  return message.recipient === "all" ? undefined : message.recipient;
}

function renderMessageInto(message: Message, options: RenderOptions, out: number[]): void {
  out.push(formattingTokenId("start"));
  const { role, name } = message.author;
  if (role === "tool") {
    if (name === undefined)
      throw new HarmonyError("TOOL_WITHOUT_NAME", "Tools should have a name!");
    appendAll(out, encodeOrdinary(name));
  } else {
    appendAll(out, encodeOrdinary(role));
    if (name !== undefined) appendAll(out, encodeOrdinary(`:${name}`));
  }
  const recipient = recipientOf(message);
  if (recipient !== undefined) appendAll(out, encodeOrdinary(` to=${recipient}`));
  if (message.channel !== undefined) {
    out.push(formattingTokenId("channel"));
    appendAll(out, encodeOrdinary(message.channel));
  }
  if (message.contentType !== undefined) {
    const constrain = "<|constrain|>";
    if (message.contentType.startsWith(constrain)) {
      appendAll(out, encodeOrdinary(" "));
      out.push(formattingTokenId("constrain"));
      const rest = message.contentType.slice(constrain.length);
      if (rest !== "") appendAll(out, encodeOrdinary(rest));
    } else {
      appendAll(out, encodeOrdinary(` ${message.contentType}`));
    }
  }
  out.push(formattingTokenId("message"));
  for (const content of message.content) {
    appendAll(out, encodeOrdinary(contentText(content, message, options)));
  }
  const toTool = role === "assistant" && recipient !== undefined;
  out.push(formattingTokenId(toTool ? "call" : "end"));
}

/** Renders one message: `<|start|>{header}<|message|>{content}<|end|>` (or `<|call|>`). */
export function renderMessage(message: Message, options: RenderOptions = {}): number[] {
  const out: number[] = [];
  renderMessageInto(message, options, out);
  return out;
}

function hasFunctionTools(conversation: Conversation): boolean {
  return conversation.messages.some((message) =>
    message.content.some(
      (content) =>
        content.type === "developer_content" &&
        (content.tools?.get("functions")?.tools.length ?? 0) > 0,
    ),
  );
}

function renderConversationInto(
  conversation: Conversation,
  config: RenderConversationConfig,
  out: number[],
): void {
  const messages = conversation.messages;
  const options: RenderOptions = { conversationHasFunctionTools: hasFunctionTools(conversation) };
  const lastAssistant = [...messages].reverse().find((m) => m.author.role === "assistant");
  const dropAnalysis = (config.autoDropAnalysis ?? true) && lastAssistant?.channel === "final";
  const firstFinal = messages.findIndex((m) => m.channel === "final");
  messages.forEach((message, index) => {
    const dropped = dropAnalysis && index < firstFinal && message.channel === "analysis";
    if (!dropped) renderMessageInto(message, options, out);
  });
}

/** Renders a whole conversation, applying the auto-drop of earlier analysis messages. */
export function renderConversation(
  conversation: Conversation,
  config: RenderConversationConfig = {},
): number[] {
  const out: number[] = [];
  renderConversationInto(conversation, config, out);
  return out;
}

/** Renders a conversation followed by `<|start|>{nextTurnRole}`, ready for sampling. */
export function renderConversationForCompletion(
  conversation: Conversation,
  nextTurnRole: Role,
  config: RenderConversationConfig = {},
): number[] {
  const out: number[] = [];
  renderConversationInto(conversation, config, out);
  out.push(formattingTokenId("start"));
  appendAll(out, encodeOrdinary(nextTurnRole));
  return out;
}

/** Renders a conversation for training: a final assistant message ends with `<|return|>`. */
export function renderConversationForTraining(
  conversation: Conversation,
  config: RenderConversationConfig = {},
): number[] {
  const out = renderConversation(conversation, config);
  const last = conversation.messages[conversation.messages.length - 1];
  if (last?.author.role === "assistant" && last.channel === "final") {
    out[out.length - 1] = formattingTokenId("return");
  }
  return out;
}
