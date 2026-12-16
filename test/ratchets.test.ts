import { describe, expect, it } from "vitest";

import {
  ENCODE_1,
  ENCODE_2,
  PROOF_REF,
  STREAM_1,
  divergence,
  gap,
  goldenCases,
  ledgerFiles,
  overriding,
} from "./fixtures/ledger";
import type { FileReader } from "../scripts/lib/files";
import { workingTreeReader } from "../scripts/lib/files";
import { checkRatchets } from "../scripts/lib/ratchets";

const missingLedger: FileReader = (path) =>
  path.startsWith("parity/") || path.startsWith("test/golden/") ? undefined : ledgerFiles()(path);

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

  it("allow fixing golden cases, and new expected failures only for new or newly run cases", () => {
    const current = overriding(ledgerFiles(), {
      "test/golden/cases.jsonl": goldenCases([ENCODE_1, ENCODE_2, STREAM_1, "t::encode@3"]),
      "test/golden/expected-failures.json": JSON.stringify({
        "t::encode@3": ["A01"],
        [STREAM_1]: ["S01"],
      }),
      "test/golden/implemented-methods.json": JSON.stringify(["encode", "stream"]),
    });
    expect(checkRatchets(ledgerFiles(), current)).toEqual([]);
  });

  it("reject deleted golden cases, dropped methods and passing cases that became expected failures", () => {
    const current = overriding(ledgerFiles(), {
      "test/golden/cases.jsonl": goldenCases([ENCODE_2, STREAM_1]),
      "test/golden/expected-failures.json": JSON.stringify({ [ENCODE_2]: ["A01"] }),
      "test/golden/implemented-methods.json": JSON.stringify([]),
    });
    expect(checkRatchets(ledgerFiles(), current)).toEqual([
      `golden case ${ENCODE_1} was removed`,
      "golden method encode was implemented on the base and is not any more",
      `golden case ${ENCODE_2} passed on the base and is now an expected failure`,
    ]);
  });

  it("let a passing case become an expected failure only for an upstream bug fixed in this change", () => {
    const base = ledgerFiles({ divergences: [divergence({ decision: "match" })] });
    const failing = (waitsOn: string[]) =>
      overriding(
        ledgerFiles({
          divergences: [
            divergence({ decision: "match" }),
            divergence({ id: "U02" }),
            divergence({ id: "U03", decision: "match" }),
          ],
        }),
        { "test/golden/expected-failures.json": JSON.stringify({ [ENCODE_2]: waitsOn }) },
      );
    expect(checkRatchets(base, failing(["U02"]))).toEqual([]);
    const rejected = [`golden case ${ENCODE_2} passed on the base and is now an expected failure`];
    expect(checkRatchets(base, failing(["U01"]))).toEqual(rejected);
    expect(checkRatchets(base, failing(["U03"]))).toEqual(rejected);
    expect(checkRatchets(base, failing(["U02", "U01"]))).toEqual(rejected);
  });

  it("allow golden cases to change when the pinned upstream tests change", () => {
    const current = overriding(ledgerFiles(), {
      "test/golden/cases.jsonl": goldenCases(["t::encode@9"], "v0.0.9"),
      "test/golden/expected-failures.json": "{}",
    });
    expect(checkRatchets(ledgerFiles(), current)).toEqual([]);
  });

  it("report an invalid current ledger instead of comparing it", () => {
    const current = ledgerFiles({ gaps: [gap({ status: "closed" })] });
    expect(checkRatchets(ledgerFiles(), current)).toEqual([
      "A01: status closed needs at least one test that proves it",
    ]);
  });
});
