import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { spawn } from "node:child_process";
import http from "node:http";
import { prepareClaudeModelAdditions } from "../scripts/claude-model-additions.mjs";

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-catalog-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, file: path.join(dir, "models.json") };
}
test("reviewed addition preserves credentials, custom models and native context", t => {
  const { file } = fixture(t);
  fs.writeFileSync(file, JSON.stringify({ providers: { anthropic: { apiKey: "$TEST_KEY", models: [{ id: "custom", contextWindow: 12000 }] }, agent_watch_claude: { baseUrl: "http://127.0.0.1:17922" } } }));
  prepareClaudeModelAdditions(file).apply();
  const data = JSON.parse(fs.readFileSync(file));
  assert.equal(data.providers.anthropic.apiKey, "$TEST_KEY");
  assert.equal(data.providers.anthropic.models[0].contextWindow, 12000);
  const added = data.providers.anthropic.models[1];
  assert.equal(added.id, "claude-sonnet-5-5");
  assert.equal(added.contextWindow, 1_000_000);
  assert.equal(added.maxTokens, 128_000);
  assert.equal(added.thinkingLevelMap.off, null);
  assert.equal(added.compat.supportsTemperature, false);
  assert.equal(data.providers.agent_watch_claude.baseUrl, "http://127.0.0.1:17922");
  // Claude Haiku 5.5 (2026-10-07): the official tiered price, five times above 100k input tokens.
  const haiku = data.providers.anthropic.models.find(model => model.id === "claude-haiku-5-5");
  assert.deepEqual([haiku.contextWindow, haiku.maxTokens, haiku.cost.input, haiku.cost.output, haiku.cost.cacheRead],
    [1_000_000, 128_000, 0.1, 0.5, 0.01]);
  assert.deepEqual(haiku.cost.tiers, [{ inputTokensAbove: 100000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }]);
  assert.equal(haiku.thinkingLevelMap.off, null);
  assert.equal(prepareClaudeModelAdditions(file), null);
});
test("never overwrites existing model, custom endpoint or concurrent edit", t => {
  const { file } = fixture(t);
  fs.writeFileSync(file, JSON.stringify({ providers: { anthropic: { models: [{ id: "claude-sonnet-5-5", contextWindow: 800000 }] } } }));
  prepareClaudeModelAdditions(file).apply();
  const kept = JSON.parse(fs.readFileSync(file)).providers.anthropic.models;
  assert.deepEqual(kept.map(model => [model.id, model.contextWindow]), [["claude-sonnet-5-5", 800000], ["claude-haiku-5-5", 1_000_000],
    ["claude-opus-5-6", 1_000_000], ["claude-sonnet-5-6", 1_000_000]],
    "an existing entry is kept as it is; only the missing models are added");
  assert.equal(prepareClaudeModelAdditions(file), null);
  fs.writeFileSync(file, JSON.stringify({ providers: { anthropic: { baseUrl: "https://example.invalid" } } }));
  assert.equal(prepareClaudeModelAdditions(file), null);
  fs.writeFileSync(file, "{}"); const plan = prepareClaudeModelAdditions(file);
  fs.writeFileSync(file, '{"changed":true}');
  assert.throws(() => plan.apply(), /changed/);
});
test("reads a commented models.json like Pi and leaves its comments alone", t => {
  const { dir, file } = fixture(t);
  const commented = '// ==== member notes ====\n{\n  "providers": { "anthropic": { "apiKey": "$K", "models": [{ "id": "a//b" },] } }\n}\n';
  fs.writeFileSync(file, commented);
  const plan = prepareClaudeModelAdditions(file);
  assert.match(plan.skipped, /comments/); plan.apply();
  assert.equal(fs.readFileSync(file, "utf8"), commented);
  const settings = path.join(dir, "settings.json");
  const run = spawnSync("bash", [path.resolve("scripts/configure-model-scope.sh"), "--preset", "full", "--settings", settings, "--default-model", "openai-codex/gpt-6-sol:high", "--keep-member-choices"], { cwd: dir, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr); assert.match(run.stdout, /note: .*has comments/);
  assert.equal(fs.readFileSync(file, "utf8"), commented);
  fs.writeFileSync(file, "\uFEFF{}"); prepareClaudeModelAdditions(file).apply();
  assert.ok(JSON.parse(fs.readFileSync(file, "utf8")).providers.anthropic.models.length > 0, "a BOM alone is still plain JSON");
  fs.writeFileSync(file, "// only a comment\n{ broken");
  assert.throws(() => prepareClaudeModelAdditions(file), /Cannot read model configuration/);
});
test("dry-run writes neither settings nor catalog; explicit setup works outside repo", t => {
  const { dir, file } = fixture(t), settings = path.join(dir, "settings.json");
  const script = path.resolve("scripts/configure-model-scope.sh");
  const args = [script, "--preset", "claude", "--settings", settings, "--default-model", "anthropic/claude-sonnet-5-5:high"];
  const dry = spawnSync("bash", [...args, "--dry-run"], { cwd: dir, encoding: "utf8" });
  assert.equal(dry.status, 0, dry.stderr); assert.equal(fs.existsSync(file), false); assert.equal(fs.existsSync(settings), false);
  const applied = spawnSync("bash", args, { cwd: dir, encoding: "utf8" });
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(JSON.parse(fs.readFileSync(settings)).defaultModel, "claude-sonnet-5-5");
  // Pi reads this isolated catalog without credentials or any provider request.
  const listed = spawnSync("pi", ["--list-models", "sonnet-5-5"], {
    env: { ...process.env, PI_CODING_AGENT_DIR: dir, ANTHROPIC_API_KEY: "synthetic-catalog-only", PIAGENT_NO_UPDATE_CHECK: "1" }, encoding: "utf8", timeout: 30000
  });
  if (listed.error?.code === "ENOENT") return t.diagnostic("native Pi not installed; catalog CLI check not run");
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /claude-sonnet-5-5/);
});

