import type { UpstreamRef } from "./parity-ledger";

/** Upstream main compared with the pinned commit, as GitHub's compare API reports it. */
export type UpstreamComparison = {
  status: string;
  commits: { sha: string; message: string }[];
};

export type UpstreamPull = { number: number; title: string; url: string };

const OPEN_PULLS = "parity/gaps.json upstream.openPulls";

/** Each problem needs a person: a new upstream commit, or an open PR list that changed. */
export function findDrift(
  upstream: UpstreamRef,
  comparison: UpstreamComparison,
  openPulls: UpstreamPull[],
): string[] {
  const problems: string[] = [];
  const mainIsAheadOrAtPin = comparison.status === "identical" || comparison.status === "ahead";
  if (!mainIsAheadOrAtPin) {
    problems.push(
      `upstream main is ${comparison.status} from the pinned commit ${upstream.commit}`,
    );
  }
  for (const commit of comparison.commits) {
    const subject = commit.message.split("\n", 1)[0] ?? "";
    problems.push(
      `upstream main has ${commit.sha.slice(0, 7)} "${subject}" after ${upstream.commit}`,
    );
  }
  for (const pull of openPulls) {
    if (String(pull.number) in upstream.openPulls) continue;
    problems.push(
      `#${pull.number} "${pull.title}" (${pull.url}) needs our position in ${OPEN_PULLS}`,
    );
  }
  const open = new Set(openPulls.map((pull) => String(pull.number)));
  for (const recorded of Object.keys(upstream.openPulls)) {
    if (!open.has(recorded))
      problems.push(`#${recorded} is no longer open; remove it from ${OPEN_PULLS}`);
  }
  return problems;
}
