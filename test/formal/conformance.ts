import { readFileSync } from "node:fs";

import { HarmonyEncodingName, Role, StreamableParser, loadHarmonyEncoding } from "../../src/index";
import { isTokenId } from "../../src/tokenizer/index";
import { loadGolden, type GoldenCase } from "../golden/run";

/**
 * Trace conformance between the TypeScript parser and spec/StreamableParser.tla: each parser
 * step is described in the model's edge format, and every step must be one the model allows.
 */

const enc = loadHarmonyEncoding(HarmonyEncodingName.HARMONY_GPT_OSS);
const special = (text: string) => {
  const token = enc.encode(text, { allowedSpecial: "all" })[0];
  if (token === undefined) throw new Error(`no token for ${text}`);
  return token;
};
const START = special("<|start|>");
const MESSAGE = special("<|message|>");
const STOPS = new Set(enc.stopTokens());

/**
 * The model's error labels: every header failure is one label, whatever the header said.
 * Recovering a non-strict header decodes it without the "could not decode header" wrapper,
 * as upstream does, so decoding errors are header failures too.
 */
const ERROR_LABELS: Record<string, string> = {
  EXPECTED_START: "EXPECTED_START",
  UNEXPECTED_EOS_IN_HEADER: "UNEXPECTED_EOS_IN_HEADER",
  HEADER_TRAILING_TOKENS: "HEADER",
  EMPTY_CHANNEL: "HEADER",
  MISSING_ROLE: "HEADER",
  INVALID_HEADER: "HEADER",
  INVALID_UTF8: "HEADER",
  INVALID_TOKEN: "HEADER",
};

export type Stream = { source: string; role: Role | null; strict: boolean; tokens: number[] };

/** One parser step: where it was, what it read, where it went, what it emitted or raised. */
export type TraceStep = {
  index: number;
  from: string;
  cls: string;
  to: string;
  emitted: number;
  error: string;
};

export function modelEdges(): Set<string> {
  const text = readFileSync(new URL("../../spec/edges.txt", import.meta.url), "utf8");
  return new Set(text.split("\n").filter((line) => line !== ""));
}

function tokenClass(token: number | "eos"): string {
  if (token === "eos") return "eos";
  if (token === START) return "start";
  if (token === MESSAGE) return "message";
  return STOPS.has(token) ? "stop" : "other";
}

/** The parser's position as the model shows it. */
function position(parser: StreamableParser): string {
  const data = parser.stateData;
  const role =
    data.state === "Content" ? "-" : parser.currentRole === undefined ? "norole" : "role";
  const header =
    data.state === "Header" ? (data.header_tokens.length === 0 ? "empty" : "text") : "-";
  return `${data.state}/${role}/${header}`;
}

/** Runs the parser over a stream and its end, until the end or a step that throws. */
export function trace(stream: Stream): { steps: TraceStep[]; parser: StreamableParser } {
  const parser = new StreamableParser(enc, stream.role, { strict: stream.strict });
  const steps: TraceStep[] = [];
  for (const [index, token] of [...stream.tokens, "eos" as const].entries()) {
    const from = position(parser);
    const before = parser.messages.length;
    let error = "none";
    try {
      if (token === "eos") parser.processEos();
      else parser.process(token);
    } catch (thrown) {
      const code = String((thrown as { code?: unknown }).code);
      error = ERROR_LABELS[code] ?? `unexpected ${code}`;
    }
    const emitted = parser.messages.length - before;
    steps.push({ index, from, cls: tokenClass(token), to: position(parser), emitted, error });
    if (error !== "none" || token === "eos") break;
  }
  return { steps, parser };
}

export function edgeOf(stream: Stream, step: TraceStep): string {
  const mode = stream.strict ? "strict" : "lenient";
  return `${mode} ${step.from} ${step.cls} -> ${step.to} emit=${step.emitted} error=${step.error}`;
}

const lossy = new TextDecoder("utf-8", { ignoreBOM: true });

