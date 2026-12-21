import type { FileReader } from "../../scripts/lib/files";
import type { Divergence, Gap } from "../../scripts/lib/parity-ledger";

export const UPSTREAM = {
  repository: "https://github.com/openai/harmony",
  release: "v0.0.8",
  commit: "abd677f",
  python: "openai-harmony==0.0.8",
  openPulls: { "144": "Same fix as our U10." },
};

export const PROOF_FILE = "test/proof.test.ts";
export const PROOF_SOURCE = [
  'describe("a describe title", () => {',
  '  it("renders the system message", () => {});',
  "  test('parses a \\'quoted\\' header', () => {});",
  "});",
  '// "a string in a comment"',
].join("\n");
export const PROOF_REF = `${PROOF_FILE} > renders the system message`;

export function gap(overrides: Partial<Gap> = {}): Gap {
  return {
    id: "A01",
    sentence: "Upstream does a thing this package does not.",
    evidence: "seen",
    status: "open",
    tests: [],
    ...overrides,
  };
}

export function divergence(overrides: Partial<Divergence> = {}): Divergence {
  return {
    id: "U01",
    kind: "upstream-bug",
    subject: "Upstream renders a message it cannot parse.",
    evidence: "seen",
    decision: "fix",
    ours: "Parse it.",
    reason: "Round trips should work.",
    status: "planned",
    tests: [],
    ...overrides,
  };
}

export type LedgerFixture = {
  upstream?: unknown;
  gaps?: unknown[];
  divergences?: unknown[];
};

/** A reader serving a ledger built from the fixture plus one test file with known titles. */
export function ledgerFiles({
  upstream = UPSTREAM,
  gaps = [gap()],
  divergences = [divergence()],
}: LedgerFixture = {}): FileReader {
  const files: Record<string, string> = {
    "parity/gaps.json": JSON.stringify({ upstream, gaps }),
    "parity/divergences.json": JSON.stringify({ divergences }),
    [PROOF_FILE]: PROOF_SOURCE,
    "test/golden/cases.jsonl": goldenCases([ENCODE_1, ENCODE_2, STREAM_1]),
    "test/golden/expected-failures.json": JSON.stringify({ [ENCODE_1]: ["A01"] }),
    "test/golden/implemented-methods.json": JSON.stringify(["encode"]),
    "coverage-thresholds.json": JSON.stringify({
      statements: 95,
      branches: 90,
      functions: 93,
      lines: 95,
    }),
  };
  return (path) => files[path];
}

export const ENCODE_1 = "t::encode@1";
export const ENCODE_2 = "t::encode@2";
export const STREAM_1 = "t::stream@1";

export function goldenCases(ids: string[], tests = "v0.0.8"): string {
  return [{ upstream: { tests } }, ...ids.map((id) => ({ id }))]
    .map((line) => JSON.stringify(line))
    .join("\n");
}

/** A reader that serves `base` with some files replaced. */
export function overriding(base: FileReader, files: Record<string, string>): FileReader {
  return (path) => files[path] ?? base(path);
}
