#!/usr/bin/env node
// Fails when a ratcheted number moved the wrong way compared with a base git ref.
// Usage: node scripts/check-ratchets.mjs [base-ref]   (default origin/main)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const THRESHOLDS = "coverage-thresholds.json";
const KEYS = ["statements", "branches", "functions", "lines"];

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

const baseRef = process.argv[2] ?? "origin/main";
try {
  git(["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`]);
} catch {
  console.error(`ratchet: base ref "${baseRef}" does not exist; fetch it first`);
  process.exit(2);
}

const current = JSON.parse(readFileSync(THRESHOLDS, "utf8"));
let base;
try {
  base = JSON.parse(git(["show", `${baseRef}:${THRESHOLDS}`]));
} catch {
  base = undefined; // The file does not exist at the base yet: nothing to compare.
}

const failures = [];
for (const key of KEYS) {
  if (typeof current[key] !== "number") {
    failures.push(`coverage threshold "${key}" is missing`);
  } else if (typeof base?.[key] === "number" && current[key] < base[key]) {
    failures.push(`coverage threshold "${key}" dropped from ${base[key]} to ${current[key]}`);
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`ratchet: ${failure}`);
  process.exit(1);
}
console.log(
  base === undefined
    ? `ratchets ok (${THRESHOLDS} not present at ${baseRef})`
    : `ratchets ok against ${baseRef}`,
);
