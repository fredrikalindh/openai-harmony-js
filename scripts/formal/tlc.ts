// Model-checks spec/StreamableParser.tla with TLC (its whole state graph, so streams of every
// length) and records the steps the model allows.
// Usage: bun scripts/formal/tlc.ts [--check]
//   writes spec/edges.txt, or with --check fails when it differs from what TLC finds.
// Needs Java 11 or later. Downloads the pinned tla2tools.jar once and verifies its checksum.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// A stable release whose jar no longer changes; the newest release may still be re-uploaded.
const TLA_VERSION = "1.7.4";
const JAR_URL = `https://github.com/tlaplus/tlaplus/releases/download/v${TLA_VERSION}/tla2tools.jar`;
const JAR_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const specDir = join(root, "spec");
const edgesFile = join(specDir, "edges.txt");
const jar = join(root, "node_modules", ".cache", `tla2tools-${TLA_VERSION}.jar`);

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function ensureJar(): Promise<void> {
  if (existsSync(jar) && sha256(readFileSync(jar)) === JAR_SHA256) return;
  const response = await fetch(JAR_URL);
  if (!response.ok) throw new Error(`downloading ${JAR_URL} failed: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const actual = sha256(bytes);
  if (actual !== JAR_SHA256)
    throw new Error(`tla2tools.jar sha256 is ${actual}, expected ${JAR_SHA256}`);
  mkdirSync(dirname(jar), { recursive: true });
  writeFileSync(jar, bytes);
}

/** Runs TLC; returns its output and the distinct edges of every reachable state. */
function runTlc(): { output: string; edges: string[] } {
  const work = mkdtempSync(join(tmpdir(), "tlc-"));
  try {
    const dump = join(work, "states");
    let output: string;
    try {
      output = execFileSync(
        "java",
        [
          "-XX:+UseParallelGC",
          "-cp",
          jar,
          "tlc2.TLC",
          "-workers",
          "auto",
          "-metadir",
          join(work, "meta"),
          "-dump",
          dump,
          "-config",
          "StreamableParser.cfg",
          "StreamableParser.tla",
        ],
        { cwd: specDir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
      );
    } catch (error) {
      const failed = error as { stdout?: string };
      throw new Error(`TLC found a problem:\n${failed.stdout ?? String(error)}`);
    }
    if (!output.includes("Model checking completed. No error has been found.")) {
      throw new Error(`TLC did not complete cleanly:\n${output}`);
    }
    const states = readFileSync(`${dump}.dump`, "utf8");
    const edges = new Set<string>();
    for (const match of states.matchAll(/^\/\\ edge = "(.*)"$/gm)) {
      if (match[1] !== undefined && match[1] !== "init") edges.add(match[1]);
    }
    return { output, edges: [...edges].sort() };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

await ensureJar();
const { output, edges } = runTlc();
for (const line of output.split("\n")) {
  if (/^(Model checking completed|\d+ states generated|The depth|Finished in)/.test(line))
    console.log(line);
}
const text = `${edges.join("\n")}\n`;
if (process.argv.includes("--check")) {
  const committed = existsSync(edgesFile) ? readFileSync(edgesFile, "utf8") : "";
  if (committed !== text) {
    const before = new Set(committed.split("\n").filter(Boolean));
    for (const edge of edges) if (!before.has(edge)) console.error(`  added: ${edge}`);
    for (const edge of before) if (!edges.includes(edge)) console.error(`  removed: ${edge}`);
    console.error("spec/edges.txt differs from the model; run bun run formal:record");
    process.exit(1);
  }
  console.log(`spec/edges.txt matches the model (${edges.length} steps)`);
} else {
  writeFileSync(edgesFile, text);
  console.log(`wrote spec/edges.txt (${edges.length} steps)`);
}
