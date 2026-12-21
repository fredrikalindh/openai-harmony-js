// Fails when upstream openai/harmony's main moved past the commit pinned in parity/gaps.json, or
// when the upstream PRs that are open differ from those the ledger's upstream.openPulls has a
// position on. CI runs it weekly; run it by hand with `bun run upstream:drift`.
// Set GITHUB_TOKEN to avoid GitHub's unauthenticated rate limit.
import { workingTreeReader } from "./lib/files";
import { loadLedger } from "./lib/parity-ledger";
import type { UpstreamPull } from "./lib/upstream-drift";
import { findDrift } from "./lib/upstream-drift";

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

const { upstream } = loadLedger(workingTreeReader);
const repo = new URL(upstream.repository).pathname.replace(/^\/|\.git$/g, "");

const compare = (await github(`repos/${repo}/compare/${upstream.commit}...main`)) as {
  status: string;
  commits: { sha: string; commit: { message: string } }[];
};

const openPulls: UpstreamPull[] = [];
for (let page = 1; ; page++) {
  const batch = (await github(
    `repos/${repo}/pulls?state=open&per_page=${PAGE_SIZE}&page=${page}`,
  )) as { number: number; title: string; html_url: string }[];
  openPulls.push(
    ...batch.map((pull) => ({ number: pull.number, title: pull.title, url: pull.html_url })),
  );
  if (batch.length < PAGE_SIZE) break;
}

const problems = findDrift(
  upstream,
  {
    status: compare.status,
    commits: compare.commits.map((c) => ({ sha: c.sha, message: c.commit.message })),
  },
  openPulls,
);
if (problems.length > 0) {
  for (const problem of problems) console.error(`drift: ${problem}`);
  process.exit(1);
}
console.log(
  `upstream main is at ${upstream.commit}, and the ledger has a position on each of its ${openPulls.length} open PRs`,
);
