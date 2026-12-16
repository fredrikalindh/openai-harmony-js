import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sourceFiles(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

describe("the published package", () => {
  it("is plain TypeScript with no runtime dependencies or WebAssembly", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Record<
      string,
      unknown
    >;
    for (const field of [
      "dependencies",
      "peerDependencies",
      "optionalDependencies",
      "bundledDependencies",
    ]) {
      expect(pkg[field] ?? {}, field).toEqual({});
    }
    const files = sourceFiles(join(root, "src"));
    expect(files.filter((file) => !file.endsWith(".ts"))).toEqual([]);
    const wasm = files.filter((file) => /WebAssembly|\.wasm\b/.test(readFileSync(file, "utf8")));
    expect(wasm).toEqual([]);
  });
});
