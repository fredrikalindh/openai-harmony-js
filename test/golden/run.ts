import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

export const UPSTREAM_METHODS = [
  "render_conversation_for_completion",
  "render_conversation",
  "render_conversation_for_training",
  "render",
  "parse_messages_from_completion_tokens",
  "encode",
  "decode",
  "decode_utf8",
  "is_special_token",
  "stop_tokens",
  "stop_tokens_for_assistant_actions",
] as const;
export type UpstreamMethod = (typeof UPSTREAM_METHODS)[number];

/** Upstream's JSON shapes; the 2.0 data model slice gives these real types. */
export type ConversationJson = { messages: MessageJson[] };
export type MessageJson = Record<string, unknown>;
type RenderConfigJson = { auto_drop_analysis: boolean } | null;

/** Arguments as upstream's Python wrapper receives them, with defaults applied. */
export type UpstreamArgs = {
  render_conversation_for_completion: {
    conversation: ConversationJson;
    next_turn_role: string;
    config: RenderConfigJson;
  };
  render_conversation: { conversation: ConversationJson; config: RenderConfigJson };
  render_conversation_for_training: { conversation: ConversationJson; config: RenderConfigJson };
  render: {
    message: MessageJson;
    render_options: { conversation_has_function_tools: boolean } | null;
  };
  parse_messages_from_completion_tokens: { tokens: number[]; role: string | null; strict: boolean };
  encode: {
    text: string;
    allowed_special: "all" | string[];
    disallowed_special: "all" | string[];
  };
  decode: { tokens: number[]; errors: string };
  decode_utf8: { tokens: number[] };
  is_special_token: { token: number };
  stop_tokens: Record<string, never>;
  stop_tokens_for_assistant_actions: Record<string, never>;
};

export type Snapshot = {
  state: string;
  current_role: string | null;
  current_channel: string | null;
  current_recipient: string | null;
  current_content_type: string | null;
  current_content: string;
  last_content_delta: string | null;
  state_data: unknown;
  tokens: number[];
};

type RecordedError = { error?: string; error_kind?: string };

export type CallCase = {
  [M in UpstreamMethod]: {
    id: string;
    kind: "call";
    method: M;
    args: UpstreamArgs[M];
    result?: unknown;
  } & RecordedError;
}[UpstreamMethod];

export type StreamStep = { token: number | "eos"; snapshot: Snapshot } & RecordedError;

export type StreamCase = {
  id: string;
  kind: "stream";
  role: string | null;
  strict: boolean;
  steps: StreamStep[];
  messages: MessageJson[];
};

export type GoldenCase = CallCase | StreamCase;
export type GoldenHeader = { upstream: { repository: string; tests: string; package: string } };

/** A streaming parser as the package provides it, seen through upstream's names and shapes. */
export type ParserHandle = {
  process: (token: number) => void;
  processEos: () => void;
  snapshot: () => Snapshot;
  messages: () => MessageJson[];
};

/** What the package under test provides. A missing method or parser means "not implemented yet". */
export type GoldenSubject = {
  methods: { [M in UpstreamMethod]?: (args: UpstreamArgs[M]) => unknown };
  createParser?: (role: string | null, strict: boolean) => ParserHandle;
};

export const CASES_URL = new URL("./cases.jsonl", import.meta.url);

export function loadGolden(url: URL = CASES_URL): { header: GoldenHeader; cases: GoldenCase[] } {
  const [header, ...cases] = readFileSync(url, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as unknown);
  return { header: header as GoldenHeader, cases: cases as GoldenCase[] };
}

/** Whether the subject provides what this case exercises. */
export function isImplemented(c: GoldenCase, subject: GoldenSubject): boolean {
  return c.kind === "call"
    ? subject.methods[c.method] !== undefined
    : subject.createParser !== undefined;
}

