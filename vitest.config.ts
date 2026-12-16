import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

// Ratchet: raise these when coverage improves; never lower them (scripts/check-ratchets.mjs).
const thresholds = JSON.parse(
  readFileSync(new URL("./coverage-thresholds.json", import.meta.url), "utf8"),
) as Record<"statements" | "branches" | "functions" | "lines", number>;

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      reporter: ["text", "json-summary"],
      thresholds,
    },
  },
});