test("installed Pi sends Sonnet 5.5 adaptive request and reads a synthetic SSE response", { timeout: 35000 }, async t => {
  if (spawnSync("pi", ["--version"], { encoding: "utf8" }).error?.code === "ENOENT") return t.skip("Pi CLI is not installed");
  const { dir, file } = fixture(t);
  prepareClaudeModelAdditions(file).apply();
  const bodies = [];
  const server = http.createServer(async (req, res) => {
    let body = ""; for await (const chunk of req) body += chunk;
    bodies.push(JSON.parse(body));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const events = [
      { type: "message_start", message: { id: "synthetic", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "synthetic-ok" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: "message_stop" }
    ];
    res.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const data = JSON.parse(fs.readFileSync(file));
  data.providers.anthropic.baseUrl = `http://127.0.0.1:${server.address().port}`;
  data.providers.anthropic.apiKey = "synthetic-local-only";
  fs.writeFileSync(file, JSON.stringify(data));
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ packages: [], extensions: [], checkForUpdates: false }));
  const child = spawn("pi", ["--no-extensions", "--no-skills", "--no-prompt-templates", "--no-session", "--provider", "anthropic", "--model", "claude-sonnet-5-5", "--thinking", "high", "--print", "Reply briefly."], {
    cwd: dir, env: { ...process.env, PI_CODING_AGENT_DIR: dir, ANTHROPIC_API_KEY: "synthetic-local-only", PIAGENT_NO_UPDATE_CHECK: "1" }, stdio: ["ignore", "pipe", "pipe"]
  });
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
  let output = "", error = ""; child.stdout.on("data", c => { output += c; }); child.stderr.on("data", c => { error += c; });
  const code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
  assert.equal(code, 0, error); assert.match(output, /synthetic-ok/); assert.equal(bodies.length, 1);
  assert.equal(bodies[0].model, "claude-sonnet-5-5");
  assert.equal(bodies[0].thinking.type, "adaptive");
  assert.equal(bodies[0].thinking.budget_tokens, undefined);
  assert.equal(bodies[0].temperature, undefined);
  assert.equal(bodies[0].output_config.effort, "high");
});
test("company sessions know Claude Haiku 5.5 although the pinned Pi does not", async () => {
  const { nativeManagedModel } = await import("../packages/piagent-core/managed/native-catalog.mjs");
  const runtime = { getModel: () => undefined };
  const haiku = nativeManagedModel(runtime, "anthropic", "claude-haiku-5-5");
  assert.deepEqual([haiku.name, haiku.contextWindow, haiku.maxTokens, haiku.cost.tiers[0].inputTokensAbove], ["Claude Haiku 5.5", 1_000_000, 128_000, 100000]);
  haiku.cost.input = 9;
  assert.equal(nativeManagedModel(runtime, "anthropic", "claude-haiku-5-5").cost.input, 0.1, "each caller gets its own copy");
  const native = { id: "claude-haiku-5-5", contextWindow: 1 };
  assert.equal(nativeManagedModel({ getModel: () => native }, "anthropic", "claude-haiku-5-5"), native, "a Pi that knows it wins");
});
test("company sessions know Claude Opus 5.6 and Sonnet 5.6 although the pinned Pi does not", async () => {
  const { nativeManagedModel } = await import("../packages/piagent-core/managed/native-catalog.mjs");
  const reviewed = JSON.parse(fs.readFileSync(new URL("../catalog/claude-model-additions.json", import.meta.url), "utf8")).models;
  for (const [id, name, cost] of [
    ["claude-opus-5-6", "Claude Opus 5.6", { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }],
    ["claude-sonnet-5-6", "Claude Sonnet 5.6", { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }],
  ]) {
    const model = nativeManagedModel({ getModel: () => undefined }, "anthropic", id);
    assert.deepEqual([model.id, model.name, model.contextWindow, model.maxTokens, model.cost], [id, name, 1_000_000, 128_000, cost]);
    assert.deepEqual([model.thinkingLevelMap.off, model.thinkingLevelMap.minimal, model.thinkingLevelMap.max], [null, null, "max"], "thinking cannot be turned off");
    assert.equal(model.compat.supportsTemperature, false);
    assert.deepEqual(reviewed.find(entry => entry.id === id).cost, cost, "personal sessions carry the same price");
    const native = { id, contextWindow: 1 };
    assert.equal(nativeManagedModel({ getModel: () => native }, "anthropic", id), native, "a Pi that knows it wins");
  }
});
test("company sessions know GPT-6.2 Astra and Sol at the 272k window of their base price", async () => {
  const { nativeManagedModel } = await import("../packages/piagent-core/managed/native-catalog.mjs");
  const runtime = { getModel: () => undefined };
  const astra = nativeManagedModel(runtime, "openai-codex", "gpt-6.2-astra");
  const sol = nativeManagedModel(runtime, "openai-codex", "gpt-6.2-sol");
  assert.deepEqual([astra.name, astra.provider, astra.contextWindow, astra.maxTokens, astra.cost.input, astra.cost.output, astra.cost.cacheRead, astra.cost.tiers[0].output],
    ["GPT-6.2 Astra", "openai-codex", 272000, 128000, 8, 40, 0.4, 60]);
  assert.deepEqual([sol.name, sol.contextWindow, sol.cost.input, sol.cost.output, sol.cost.tiers[0].inputTokensAbove], ["GPT-6.2 Sol", 272000, 2, 10, 272000]);
  assert.equal(astra.thinkingLevelMap.max, "max"); assert.equal(astra.thinkingLevelMap.off, null);
  astra.cost.tiers[0].input = 99;
  assert.equal(nativeManagedModel(runtime, "openai-codex", "gpt-6.1-sol").cost.tiers[0].input, 4, "the shared GPT-6.1 Sol shape is not changed by a caller");
  const host = { id: "gpt-6.2-sol", contextWindow: 500000 };
  assert.equal(nativeManagedModel({ getModel: () => host }, "openai-codex", "gpt-6.2-sol").contextWindow, 272000, "a newer Pi that offers 500k is held to 272k");
});
test("company sessions know GPT-6.3 Astra at 272k with GPT-6.2 Astra's prices", async () => {
  const { nativeManagedModel } = await import("../packages/piagent-core/managed/native-catalog.mjs");
  const runtime = { getModel: () => undefined };
  const astra = nativeManagedModel(runtime, "openai-codex", "gpt-6.3-astra");
  assert.deepEqual([astra.name, astra.provider, astra.contextWindow, astra.maxTokens, astra.cost.input, astra.cost.output, astra.cost.cacheRead, astra.cost.cacheWrite, astra.cost.tiers[0].inputTokensAbove, astra.cost.tiers[0].output],
    ["GPT-6.3 Astra", "openai-codex", 272000, 128000, 8, 40, 0.4, 10, 272000, 60]);
  assert.equal(astra.thinkingLevelMap.max, "max");
  astra.cost.input = 99;
  assert.equal(nativeManagedModel(runtime, "openai-codex", "gpt-6.2-astra").cost.input, 8, "GPT-6.2 Astra is not changed by a caller");
  const host = { id: "gpt-6.3-astra", contextWindow: 1050000 };
  assert.equal(nativeManagedModel({ getModel: () => host }, "openai-codex", "gpt-6.3-astra").contextWindow, 272000, "a newer Pi with the API window is held to 272k");
});
