#!/usr/bin/env node
// Run from an empty project that installed the packed tarball: checks what a consumer gets.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(join(process.cwd(), "index.js"));
const pkgPath = require.resolve("openai-harmony-js/package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
assert.ok(existsSync(join(dirname(pkgPath), pkg.types)), `types file ${pkg.types} is not packed`);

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