/** A body's text, with each id that has no bytes read as one U+FFFD (divergence U12). */
function bodyText(tokens: number[]): string {
  const runs: Uint8Array[][] = [[]];
  for (const token of tokens) {
    let bytes: Uint8Array | undefined;
    try {
      bytes = enc.decodeBytes([token]);
    } catch {
      bytes = undefined;
    }
    if (bytes === undefined) runs.push([]);
    else runs.at(-1)?.push(bytes);
  }
  return runs.map((run) => lossy.decode(Buffer.concat(run))).join("\ufffd");
}

/**
 * The model carries no text, so this checks it on the real stream: every message a body's end
 * emits holds exactly the text of the tokens between its `<|message|>` and that end.
 */
export function bodyProblems(
  stream: Stream,
  steps: TraceStep[],
  parser: StreamableParser,
): string[] {
  const problems: string[] = [];
  const messages = parser.messages;
  let emittedSoFar = 0;
  let bodyStart = -1;
  for (const step of steps) {
    if (step.from.startsWith("Header") && step.to.startsWith("Content")) bodyStart = step.index + 1;
    if (step.from.startsWith("Content") && step.emitted === 1) {
      const content = messages[emittedSoFar]?.content[0];
      const expected = bodyText(stream.tokens.slice(bodyStart, step.index));
      if (content?.type !== "text" || content.text !== expected) {
        problems.push(
          `${stream.source}: the message ended at token ${step.index} is not its body's text`,
        );
      }
    }
    emittedSoFar += step.emitted;
  }
  return problems;
}

/**
 * The tokens before the first value that is not a token id. The parser rejects such a value
 * before taking any step (divergence U13), and the model reads only token ids.
 */
function tokenIdsOnly(values: number[]): number[] {
  const firstBad = values.findIndex((value) => !isTokenId(value));
  return firstBad === -1 ? values : values.slice(0, firstBad);
}

function streamsFrom(cases: GoldenCase[], label: string): Stream[] {
  return cases.flatMap((c): Stream[] => {
    const source = `${label} ${c.id}`;
    if (c.kind === "stream") {
      const tokens = tokenIdsOnly(c.steps.flatMap((s) => (s.token === "eos" ? [] : [s.token])));
      return [{ source, role: c.role as Role | null, strict: c.strict, tokens }];
    }
    if (c.method !== "parse_messages_from_completion_tokens") return [];
    return [
      { source, role: c.args.role as Role | null, strict: c.args.strict, tokens: c.args.tokens },
    ];
  });
}

export function goldenStreams(): Stream[] {
  return streamsFrom(loadGolden().cases, "golden");
}

export function fuzzStreams(): Stream[] {
  return streamsFrom(loadGolden(new URL("../fuzz/corpus.jsonl", import.meta.url)).cases, "fuzz");
}

/**
 * Every stream of up to `maxLength` tokens over one token for each way a token can change what
 * the parser does, in both modes, with and without an initial role.
 */
export function exhaustiveStreams(maxLength: number): Stream[] {
  const alphabet = [
    START,
    MESSAGE,
    special("<|end|>"),
    special("<|channel|>"), // a header of only a channel marker fails to parse
    ...enc.encodeOrdinary("assistant"), // a role name, so headers parse
    ...enc.encodeOrdinary(" "), // a blank header holds no recoverable message
    172, // the lone byte 0xF0, which never decodes on its own
  ];
  let layer: number[][] = [[]];
  const sequences: number[][] = [[]];
  for (let length = 1; length <= maxLength; length += 1) {
    layer = layer.flatMap((prefix) => alphabet.map((token) => [...prefix, token]));
    sequences.push(...layer);
  }
  return sequences.flatMap((tokens) =>
    [true, false].flatMap((strict) =>
      [null, Role.ASSISTANT].map((role) => ({
        source: `exhaustive [${tokens.join(",")}] strict=${strict} role=${role ?? "none"}`,
        role,
        strict,
        tokens,
      })),
    ),
  );
}
