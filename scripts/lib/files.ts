import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Reads a repository file by path relative to the repo root, or returns undefined when missing. */
export type FileReader = (path: string) => string | undefined;

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const workingTreeReader: FileReader = (path) => {
  const absolute = join(REPO_ROOT, path);
  return existsSync(absolute) ? readFileSync(absolute, "utf8") : undefined;
};

/** Reads files as they are at a git revision. */
export function gitReader(ref: string): FileReader {
  return (path) => {
    try {
      return execFileSync("git", ["show", `${ref}:${path}`], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      return undefined;
    }
  };
}
