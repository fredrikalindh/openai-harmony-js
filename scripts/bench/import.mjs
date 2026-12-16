#!/usr/bin/env node
// Prints how long importing the package takes and the process's memory right after, in a fresh
// process. Usage: node scripts/bench/import.mjs [module] (default ./dist/index.js).
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const url = pathToFileURL(resolve(process.argv[2] ?? "dist/index.js")).href;
const rssBeforeMB = process.memoryUsage().rss / 2 ** 20;
const started = performance.now();
await import(url);
const ms = performance.now() - started;
const rssAfterMB = process.memoryUsage().rss / 2 ** 20;
console.log(
  JSON.stringify(
    {
      importMs: Math.round(ms),
      rssBeforeMB: Math.round(rssBeforeMB),
      rssAfterMB: Math.round(rssAfterMB),
    },
    null,
    2,
  ),
);
