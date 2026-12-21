export const REVIEWED_PULLS_FILE = "parity/upstream-prs.json";

/** Upstream paths whose behavior this package mirrors: the Rust core and the Python model. */
const WATCHED_PATH = /^(src|python)\//;

export type UpstreamComparison = {
  /** GitHub's compare status of upstream main against the pinned commit. */
  status: string;
  commits: { sha: string; message: string }[];
};

export type UpstreamPull = { number: number; title: string; url: string; files: string[] };

/** Parses `parity/upstream-prs.json`: our position on each open upstream pull request, by number. */
export function parseReviewedPulls(text: string): Map<number, string> {
  const parsed = JSON.parse(text) as unknown;
  const reviewed =
    typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)["reviewed"]
      : undefined;
  if (typeof reviewed !== "object" || reviewed === null || Array.isArray(reviewed)) {
    throw new Error(`${REVIEWED_PULLS_FILE} must have a "reviewed" object`);
  }
  const positions = new Map<number, string>();
  for (const [key, position] of Object.entries(reviewed)) {
    if (!/^[1-9]\d*$/.test(key) || typeof position !== "string" || position.trim() === "") {
      throw new Error(`${REVIEWED_PULLS_FILE}: "${key}" must be a PR number with a position`);
    }
    positions.set(Number(key), position);
  }
  return positions;
}

/** Problems need a person; notes are housekeeping that fails nothing. */
export function findDrift(
  pin: string,
  comparison: UpstreamComparison,
  openPulls: UpstreamPull[],
  reviewed: Map<number, string>,
): { problems: string[]; notes: string[] } {
  const problems: string[] = [];
  if (comparison.status !== "identical" && comparison.status !== "ahead") {
    problems.push(`upstream main is ${comparison.status} from the pinned commit ${pin}`);
  }
  for (const commit of comparison.commits) {
    const subject = commit.message.split("\n", 1)[0] ?? "";
    problems.push(`upstream main has ${commit.sha.slice(0, 7)} "${subject}" after ${pin}`);
  }
  for (const pull of openPulls) {
    const watched = pull.files.filter((file) => WATCHED_PATH.test(file));
    if (watched.length === 0 || reviewed.has(pull.number)) continue;
    problems.push(
      `#${pull.number} "${pull.title}" changes ${watched.join(", ")} (${pull.url}); ` +
        `record our position in ${REVIEWED_PULLS_FILE}`,
    );
  }
  const open = new Set(openPulls.map((pull) => pull.number));
  const notes = [...reviewed.keys()]
    .filter((number) => !open.has(number))
    .map((number) => `#${number} is no longer open; remove it from ${REVIEWED_PULLS_FILE}`);
  return { problems, notes };
}
