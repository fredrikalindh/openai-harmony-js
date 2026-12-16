import { describe, expect, it } from "vitest";

import {
  loadGolden,
  runCase,
  UPSTREAM_METHODS,
  type GoldenCase,
  type GoldenSubject,
  type MessageJson,
  type ParserHandle,
  type Snapshot,
  type StreamCase,
} from "./golden/run";

const { cases } = loadGolden();
const CALL = 200012;
const END = 200007;

type Mutations = {
  result?: (value: unknown) => unknown;
  snapshot?: (snapshot: Snapshot) => Snapshot;
  errorCode?: (code: string) => string;
  messages?: (messages: MessageJson[]) => MessageJson[];
};

/** Replays upstream's own recordings, optionally passed through mutations. */
function oracle(mutations: Mutations = {}): GoldenSubject {
  const {
    result = (v: unknown) => v,
    snapshot = (s: Snapshot) => s,
    errorCode = (c: string) => c,
    messages = (m: MessageJson[]) => m,
  } = mutations;
  const calls = new Map<string, GoldenCase>();
  const streams: StreamCase[] = [];
  for (const c of cases) {
    if (c.kind === "call") calls.set(JSON.stringify([c.method, c.args]), c);
    else streams.push(c);
  }
  const fail = (kind: string) => Object.assign(new Error(kind), { code: errorCode(kind) });

  const methods: GoldenSubject["methods"] = {};
  for (const method of UPSTREAM_METHODS) {
    methods[method] = (args: unknown) => {
      const c = calls.get(JSON.stringify([method, args]));
      if (c?.kind !== "call") throw new Error("no recording");
      if (c.error_kind !== undefined) throw fail(c.error_kind);
      return result(c.result);
    };
  }

  const createParser = (role: string | null, strict: boolean): ParserHandle => {
    const seen: (number | "eos")[] = [];
    let recorded: StreamCase | undefined;
    const step = (token: number | "eos") => {
      seen.push(token);
      recorded = streams.find(
        (s) =>
          s.role === role && s.strict === strict && seen.every((t, i) => s.steps[i]?.token === t),
      );
      const kind = recorded?.steps[seen.length - 1]?.error_kind;
      if (kind !== undefined) throw fail(kind);
    };
    return {
      process: (token) => {
        step(token);
      },
      processEos: () => {
        step("eos");
      },
      snapshot: () => {
        const s = recorded?.steps[seen.length - 1]?.snapshot;
        if (s === undefined) throw new Error("no recording");
        return snapshot(s);
      },
      messages: () => messages(recorded?.messages ?? []),
    };
  };
  return { methods, createParser };
}

function failingIds(subject: GoldenSubject): string[] {
  return cases.filter((c) => runCase(c, subject) !== undefined).map((c) => c.id);
}

function idsWhere(predicate: (c: GoldenCase) => boolean): string[] {
  return cases.filter(predicate).map((c) => c.id);
}

describe("golden harness", () => {
  it("passes every case when the package behaves exactly like upstream", () => {
    expect(failingIds(oracle())).toEqual([]);
  });

  it("catches a planted regression: <|call|> rendered as <|end|>", () => {
    const swap = (v: unknown) =>
      Array.isArray(v) ? (v as unknown[]).map((t) => (t === CALL ? END : t)) : v;
    const expected = idsWhere(
      (c) =>
        c.kind === "call" &&
        c.method.startsWith("render") &&
        Array.isArray(c.result) &&
        (c.result as unknown[]).includes(CALL),
    );
    expect(expected.length).toBeGreaterThan(0);
    expect(failingIds(oracle({ result: swap }))).toEqual(expect.arrayContaining(expected));
  });

  it("catches a planted regression: the last token of every rendering is wrong", () => {
    const breakLast = (v: unknown) =>
      Array.isArray(v) && v.length > 0 ? [...(v as unknown[]).slice(0, -1), 0] : v;
    const expected = idsWhere(
      (c) => c.kind === "call" && c.method.startsWith("render") && c.error_kind === undefined,
    );
    expect(expected.length).toBeGreaterThan(0);
    expect(failingIds(oracle({ result: breakLast }))).toEqual(expect.arrayContaining(expected));
  });

  it("catches a planted regression: streamed content never updates", () => {
    const expected = idsWhere(
      (c) => c.kind === "stream" && c.steps.some((s) => s.snapshot.current_content !== ""),
    );
    expect(expected.length).toBeGreaterThan(0);
    const failing = failingIds(oracle({ snapshot: (s) => ({ ...s, current_content: "" }) }));
    expect(failing).toEqual(expect.arrayContaining(expected));
  });

  it("catches a planted regression: the right failure with the wrong error code", () => {
    const expected = idsWhere(
      (c) =>
        (c.kind === "call" && c.error_kind !== undefined) ||
        (c.kind === "stream" && c.steps.some((s) => s.error_kind !== undefined)),
    );
    expect(expected.length).toBeGreaterThan(0);
    const failing = failingIds(oracle({ errorCode: () => "SOMETHING_ELSE" }));
    expect(failing).toEqual(expect.arrayContaining(expected));
  });

  it("catches a planted regression: a stream yields one message more than upstream", () => {
    const extra = { role: "assistant", name: null, content: [{ type: "text", text: "extra" }] };
    const failing = failingIds(oracle({ messages: (m) => [...m, extra] }));
    expect(failing).toEqual(idsWhere((c) => c.kind === "stream"));
  });

  it("fails a package that still raises an upstream error it claims to fix", () => {
    const snapshot: Snapshot = {
      state: "Content",
      current_role: "tool",
      current_channel: null,
      current_recipient: null,
      current_content_type: null,
      current_content: "",
      last_content_delta: null,
      state_data: null,
      tokens: [1],
    };
    const stream: StreamCase = {
      id: "planted",
      kind: "stream",
      role: null,
      strict: true,
      steps: [{ token: 1, error: "Unknown role: x", error_kind: "UNKNOWN_ROLE", snapshot }],
      messages: [],
    };
    const parserThat = (raises: boolean): GoldenSubject => ({
      methods: {},
      createParser: () => ({
        process: () => {
          if (raises) throw Object.assign(new Error("Unknown role: x"), { code: "UNKNOWN_ROLE" });
        },
        processEos: () => undefined,
        snapshot: () => snapshot,
        messages: () => [],
      }),
    });
    const options = {
      fixedUpstreamErrors: {
        UNKNOWN_ROLE: (s: Snapshot) => (s.current_role === "tool" ? undefined : "not a tool"),
      },
    };
    expect(runCase(stream, parserThat(true), options)).toMatch(
      /where upstream's UNKNOWN_ROLE is fixed/,
    );
    expect(runCase(stream, parserThat(false), options)).toBeUndefined();
    expect(runCase(stream, parserThat(false))).toMatch(/did not throw/);
  });

  it("reports every case when the package provides nothing", () => {
    expect(failingIds({ methods: {} })).toHaveLength(cases.length);
  });
});
