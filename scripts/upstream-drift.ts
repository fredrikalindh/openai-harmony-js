// Fails when upstream openai/harmony's main moved past the commit pinned in parity/gaps.json, or
// when an open upstream pull request changes mirrored code and parity/upstream-prs.json has no
// position on it. CI runs it weekly; run it by hand with `bun run upstream:drift`.
// Set GITHUB_TOKEN to avoid GitHub's unauthenticated rate limit.
import { workingTreeReader } from "./lib/files";
import { loadLedger } from "./lib/parity-ledger";
import type { UpstreamComparison, UpstreamPull } from "./lib/upstream-drift";
import { REVIEWED_PULLS_FILE, findDrift, parseReviewedPulls } from "./lib/upstream-drift";

const PAGE_SIZE = 100;

async function github(path: string): Promise<unknown> {
  const token = process.env["GITHUB_TOKEN"];
  const response = await fetch(`https://api.github.com/${path}`, {
    headers: {
      accept: "application/vnd.github+json",
      ...(token === undefined || token === "" ? {} : { authorization: `Bearer ${token}` }),
    },
  });
  if (!response.ok) throw new Error(`GET ${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

async function githubList<T>(path: string): Promise<T[]> {
  const items: T[] = [];
  for (let page = 1; ; page++) {
    const batch = (await github(`${path}?per_page=${PAGE_SIZE}&page=${page}`)) as T[];
    items.push(...batch);
    if (batch.length < PAGE_SIZE) return items;
  }
}

const { upstream } = loadLedger(workingTreeReader);
const repo = new URL(upstream.repository).pathname.replace(/^\/|\.git$/g, "");

const compare = (await github(`repos/${repo}/compare/${upstream.commit}...main`)) as {
  status: string;
  commits: { sha: string; commit: { message: string } }[];
};
const comparison: UpstreamComparison = {
  status: compare.status,
  commits: compare.commits.map((c) => ({ sha: c.sha, message: c.commit.message })),
};

const pulls = await githubList<{ number: number; title: string; html_url: string }>(
  `repos/${repo}/pulls`,
);
const openPulls: UpstreamPull[] = await Promise.all(
  pulls.map(async (pull) => ({
    number: pull.number,
    title: pull.title,
    url: pull.html_url,
    files: (await githubList<{ filename: string }>(`repos/${repo}/pulls/${pull.number}/files`)).map(
      (file) => file.filename,
    ),
  })),
);

const reviewedText = workingTreeReader(REVIEWED_PULLS_FILE);
if (reviewedText === undefined) throw new Error(`${REVIEWED_PULLS_FILE} is missing`);
const { problems, notes } = findDrift(
  upstream.commit,
  comparison,
  openPulls,
  parseReviewedPulls(reviewedText),
);

for (const note of notes) console.log(`drift: ${note}`);
if (problems.length > 0) {
  for (const problem of problems) console.error(`drift: ${problem}`);
  process.exit(1);
}
console.log(
  `upstream main is at ${upstream.commit}, and every open pull request that changes mirrored code has a position`,
);
