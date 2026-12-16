// Validates the parity ledger and writes parity/README.md from it.
// Usage: bun scripts/render-parity.ts
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { REPO_ROOT, workingTreeReader } from "./lib/files";
import { parseLedger } from "./lib/parity-ledger";
import { LEDGER_README, renderLedgerMarkdown } from "./lib/render-ledger";

const result = parseLedger(workingTreeReader);
if (!result.ok) {
  for (const problem of result.problems) console.error(`parity: ${problem}`);
  process.exit(1);
}
writeFileSync(join(REPO_ROOT, LEDGER_README), renderLedgerMarkdown(result.ledger));
console.log(`parity: wrote ${LEDGER_README}`);
