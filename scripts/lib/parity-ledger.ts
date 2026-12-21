import type { FileReader } from "./files";

export const GAPS_FILE = "parity/gaps.json";
export const DIVERGENCES_FILE = "parity/divergences.json";

/** A gap id starts with its area's letter. */
export const GAP_AREAS = {
  A: "API surface",
  R: "Encoding and rendering",
  X: "Parsing",
  S: "Streaming parser",
  T: "Special tokens",
  C: "Roles and channels",
  F: "Tool and function schemas",
  E: "Errors",
} as const;

const EVIDENCE = ["seen", "code"] as const;
const GAP_STATUSES = ["open", "closed"] as const;
const DIVERGENCE_KINDS = [
  "upstream-bug",
  "upstream-quirk",
  "upstream-unusable",
  "js-only",
  "js-limitation",
] as const;
const DIVERGENCE_DECISIONS = ["fix", "match", "avoid", "keep", "remove", "accept"] as const;

/** The id letter of each divergence kind. */
const DIVERGENCE_PREFIX: Record<(typeof DIVERGENCE_KINDS)[number], string> = {
  "upstream-bug": "U",
  "upstream-quirk": "U",
  "upstream-unusable": "U",
  "js-only": "J",
  "js-limitation": "L",
};
const DIVERGENCE_STATUSES = ["planned", "implemented"] as const;

export type Evidence = (typeof EVIDENCE)[number];
export type GapStatus = (typeof GAP_STATUSES)[number];
export type DivergenceKind = (typeof DIVERGENCE_KINDS)[number];
export type DivergenceDecision = (typeof DIVERGENCE_DECISIONS)[number];
export type DivergenceStatus = (typeof DIVERGENCE_STATUSES)[number];

export type UpstreamRef = {
  repository: string;
  release: string;
  commit: string;
  python: string;
  /** Our position, in one sentence, on each open upstream pull request, keyed by its number. */
  openPulls: Record<string, string>;
};

export type Gap = {
  id: string;
  sentence: string;
  evidence: Evidence;
  status: GapStatus;
  tests: string[];
};

export type Divergence = {
  id: string;
  kind: DivergenceKind;
  /** What a library user should know; the README lists it for every implemented non-JS-only entry. */
  summary?: string;
  subject: string;
  evidence: Evidence;
  decision: DivergenceDecision;
  ours: string;
  reason: string;
  status: DivergenceStatus;
  tests: string[];
};

export type Ledger = { upstream: UpstreamRef; gaps: Gap[]; divergences: Divergence[] };

export type ParseResult = { ok: true; ledger: Ledger } | { ok: false; problems: string[] };

/** A test reference names a test file and the title of an `it(...)` or `test(...)` in it. */
const TEST_REF = /^(test\/[\w./-]+\.test\.ts) > (.+)$/;
const TEST_TITLE = /\b(?:it|test)(?:\.\w+)*\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g;

/** Titles of the `it(...)` and `test(...)` calls in a test file. */
export function testTitles(source: string): Set<string> {
  const titles = new Set<string>();
  for (const match of source.matchAll(TEST_TITLE)) {
    const title = match[2];
    if (title !== undefined) titles.add(title.replace(/\\(.)/g, "$1"));
  }
  return titles;
}

type Raw = Record<string, unknown>;

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSentence(value: unknown): boolean {
  return typeof value === "string" && /\S.*\.$/s.test(value.trim());
}

function isOneOf<T extends string>(value: unknown, options: readonly T[]): value is T {
  return typeof value === "string" && (options as readonly string[]).includes(value);
}

type EntryRules = {
  idPattern: RegExp;
  idHint: string;
  sentences: readonly string[];
  enums: Readonly<Record<string, readonly string[]>>;
  doneStatus: string;
};

const GAP_RULES: EntryRules = {
  idPattern: new RegExp(`^[${Object.keys(GAP_AREAS).join("")}]\\d{2}$`),
  idHint: `an area letter (${Object.keys(GAP_AREAS).join(", ")}) plus two digits`,
  sentences: ["sentence"],
  enums: { evidence: EVIDENCE, status: GAP_STATUSES },
  doneStatus: "closed",
};

const DIVERGENCE_RULES: EntryRules = {
  idPattern: /^[UJL]\d{2}$/,
  idHint: '"U" (upstream), "J" (JS-only) or "L" (JS limitation) plus two digits',
  sentences: ["subject", "ours", "reason"],
  enums: {
    kind: DIVERGENCE_KINDS,
    evidence: EVIDENCE,
    decision: DIVERGENCE_DECISIONS,
    status: DIVERGENCE_STATUSES,
  },
  doneStatus: "implemented",
};

