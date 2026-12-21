import { describe, expect, it } from "vitest";

import { workingTreeReader } from "../scripts/lib/files";
import type { UpstreamPull } from "../scripts/lib/upstream-drift";
import { REVIEWED_PULLS_FILE, findDrift, parseReviewedPulls } from "../scripts/lib/upstream-drift";

const UNCHANGED = { status: "identical", commits: [] };

function pull(number: number, files: string[]): UpstreamPull {
  return { number, title: `PR ${number}`, url: `https://example.test/${number}`, files };
}

describe("upstream drift", () => {
  it("reads the committed positions on upstream pull requests", () => {
    const text = workingTreeReader(REVIEWED_PULLS_FILE);
    expect(text).toBeDefined();
    expect(parseReviewedPulls(text ?? "").size).toBeGreaterThan(0);
  });

  it("rejects a position that is not keyed by a PR number or is empty", () => {
    expect(() => parseReviewedPulls(`{"reviewed": {"#1": "x"}}`)).toThrow(/"#1"/);
    expect(() => parseReviewedPulls(`{"reviewed": {"1": " "}}`)).toThrow(/"1"/);
    expect(() => parseReviewedPulls(`{"reviewed": []}`)).toThrow(/"reviewed" object/);
  });

  it("passes when main is at the pin and every PR on mirrored code has a position", () => {
    const pulls = [pull(1, ["src/encoding.rs"]), pull(2, [".github/workflows/ci.yml"])];
    expect(findDrift("abc1234", UNCHANGED, pulls, new Map([[1, "Not applicable."]]))).toEqual({
      problems: [],
      notes: [],
    });
  });

  it("lists each upstream commit after the pin", () => {
    const comparison = {
      status: "ahead",
      commits: [{ sha: "0123456789abcdef", message: "Fix parsing\n\nDetails" }],
    };
    expect(findDrift("abc1234", comparison, [], new Map()).problems).toEqual([
      'upstream main has 0123456 "Fix parsing" after abc1234',
    ]);
  });

  it("reports a rewritten main that no longer contains the pin", () => {
    const comparison = { status: "diverged", commits: [] };
    expect(findDrift("abc1234", comparison, [], new Map()).problems).toEqual([
      "upstream main is diverged from the pinned commit abc1234",
    ]);
  });

  it("asks for a position on a new PR that changes the Rust core or the Python model", () => {
    const pulls = [pull(3, ["src/tiktoken.rs", "README.md"]), pull(4, ["python/x/__init__.py"])];
    expect(findDrift("abc1234", UNCHANGED, pulls, new Map()).problems).toEqual([
      `#3 "PR 3" changes src/tiktoken.rs (https://example.test/3); record our position in ${REVIEWED_PULLS_FILE}`,
      `#4 "PR 4" changes python/x/__init__.py (https://example.test/4); record our position in ${REVIEWED_PULLS_FILE}`,
    ]);
  });

  it("notes a recorded PR that is no longer open without failing", () => {
    expect(findDrift("abc1234", UNCHANGED, [], new Map([[5, "Done here."]]))).toEqual({
      problems: [],
      notes: [`#5 is no longer open; remove it from ${REVIEWED_PULLS_FILE}`],
    });
  });
});
