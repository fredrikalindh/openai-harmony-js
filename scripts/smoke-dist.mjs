#!/usr/bin/env node
// Run from an empty project that installed the packed tarball: checks what a consumer gets.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(join(process.cwd(), "index.js"));
const pkgPath = require.resolve("openai-harmony-js/package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
assert.ok(existsSync(join(dirname(pkgPath), pkg.types)), `types file ${pkg.types} is not packed`);
for (const field of [
  "dependencies",
  "peerDependencies",
  "optionalDependencies",
  "bundledDependencies",
]) {
  assert.deepEqual(pkg[field] ?? {}, {}, `the package must have no ${field}`);
}
const packed = readdirSync(dirname(pkgPath), { recursive: true }).map(String);
assert.deepEqual(
  packed.filter((file) => file.endsWith(".wasm")),
  [],
  "the package must ship no WebAssembly",
);
const bytes = packed
  .map((file) => join(dirname(pkgPath), file))
  .filter((path) => statSync(path).isFile())
  .reduce((total, path) => total + statSync(path).size, 0);
assert.ok(bytes < 3_000_000, `the installed package is ${bytes} bytes, over its 3 MB budget`);
assert.deepEqual(Object.keys(pkg.exports).sort(), [".", "./package.json"]);
assert.equal(require("openai-harmony-js/package.json").version, pkg.version);
const readme = readFileSync(join(dirname(pkgPath), "README.md"), "utf8");
const reference = readme.slice(
  readme.indexOf("### API reference"),
  readme.indexOf("### Upstream parity"),
);
const undocumented = Object.keys(await import("openai-harmony-js")).filter(
  (name) => !reference.includes(`\`${name}`),
);
assert.deepEqual(undocumented, [], "every export must be in the README's API reference");

const mod = await import("openai-harmony-js");
const conversation = mod.Conversation.fromMessages([
  mod.Message.fromRoleAndContent(mod.Role.SYSTEM, mod.SystemContent.new().withBrowserTool()),
  mod.Message.fromRoleAndContent(mod.Role.USER, "Hello"),
]);
assert.deepEqual(mod.Conversation.fromJson(JSON.stringify(conversation)), conversation);

const encoding = mod.loadHarmonyEncoding("HARMONY_GPT_OSS");
const text = "<|start|>user<|message|>Hello<|end|>";
const tokens = encoding.encode(text, { allowedSpecial: "all" });
assert.deepEqual(tokens.slice(0, 3), [200006, 1428, 200008]);
assert.equal(encoding.decodeUtf8(tokens), text);
const hello = mod.Message.fromRoleAndContent(mod.Role.USER, "Hello");
const rendered = encoding.render(hello);
assert.deepEqual(rendered, tokens);
assert.deepEqual(
  encoding.parseMessagesFromCompletionTokens(rendered).map((m) => m.toDict()),
  [hello.toDict()],
);

console.log(`smoke ok: ${pkg.name}@${pkg.version} on Node ${process.version}`);
