import { describe, expect, it } from "vitest";

import { PROOF_REF, divergence, gap, ledgerFiles, overriding } from "./fixtures/ledger";
import type { FileReader } from "../scripts/lib/files";
import { workingTreeReader } from "../scripts/lib/files";
import { checkRatchets } from "../scripts/lib/ratchets";

const missingLedger: FileReader = (path) =>
  path.startsWith("parity/") ? undefined : ledgerFiles()(path);

describe("ratchets", () => {
  it("pass for this repository against itself", () => {
    expect(checkRatchets(workingTreeReader, workingTreeReader)).toEqual([]);
  });

  it("pass when the base has no ledger yet", () => {
    expect(checkRatchets(missingLedger, ledgerFiles())).toEqual([]);
  });

  it("allow closing gaps, implementing divergences and recording new gaps", () => {
    const base = ledgerFiles();
    const current = ledgerFiles({
      gaps: [gap({ status: "closed", tests: [PROOF_REF] }), gap({ id: "A02" })],
      divergences: [divergence({ status: "implemented", tests: [PROOF_REF] })],
    });
    expect(checkRatchets(base, current)).toEqual([]);
  });

  it("reject a lowered or missing coverage threshold", () => {
    const current = overriding(ledgerFiles(), {
      "coverage-thresholds.json": JSON.stringify({ statements: 94, branches: 90, functions: 93 }),
    });
    expect(checkRatchets(ledgerFiles(), current)).toEqual([
      'coverage threshold "statements" dropped from 95 to 94',
      'coverage threshold "lines" is missing',
    ]);
  });

  it("reject deleted entries and finished entries that went back", () => {
    const base = ledgerFiles({
      gaps: [gap({ status: "closed", tests: [PROOF_REF] }), gap({ id: "A02" })],
      divergences: [
        divergence({ status: "implemented", tests: [PROOF_REF] }),
        divergence({ id: "U02" }),
      ],
    });
    const current = ledgerFiles({ gaps: [gap()], divergences: [divergence()] });
    expect(checkRatchets(base, current)).toEqual([
      "gap A01 was closed on the base and is open again",
      "gap A02 was removed; keep it and mark it closed instead",
      "divergence U01 was implemented on the base and is planned again",
      "divergence U02 was removed; keep it and mark it implemented instead",
    ]);
  });

  it("report an invalid current ledger instead of comparing it", () => {
    const current = ledgerFiles({ gaps: [gap({ status: "closed" })] });
    expect(checkRatchets(ledgerFiles(), current)).toEqual([
      "A01: status closed needs at least one test that proves it",
    ]);
  });
});
