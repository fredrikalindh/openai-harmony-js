import type { FileReader } from "./files";
import { GAPS_FILE, parseLedger } from "./parity-ledger";

export const COVERAGE_THRESHOLDS_FILE = "coverage-thresholds.json";
const COVERAGE_KEYS = ["statements", "branches", "functions", "lines"] as const;

function thresholds(read: FileReader): Record<string, unknown> | undefined {
  const text = read(COVERAGE_THRESHOLDS_FILE);
  return text === undefined ? undefined : (JSON.parse(text) as Record<string, unknown>);
}

/** Coverage thresholds may only rise. */
export function compareCoverage(baseRead: FileReader, currentRead: FileReader): string[] {
  const current = thresholds(currentRead);
  if (current === undefined) return [`${COVERAGE_THRESHOLDS_FILE} is missing`];
  const base = thresholds(baseRead);
  const problems: string[] = [];
  for (const key of COVERAGE_KEYS) {
    const now = current[key];
    const before = base?.[key];
    if (typeof now !== "number") {
      problems.push(`coverage threshold "${key}" is missing`);
    } else if (typeof before === "number" && now < before) {
      problems.push(`coverage threshold "${key}" dropped from ${before} to ${now}`);
    }
  }
  return problems;
}

/**
 * The parity ledger may only improve: no gap or divergence disappears, and nothing closed or
 * implemented goes back. Together these mean the open count only shrinks, apart from newly
 * recorded gaps.
 */
export function compareParity(baseRead: FileReader, currentRead: FileReader): string[] {
  const current = parseLedger(currentRead);
  if (!current.ok) return current.problems;
  // Before the ledger existed there is nothing to compare against.
  if (baseRead(GAPS_FILE) === undefined) return [];
  const base = parseLedger(baseRead);
  if (!base.ok) return ["the base revision's parity ledger is invalid", ...base.problems];

  const problems: string[] = [];
  const pairs = [
    ["gap", "closed", base.ledger.gaps, current.ledger.gaps],
    ["divergence", "implemented", base.ledger.divergences, current.ledger.divergences],
  ] as const;
  for (const [label, done, before, after] of pairs) {
    const nowById = new Map<string, string>(after.map((e) => [e.id, e.status]));
    for (const entry of before) {
      const now = nowById.get(entry.id);
      if (now === undefined) {
        problems.push(`${label} ${entry.id} was removed; keep it and mark it ${done} instead`);
      } else if (entry.status === done && now !== done) {
        problems.push(`${label} ${entry.id} was ${done} on the base and is ${now} again`);
      }
    }
  }
  return problems;
}

export const GOLDEN_CASES_FILE = "test/golden/cases.jsonl";
export const GOLDEN_EXPECTED_FAILURES_FILE = "test/golden/expected-failures.json";
export const GOLDEN_IMPLEMENTED_FILE = "test/golden/implemented-methods.json";

type GoldenSnapshot = {
  tests: unknown;
  caseIds: Set<string>;
  expectedFailures: Map<string, string[]>;
  implemented: Set<string>;
};

function goldenSnapshot(read: FileReader): GoldenSnapshot | undefined {
  const cases = read(GOLDEN_CASES_FILE);
  const expected = read(GOLDEN_EXPECTED_FAILURES_FILE);
  const implemented = read(GOLDEN_IMPLEMENTED_FILE);
  if (cases === undefined || expected === undefined || implemented === undefined) return undefined;
  const [header, ...lines] = cases.trimEnd().split("\n");
  return {
    tests: (JSON.parse(header ?? "{}") as { upstream?: { tests?: unknown } }).upstream?.tests,
    caseIds: new Set(lines.map((line) => (JSON.parse(line) as { id: string }).id)),
    expectedFailures: new Map(Object.entries(JSON.parse(expected) as Record<string, string[]>)),
    implemented: new Set(JSON.parse(implemented) as string[]),
  };
}

/** Divergences with decision `fix` that this change records for the first time. */
function newlyRecordedFixes(baseRead: FileReader, currentRead: FileReader): Set<string> {
  const current = parseLedger(currentRead);
  const base = parseLedger(baseRead);
  if (!current.ok || !base.ok) return new Set();
  const before = new Set(base.ledger.divergences.map((d) => d.id));
  return new Set(
    current.ledger.divergences
      .filter((d) => d.decision === "fix" && !before.has(d.id))
      .map((d) => d.id),
  );
}

/**
 * Golden cases are never deleted (unless the pinned upstream tests change), implemented
 * methods are never un-implemented, and the expected-failures list only shrinks, except for
 * cases that are new, whose method is newly implemented in this change, or that wait only on
 * upstream bugs this change records as fixed.
 */
export function compareGolden(baseRead: FileReader, currentRead: FileReader): string[] {
  const current = goldenSnapshot(currentRead);
  if (current === undefined) {
    return [
      `a golden file is missing: ${GOLDEN_CASES_FILE}, ${GOLDEN_EXPECTED_FAILURES_FILE} or ${GOLDEN_IMPLEMENTED_FILE}`,
    ];
  }
  const base = goldenSnapshot(baseRead);
  if (base === undefined) return [];
  const problems: string[] = [];
  if (base.tests === current.tests) {
    for (const id of base.caseIds) {
      if (!current.caseIds.has(id)) problems.push(`golden case ${id} was removed`);
    }
  }
  for (const method of base.implemented) {
    if (!current.implemented.has(method)) {
      problems.push(`golden method ${method} was implemented on the base and is not any more`);
    }
  }
  const newFixes = newlyRecordedFixes(baseRead, currentRead);
  for (const [id, waitsOn] of current.expectedFailures) {
    const method = id.slice(id.lastIndexOf("::") + 2, id.lastIndexOf("@"));
    const ranOnBase = base.caseIds.has(id) && base.implemented.has(method);
    const waitsOnlyOnNewFixes = waitsOn.length > 0 && waitsOn.every((d) => newFixes.has(d));
    if (ranOnBase && !base.expectedFailures.has(id) && !waitsOnlyOnNewFixes) {
      problems.push(`golden case ${id} passed on the base and is now an expected failure`);
    }
  }
  return problems;
}

/** All ratchets of this repository, comparing the working tree with a base revision. */
export function checkRatchets(baseRead: FileReader, currentRead: FileReader): string[] {
  return [
    ...compareCoverage(baseRead, currentRead),
    ...compareParity(baseRead, currentRead),
    ...compareGolden(baseRead, currentRead),
  ];
}
