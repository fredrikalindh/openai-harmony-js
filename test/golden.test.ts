import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { isImplemented, loadGolden, runCase, UPSTREAM_METHODS } from "./golden/run";
import { packageSubject } from "./golden/subject";
import { workingTreeReader } from "../scripts/lib/files";
import { parseLedger } from "../scripts/lib/parity-ledger";

function readJson(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./golden/${name}`, import.meta.url), "utf8"));
}

const { cases } = loadGolden();
const expectedFailures = readJson("expected-failures.json") as Record<string, string[]>;
const implementedMethods = readJson("implemented-methods.json") as string[];

describe("golden cases recorded from upstream openai_harmony", () => {
  it("lists exactly the methods the subject implements", () => {
    const provided = [
      ...UPSTREAM_METHODS.filter((m) => packageSubject.methods[m] !== undefined),
      ...(packageSubject.createParser === undefined ? [] : ["stream"]),
    ];
    expect([...provided].sort()).toEqual([...implementedMethods].sort());
  });

  it("lists only implemented cases that wait on an open gap or a divergence", () => {
    const ledger = parseLedger(workingTreeReader);
    if (!ledger.ok) throw new Error(ledger.problems.join("\n"));
    const openGaps = new Set(
      ledger.ledger.gaps.filter((g) => g.status === "open").map((g) => g.id),
    );
    const divergences = new Set(ledger.ledger.divergences.map((d) => d.id));
    const byId = new Map(cases.map((c) => [c.id, c]));
    const problems: string[] = [];
    for (const [caseId, ids] of Object.entries(expectedFailures)) {
      const c = byId.get(caseId);
      if (c === undefined) problems.push(`${caseId} is not a recorded case`);
      else if (!isImplemented(c, packageSubject)) problems.push(`${caseId} is not implemented yet`);
      if (ids.length === 0) problems.push(`${caseId} must name the gap or divergence it waits on`);
      for (const id of ids) {
        if (!openGaps.has(id) && !divergences.has(id)) {
          problems.push(`${caseId} waits on ${id}, which is not an open gap or a divergence`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  for (const c of cases) {
    if (!isImplemented(c, packageSubject)) {
      it.todo(c.id);
      continue;
    }
    const waitingOn = expectedFailures[c.id];
    it(c.id, () => {
      const failure = runCase(c, packageSubject);
      if (waitingOn === undefined) {
        expect(failure, "differs from upstream").toBeUndefined();
      } else {
        expect(
          failure,
          `now matches upstream: remove it from test/golden/expected-failures.json (${waitingOn.join(", ")})`,
        ).toBeDefined();
      }
    });
  }
});
