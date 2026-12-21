import { describe, expect, it } from "vitest";

import {
  PROOF_FILE,
  PROOF_REF,
  PROOF_SOURCE,
  UPSTREAM,
  divergence,
  gap,
  ledgerFiles,
  type LedgerFixture,
} from "./fixtures/ledger";
import { workingTreeReader } from "../scripts/lib/files";
import {
  loadLedger,
  parseLedger,
  testTitles,
  type ParseResult,
} from "../scripts/lib/parity-ledger";
import {
  LEDGER_README,
  PACKAGE_README,
  renderLedgerMarkdown,
  withReadmeDifferences,
} from "../scripts/lib/render-ledger";

function problems(fixture: LedgerFixture): string[] {
  const result: ParseResult = parseLedger(ledgerFiles(fixture));
  return result.ok ? [] : result.problems;
}

describe("parity ledger", () => {
  it("is valid in this repository", () => {
    const result = parseLedger(workingTreeReader);
    expect(result.ok ? [] : result.problems).toEqual([]);
  });

  it("names the upstream release the golden cases are recorded against", () => {
    const { upstream } = loadLedger(workingTreeReader);
    const pin = /^openai-harmony==(\S+)$/m.exec(
      workingTreeReader("scripts/golden/requirements.txt") ?? "",
    );
    expect(upstream.python).toBe(`openai-harmony==${pin?.[1] ?? "?"}`);
    expect(upstream.release).toBe(`v${pin?.[1] ?? "?"}`);
  });

  it("has an up-to-date generated README", () => {
    const ledger = loadLedger(workingTreeReader);
    expect(workingTreeReader(LEDGER_README)).toBe(renderLedgerMarkdown(ledger));
    const readme = workingTreeReader(PACKAGE_README) ?? "";
    expect(readme).toBe(withReadmeDifferences(readme, ledger));
    for (const d of ledger.divergences.filter(
      (x) => x.kind !== "js-only" && x.status === "implemented",
    )) {
      expect(d.summary, `${d.id} needs a summary`).toBeDefined();
      expect(readme).toContain(`**${d.id}:** ${d.summary ?? ""}`);
    }
  });

  it("finds it() and test() titles but not describe titles or comments", () => {
    expect([...testTitles(PROOF_SOURCE)]).toEqual([
      "renders the system message",
      "parses a 'quoted' header",
    ]);
  });

  describe("rules", () => {
    it("accepts a closed gap and an implemented divergence that name real tests", () => {
      expect(
        problems({
          gaps: [gap({ status: "closed", tests: [PROOF_REF] })],
          divergences: [divergence({ status: "implemented", tests: [PROOF_REF] })],
        }),
      ).toEqual([]);
    });

    it("requires a test before a gap closes or a divergence is implemented", () => {
      expect(
        problems({
          gaps: [gap({ status: "closed" })],
          divergences: [divergence({ status: "implemented" })],
        }),
      ).toEqual([
        "A01: status closed needs at least one test that proves it",
        "U01: status implemented needs at least one test that proves it",
      ]);
    });

    it("rejects test references that do not name a real it() or test()", () => {
      expect(
        problems({
          gaps: [
            gap({
              tests: [
                "test/missing.test.ts > anything",
                `${PROOF_FILE} > a describe title`,
                `${PROOF_FILE} > a string in a comment`,
                "not a reference",
              ],
            }),
          ],
        }),
      ).toEqual([
        "A01: test file test/missing.test.ts does not exist",
        `A01: ${PROOF_FILE} has no it() or test() titled "a describe title"`,
        `A01: ${PROOF_FILE} has no it() or test() titled "a string in a comment"`,
        'A01: test reference "not a reference" must look like "test/x.test.ts > title"',
      ]);
    });

    it("rejects malformed ids, sentences and enum values", () => {
      expect(
        problems({
          gaps: [
            gap({ id: "Q01", sentence: "no period" }),
            { ...gap({ id: "A02" }), status: "done" },
          ],
          divergences: [
            { ...divergence(), kind: "bug", decision: "maybe" },
            divergence({ id: "U02", kind: "js-only", decision: "keep" }),
          ],
        }),
      ).toEqual([
        "Q01: id must be an area letter (A, R, X, S, T, C, F, E) plus two digits",
        "Q01: sentence must be one sentence ending with a period",
        "A02: status must be one of open, closed",
        "U01: kind must be one of upstream-bug, upstream-quirk, upstream-unusable, js-only, js-limitation",
        "U01: decision must be one of fix, match, avoid, keep, remove, accept",
        'U02: js-only entries use "J" ids',
      ]);
    });

    it("rejects an upstream PR position without a PR number or a sentence", () => {
      const openPulls = { "#1": "Not applicable.", "2": "no period" };
      expect(problems({ upstream: { ...UPSTREAM, openPulls }, gaps: [gap()] })).toEqual([
        'parity/gaps.json: upstream.openPulls "2" must be a PR number with a sentence',
        'parity/gaps.json: upstream.openPulls "#1" must be a PR number with a sentence',
      ]);
    });

    it("rejects duplicate ids and a missing upstream reference", () => {
      expect(
        problems({
          upstream: { repository: "https://github.com/openai/harmony" },
          gaps: [gap(), gap()],
        }),
      ).toEqual([
        "parity/gaps.json: upstream.release must be set",
        "parity/gaps.json: upstream.commit must be set",
        "parity/gaps.json: upstream.python must be set",
        "A01: duplicate id",
      ]);
    });
  });
});
