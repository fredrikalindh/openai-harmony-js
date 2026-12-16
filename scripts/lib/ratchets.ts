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

/** All ratchets of this repository, comparing the working tree with a base revision. */
export function checkRatchets(baseRead: FileReader, currentRead: FileReader): string[] {
  return [...compareCoverage(baseRead, currentRead), ...compareParity(baseRead, currentRead)];
}
