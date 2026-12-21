#!/usr/bin/env node
// Times encodeOrdinary on a mixed corpus and prints tokens per second, with a hash of the token
// ids so two builds can be checked for identical output. Usage:
// node scripts/bench/encode.mjs [module] (default ./dist/index.js; run `bun run build` first).
// The corpus is read from the working directory: English prose (the Markdown docs), code (src
// and test, without the generated vocabulary), and multilingual text (TypeScript's localized
// diagnostic messages, pinned by the lockfile). To compare two builds, run both from one
// checkout and pass the other build's module, so both encode the same corpus.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = resolve(process.argv[2] ?? "dist/index.js");
const harmony = await import(pathToFileURL(modulePath).href);
const encoding = harmony.loadHarmonyEncoding(harmony.HarmonyEncodingName.HARMONY_GPT_OSS);

const read = (path) => readFileSync(path, "utf8");
const sources = (dir) =>
  readdirSync(dir, { recursive: true })
    .filter((file) => file.endsWith(".ts") && !file.endsWith("o200k-base-ranks.ts"))
    .sort()
    .map((file) => read(join(dir, file)));
const diagnostics = (locale) =>
  Object.values(
    JSON.parse(read(`node_modules/typescript/lib/${locale}/diagnosticMessages.generated.json`)),
  ).join("\n");

const corpus = {
  prose: ["README.md", "docs/migration-2.0.md", "CHANGELOG.md", "AGENTS.md"].map(read).join("\n"),
  code: [...sources("src"), ...sources("test")].join("\n"),
  multilingual: ["ja", "zh-cn", "ru", "de"].map(diagnostics).join("\n"),
};

// One untimed pass loads the vocabulary and warms the JIT.
for (const text of Object.values(corpus)) encoding.encodeOrdinary(text);

const MIN_ROUNDS = 5;
const MIN_MS = 1000;
const results = {};
let totalTokens = 0;
let totalMs = 0;
for (const [name, text] of Object.entries(corpus)) {
  let tokens = [];
  const times = [];
  let spent = 0;
  while (times.length < MIN_ROUNDS || spent < MIN_MS) {
    const started = performance.now();
    tokens = encoding.encodeOrdinary(text);
    times.push(performance.now() - started);
    spent += times.at(-1);
  }
  const ms = times.sort((a, b) => a - b)[Math.floor(times.length / 2)];
  totalTokens += tokens.length;
  totalMs += ms;
  results[name] = {
    bytes: Buffer.byteLength(text),
    tokens: tokens.length,
    rounds: times.length,
    medianMs: Math.round(ms * 10) / 10,
    tokensPerSecond: Math.round(tokens.length / (ms / 1000)),
    tokenHash: createHash("sha256").update(tokens.join(",")).digest("hex").slice(0, 16),
  };
}
results.total = {
  tokens: totalTokens,
  tokensPerSecond: Math.round(totalTokens / (totalMs / 1000)),
};
console.log(JSON.stringify(results, null, 2));
