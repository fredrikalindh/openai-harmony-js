import { describe, expect, it } from "vitest";

import { UPSTREAM } from "./fixtures/ledger";
import { findDrift } from "../scripts/lib/upstream-drift";

const UNCHANGED = { status: "identical", commits: [] };
const PR_144 = { number: 144, title: "Constrain", url: "https://example.test/144" };

describe("upstream drift", () => {
  it("passes when main is at the pin and the ledger has a position on each open PR", () => {
    expect(findDrift(UPSTREAM, UNCHANGED, [PR_144])).toEqual([]);
  });

  it("lists each upstream commit after the pin", () => {
    const comparison = {
      status: "ahead",
      commits: [{ sha: "0123456789abcdef", message: "Fix parsing\n\nDetails" }],
    };
    expect(findDrift(UPSTREAM, comparison, [PR_144])).toEqual([
      'upstream main has 0123456 "Fix parsing" after abd677f',
    ]);
  });

  it("reports a rewritten main that no longer contains the pin", () => {
    expect(findDrift(UPSTREAM, { status: "diverged", commits: [] }, [PR_144])).toEqual([
      "upstream main is diverged from the pinned commit abd677f",
    ]);
  });

  it("asks for a position on a new PR and the removal of one that closed", () => {
    const pull = { number: 170, title: "New", url: "https://example.test/170" };
    expect(findDrift(UPSTREAM, UNCHANGED, [pull])).toEqual([
      '#170 "New" (https://example.test/170) needs our position in parity/gaps.json upstream.openPulls',
      "#144 is no longer open; remove it from parity/gaps.json upstream.openPulls",
    ]);
  });
});
