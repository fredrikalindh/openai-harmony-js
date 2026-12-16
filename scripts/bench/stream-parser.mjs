#!/usr/bin/env node
// Feeds a long reply to HarmonyStreamParser one character at a time, as a server streaming text
// might, and prints how long it took. Usage: node scripts/bench/stream-parser.mjs [words] [module]
// (default 42000 words, about 100k tokens, and ./dist/index.js; run `bun run build` first).
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const words = Number(process.argv[2] ?? 42_000);
const modulePath = resolve(process.argv[3] ?? "dist/index.js");
const harmony = await import(pathToFileURL(modulePath).href);

// A fixed pseudo-random mix of prose and code, with "<" and multi-byte characters.
const VOCABULARY = (
  "the|model|streams|text|while|parser|reads|each|chunk|and|returns|state|of|a|reply|that|may|" +
  "hold|code|like|if|(a < b)|{|}|return|x;|café|naïve|😀|\n|```|->|<div>"
).split("|");
let seed = 1;
const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
const body = Array.from(
  { length: words },
  () => VOCABULARY[Math.floor(random() * VOCABULARY.length)],
).join(" ");
const reply =
  `<|channel|>analysis<|message|>${body}<|end|>` +
  `<|start|>assistant<|channel|>final<|message|>${body}<|return|>`;

const tokens = harmony.tokenizeCompletionString(reply).length;
const chunks = reply.split("");
const parser = new harmony.HarmonyStreamParser();
const started = performance.now();
let state;
for (const chunk of chunks) state = parser.addContent(chunk);
const ms = performance.now() - started;

const correct = state.isComplete && state.currentFinal === body && state.currentAnalysis === body;
console.log(
  JSON.stringify({ tokens, chunks: chunks.length, ms: Math.round(ms), correct }, null, 2),
);
if (!correct) process.exitCode = 1;