function checkEntry(raw: unknown, where: string, rules: EntryRules, read: FileReader): string[] {
  if (!isRecord(raw)) return [`${where} must be an object`];
  const id = typeof raw["id"] === "string" ? raw["id"] : where;
  const problems: string[] = [];
  if (!rules.idPattern.test(id)) problems.push(`${id}: id must be ${rules.idHint}`);
  for (const field of rules.sentences) {
    if (!isSentence(raw[field])) {
      problems.push(`${id}: ${field} must be one sentence ending with a period`);
    }
  }
  for (const [field, options] of Object.entries(rules.enums)) {
    if (!isOneOf(raw[field], options)) {
      problems.push(`${id}: ${field} must be one of ${options.join(", ")}`);
    }
  }
  const tests = raw["tests"];
  if (!Array.isArray(tests) || !tests.every((t) => typeof t === "string")) {
    problems.push(`${id}: tests must be an array of strings`);
    return problems;
  }
  if (raw["status"] === rules.doneStatus && tests.length === 0) {
    problems.push(`${id}: status ${rules.doneStatus} needs at least one test that proves it`);
  }
  for (const ref of tests) {
    const [, file, title] = TEST_REF.exec(ref) ?? [];
    if (file === undefined || title === undefined) {
      problems.push(`${id}: test reference "${ref}" must look like "test/x.test.ts > title"`);
      continue;
    }
    const source = read(file);
    if (source === undefined) {
      problems.push(`${id}: test file ${file} does not exist`);
    } else if (!testTitles(source).has(title)) {
      problems.push(`${id}: ${file} has no it() or test() titled ${JSON.stringify(title)}`);
    }
  }
  return problems;
}

function readJson(read: FileReader, path: string, problems: string[]): Raw | undefined {
  const text = read(path);
  if (text === undefined) {
    problems.push(`${path} is missing`);
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(text);
    if (isRecord(value)) return value;
    problems.push(`${path} must contain a JSON object`);
  } catch (error) {
    problems.push(`${path} is not valid JSON: ${String(error)}`);
  }
  return undefined;
}

/** Reads and validates the ledger. Every broken rule becomes one problem message. */
export function parseLedger(read: FileReader): ParseResult {
  const problems: string[] = [];
  const gapsFile = readJson(read, GAPS_FILE, problems);
  const divergencesFile = readJson(read, DIVERGENCES_FILE, problems);
  if (gapsFile === undefined || divergencesFile === undefined) return { ok: false, problems };

  const upstream = gapsFile["upstream"];
  for (const key of ["repository", "release", "commit", "python"]) {
    if (!isRecord(upstream) || typeof upstream[key] !== "string" || upstream[key] === "") {
      problems.push(`${GAPS_FILE}: upstream.${key} must be set`);
    }
  }
  const openPulls = isRecord(upstream) ? (upstream["openPulls"] ?? {}) : {};
  if (!isRecord(openPulls)) {
    problems.push(`${GAPS_FILE}: upstream.openPulls must map upstream PR numbers to our position`);
  } else {
    for (const [pr, position] of Object.entries(openPulls)) {
      if (!/^[1-9]\d*$/.test(pr) || !isSentence(position)) {
        problems.push(
          `${GAPS_FILE}: upstream.openPulls "${pr}" must be a PR number with a sentence`,
        );
      }
    }
  }

  const gaps = Array.isArray(gapsFile["gaps"]) ? (gapsFile["gaps"] as unknown[]) : [];
  const divergences = Array.isArray(divergencesFile["divergences"])
    ? (divergencesFile["divergences"] as unknown[])
    : [];
  if (!Array.isArray(gapsFile["gaps"])) problems.push(`${GAPS_FILE} must have a "gaps" array`);
  if (!Array.isArray(divergencesFile["divergences"])) {
    problems.push(`${DIVERGENCES_FILE} must have a "divergences" array`);
  }

  gaps.forEach((raw, i) => problems.push(...checkEntry(raw, `gaps[${i}]`, GAP_RULES, read)));
  divergences.forEach((raw, i) => {
    problems.push(...checkEntry(raw, `divergences[${i}]`, DIVERGENCE_RULES, read));
    if (isRecord(raw) && typeof raw["id"] === "string" && isOneOf(raw["kind"], DIVERGENCE_KINDS)) {
      const prefix = DIVERGENCE_PREFIX[raw["kind"]];
      if (!raw["id"].startsWith(prefix)) {
        problems.push(`${raw["id"]}: ${raw["kind"]} entries use "${prefix}" ids`);
      }
      const summary = raw["summary"];
      if (
        summary !== undefined &&
        (typeof summary !== "string" || !/\S.*\.$/s.test(summary.trim()))
      ) {
        problems.push(`${raw["id"]}: summary must be text for library users ending with a period`);
      }
    }
  });

  const seen = new Set<string>();
  for (const raw of [...gaps, ...divergences]) {
    const id = isRecord(raw) ? raw["id"] : undefined;
    if (typeof id !== "string") continue;
    if (seen.has(id)) problems.push(`${id}: duplicate id`);
    seen.add(id);
  }

  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    ledger: {
      upstream: { ...(upstream as UpstreamRef), openPulls: openPulls as Record<string, string> },
      gaps: gaps as Gap[],
      divergences: divergences as Divergence[],
    },
  };
}

/** Reads the ledger, throwing with every problem when it is invalid. */
export function loadLedger(read: FileReader): Ledger {
  const result = parseLedger(read);
  if (!result.ok) throw new Error(result.problems.join("\n"));
  return result.ledger;
}
