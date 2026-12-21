#!/usr/bin/env node
// Streams replies of growing length through StreamableParser one token at a time, reading
// `currentContent` after every token as a UI showing the reply would, and prints the time per
// token at each length. Usage: node scripts/bench/token-parser.mjs [module]
// (default ./dist/index.js; run `bun run build` first).
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = resolve(process.argv[2] ?? "dist/index.js");
const harmony = await import(pathToFileURL(modulePath).href);
const encoding = harmony.loadHarmonyEncoding("HarmonyGptOss");

// A fixed pseudo-random mix of prose and code, with "<" and multi-byte characters.
const VOCABULARY = (
  "the|model|streams|text|while|parser|reads|each|token|and|returns|state|of|a|reply|that|may|" +
  "hold|code|like|if|(a < b)|{|}|return|x;|café|naïve|😀|\n|```|->|<div>"
).split("|");
let seed = 1;
const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
const words = Array.from({ length: 32_000 }, () => {
  return VOCABULARY[Math.floor(random() * VOCABULARY.length)];
});

function streamOnce(tokens, body) {
  const parser = new harmony.StreamableParser(encoding, harmony.Role.ASSISTANT);
  const started = performance.now();
  let shown = "";
  for (const token of tokens) {
    parser.process(token);
    // The stop token ends the message, and currentContent is "" after it.
    const content = parser.currentContent;
    if (content !== "") shown = content;
  }
  parser.processEos();
  const ms = performance.now() - started;
  return { ms, correct: shown === body && parser.messages[0]?.content[0]?.text === body };
}

/** Streams the first `wordCount` words, repeating for at least 200 ms, and reports the median. */
function stream(wordCount) {
  const body = words.slice(0, wordCount).join(" ");
  const tokens = harmony.tokenizeCompletionString(`<|channel|>final<|message|>${body}<|return|>`);
  const runs = [];
  let correct = true;
  const started = performance.now();
  do {
    const run = streamOnce(tokens, body);
    runs.push(run.ms);
    correct &&= run.correct;
  } while (performance.now() - started < 200);
  runs.sort((a, b) => a - b);
  const ms = runs[Math.floor(runs.length / 2)];
  return {
    tokens: tokens.length,
    runs: runs.length,
    ms: Number(ms.toFixed(1)),
    usPerToken: Number(((ms * 1000) / tokens.length).toFixed(2)),
    correct,
  };
}

// Warm up the JIT so the shortest reply is not timed on cold code.
stream(2_000);
const results = [2_000, 4_000, 8_000, 16_000, 32_000].map(stream);
console.log(JSON.stringify(results, null, 2));
if (results.some((result) => !result.correct)) process.exitCode = 1;