function show(value: unknown): string {
  const text = value === undefined ? "nothing" : JSON.stringify(value);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

function describeDifference(expected: unknown, actual: unknown): string {
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const index = expected.findIndex((item, i) => !isDeepStrictEqual(item, actual[i]));
    const at = index === -1 ? Math.min(expected.length, actual.length) : index;
    return `first difference at index ${at} (expected length ${expected.length}, got ${actual.length}): expected ${show(expected[at])}, got ${show(actual[at])}`;
  }
  return `expected ${show(expected)}, got ${show(actual)}`;
}

function codeOf(error: unknown): string {
  const code =
    typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : `a non-HarmonyError (${String(error)})`;
}

/** Compares a thrown error (or none) with what upstream did. */
function compareError(
  recorded: RecordedError,
  thrown: unknown,
  threw: boolean,
): string | undefined {
  if (recorded.error_kind === undefined) {
    return threw ? `threw ${codeOf(thrown)}: ${String(thrown)}` : undefined;
  }
  if (!threw) {
    return `did not throw, but upstream raised ${recorded.error_kind}: ${recorded.error ?? ""}`;
  }
  const code = codeOf(thrown);
  return code === recorded.error_kind
    ? undefined
    : `threw ${code}, but upstream raised ${recorded.error_kind}: ${recorded.error ?? ""}`;
}

function runCall(c: CallCase, subject: GoldenSubject): string | undefined {
  const method = subject.methods[c.method] as ((args: unknown) => unknown) | undefined;
  if (method === undefined) return `${c.method} is not implemented`;
  let result: unknown;
  try {
    result = method(c.args);
  } catch (error) {
    return compareError(c, error, true);
  }
  const errorProblem = compareError(c, undefined, false);
  if (errorProblem !== undefined) return errorProblem;
  return isDeepStrictEqual(result, c.result) ? undefined : describeDifference(c.result, result);
}

export type RunOptions = {
  /**
   * Upstream errors this package fixes, by error kind. At a step where upstream raised one, the
   * package must not throw, the check judges its state, and the comparison ends there.
   */
  fixedUpstreamErrors?: Partial<Record<string, (snapshot: Snapshot) => string | undefined>>;
};

function runStream(c: StreamCase, subject: GoldenSubject, options: RunOptions): string | undefined {
  if (subject.createParser === undefined) return "the streaming parser is not implemented";
  const parser = subject.createParser(c.role, c.strict);
  for (const [i, step] of c.steps.entries()) {
    const at = `step ${i} (token ${String(step.token)})`;
    let thrown: unknown;
    let threw = false;
    try {
      if (step.token === "eos") parser.processEos();
      else parser.process(step.token);
    } catch (error) {
      thrown = error;
      threw = true;
    }
    const fix =
      step.error_kind === undefined ? undefined : options.fixedUpstreamErrors?.[step.error_kind];
    if (fix !== undefined) {
      if (threw)
        return `${at}: threw ${codeOf(thrown)} where upstream's ${step.error_kind ?? ""} is fixed`;
      const problem = fix(parser.snapshot());
      return problem === undefined ? undefined : `${at}: ${problem}`;
    }
    const errorProblem = compareError(step, thrown, threw);
    if (errorProblem !== undefined) return `${at}: ${errorProblem}`;
    const snapshot = parser.snapshot();
    if (!isDeepStrictEqual(snapshot, step.snapshot)) {
      return `${at}: ${describeDifference(step.snapshot, snapshot)}`;
    }
  }
  const messages = parser.messages();
  return isDeepStrictEqual(messages, c.messages)
    ? undefined
    : `messages: ${describeDifference(c.messages, messages)}`;
}

/** Returns why the package differs from upstream's recording, or undefined when it matches. */
export function runCase(
  c: GoldenCase,
  subject: GoldenSubject,
  options: RunOptions = {},
): string | undefined {
  return c.kind === "call" ? runCall(c, subject) : runStream(c, subject, options);
}
