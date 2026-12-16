#!/usr/bin/env node
// Type-checks and runs the code examples in this repository's docs against the installed
// package, and compares what each prints with the docs. Run from a project that installed the
// packed package, so `import ... from "openai-harmony-js"` resolves, with Node 22.18 or later,
// which runs TypeScript by stripping its types:
//   node <repo>/scripts/docs/check-examples.mjs            # check
//   node <repo>/scripts/docs/check-examples.mjs --update   # rewrite the docs' output blocks
// Every ```ts block must be followed, after only blank lines, by a ```text block holding exactly
// what it prints.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DOCS = ["README.md", "docs/migration-2.0.md"];
const OTHER_TYPESCRIPT = new Set(["typescript", "tsx", "mts", "js", "javascript", "mjs"]);
const FENCE = /^```(\S*)\n([\s\S]*?)^```\n/gm;
const update = process.argv.includes("--update");

/** The examples of one doc, each with the output block that follows it. */
function examples(doc, markdown) {
  const blocks = [...markdown.matchAll(FENCE)].map((m) => ({
    lang: m[1],
    body: m[2],
    start: m.index,
    end: m.index + m[0].length,
  }));
  const lineOf = (offset) => markdown.slice(0, offset).split("\n").length;
  const found = [];
  for (const [i, block] of blocks.entries()) {
    if (OTHER_TYPESCRIPT.has(block.lang)) {
      throw new Error(`${doc}:${lineOf(block.start)}: tag code examples \`\`\`ts`);
    }
    if (block.lang !== "ts") continue;
    const next = blocks[i + 1];
    const between = next === undefined ? "" : markdown.slice(block.end, next.start);
    if (next?.lang !== "text" || between.trim() !== "") {
      throw new Error(
        `${doc}:${lineOf(block.start)}: the example has no \`\`\`text output block after it`,
      );
    }
    found.push({ line: lineOf(block.start), code: block.body, output: next });
  }
  if (found.length === 0) throw new Error(`${doc} has no examples`);
  return found;
}

const docs = DOCS.map((doc) => {
  const markdown = readFileSync(join(root, doc), "utf8").replace(/\r\n/g, "\n");
  return { doc, markdown, examples: examples(doc, markdown) };
});

const work = mkdtempSync(join(process.cwd(), ".examples-"));
const problems = [];
try {
  for (const entry of docs) {
    for (const [i, example] of entry.examples.entries()) {
      example.path = join(work, `${entry.doc.replace(/\W/g, "_")}-${i + 1}.mts`);
      writeFileSync(example.path, example.code);
    }
  }
  writeFileSync(
    join(work, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: "es2022",
        module: "nodenext",
        moduleResolution: "nodenext",
        lib: ["es2022", "dom"],
        types: [],
      },
      include: ["*.mts"],
    }),
  );
  const tsc = spawnSync(
    process.execPath,
    [join(root, "node_modules", "typescript", "bin", "tsc"), "-p", work],
    { encoding: "utf8" },
  );
  if (tsc.status !== 0)
    problems.push(`the examples do not type-check:\n${tsc.stdout}${tsc.stderr}`);

  for (const entry of docs) {
    for (const example of entry.examples) {
      const where = `${entry.doc}:${example.line}`;
      const run = spawnSync(process.execPath, [example.path], {
        encoding: "utf8",
        cwd: process.cwd(),
      });
      example.printed = run.stdout;
      if (run.status !== 0) {
        problems.push(`${where}: the example failed:\n${run.stdout}${run.stderr}`);
      } else if (!update && run.stdout !== example.output.body) {
        problems.push(`${where}: printed\n${run.stdout}\ninstead of\n${example.output.body}`);
      } else {
        console.log(`${where}: ${update ? "ran" : "prints the documented output"}`);
      }
    }
    if (update && problems.length === 0) {
      let markdown = entry.markdown;
      // From the end, so earlier offsets stay valid.
      for (const example of [...entry.examples].reverse()) {
        markdown = `${markdown.slice(0, example.output.start)}\`\`\`text\n${example.printed}\`\`\`\n${markdown.slice(example.output.end)}`;
      }
      writeFileSync(join(root, entry.doc), markdown);
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

const count = docs.reduce((total, entry) => total + entry.examples.length, 0);
for (const problem of problems) console.error(problem);
console.log(`${count} examples in ${docs.length} docs, ${problems.length} problems`);
process.exit(problems.length > 0 ? 1 : 0);
