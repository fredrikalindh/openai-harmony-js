// Fails when a ratchet moved the wrong way compared with a base git ref.
// Usage: bun scripts/check-ratchets.ts [base-ref]   (default origin/main)
import { execFileSync } from "node:child_process";

import { gitReader, workingTreeReader } from "./lib/files";
import { checkRatchets } from "./lib/ratchets";

const baseRef = process.argv[2] ?? "origin/main";
try {
  execFileSync("git", ["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`], {
    stdio: "ignore",
  });
} catch {
  console.error(`ratchet: base ref "${baseRef}" does not exist; fetch it first`);
  process.exit(2);
}

const problems = checkRatchets(gitReader(baseRef), workingTreeReader);
if (problems.length > 0) {
  for (const problem of problems) console.error(`ratchet: ${problem}`);
  process.exit(1);
}
console.log(`ratchets ok against ${baseRef}`);
