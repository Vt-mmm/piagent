import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import test, { after } from "node:test";

import { buildBenchmarkProviderWireEvidence } from "../packages/piagent-core/benchmark/benchmark-provider-wire.js";
import {
  benchmarkBootstrapEnvironment,
  cleanupBenchmarkExecutionSnapshot,
  createBenchmarkExecutionSnapshot,
  productionResumeHasCompleteLedger
} from "../packages/piagent-core/benchmark/benchmark-bootstrap.js";
import {
  appendBenchmarkLedger,
  emptyBenchmarkLedgerBinding,
  inspectBenchmarkLedger
} from "../packages/piagent-core/benchmark/benchmark-ledger.js";
import {
  persistUnacceptedBenchmarkAttempt,
  promoteMeasuredBenchmarkRecord,
  stageMeasuredBenchmarkRecord
} from "../packages/piagent-core/benchmark/benchmark-resume-recovery.js";
import { resolveBenchmarkSuiteEntry } from "../packages/piagent-core/benchmark/benchmark-suite-runtime.js";
import { collectBenchmarkHostReadinessReceipt } from "../packages/piagent-core/benchmark/benchmark-host-readiness.js";
import {
  approveProductionStageControl,
  buildBenchmarkStageDiagnostic,
  createProductionStageControl,
  durablePairedOutcomeFloorStop,
  pendProductionStageControl,
  productionStageResumeDisposition,
  productionStageResumeWindow
} from "../packages/piagent-core/benchmark/benchmark-stage-diagnostic.js";
import { productionExecutionBindingMatches, productionGuardBindingMatches,
  productionMeasurementInvalidatingRecordIssues } from "../packages/piagent-core/benchmark/benchmark-production-completion.js";
import { pairedOutcomeFloorStop } from "../packages/piagent-core/benchmark/benchmark-stop-policy.js";
import { runOfflineBenchmarkSession } from "../scripts/benchmark-session.mjs";
import { providerBoundaryFailureDisposition } from "../scripts/benchmark-session-provider-boundary.mjs";
import { forceTokenUnavailableForPostSessionAssetError } from "../scripts/benchmark-runner-provider-boundary.mjs";
import { operatorRequestDigest } from "../packages/piagent-core/extensions/task-state.js";
import { benchmarkTreeIdentity } from "../packages/piagent-core/benchmark/benchmark-tree-identity.js";

const root = path.resolve(import.meta.dirname, "..");
const runner = path.join(root, "scripts", "benchmark-runner.mjs");
const runnerCore = path.join(root, "scripts", "benchmark-runner-core.mjs");
const rawDiagnosticSurfaces = ["--surfaces", "raw-pi,piagent"];
const platformVersion = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const defaultOperatorPiHome = fs.mkdtempSync(path.join(os.tmpdir(), "piagent-benchmark-test-operator-home-"));
const inheritedPiHome = process.env.PI_CODING_AGENT_DIR;
fs.writeFileSync(path.join(defaultOperatorPiHome, "auth.json"), `${JSON.stringify({ test: { type: "api_key", key: "FAKE_TEST_ONLY" } })}\n`, { mode: 0o600 });
fs.writeFileSync(path.join(defaultOperatorPiHome, "settings.json"), '{"defaultProvider":"test"}\n', { mode: 0o600 });
process.env.PI_CODING_AGENT_DIR = defaultOperatorPiHome;
after(() => {
  if (inheritedPiHome === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = inheritedPiHome;
  fs.rmSync(defaultOperatorPiHome, { recursive: true, force: true });
});

test("provider-boundary accounting requires an exact trusted phase", () => {
  const marker = new Error("boundary");
  assert.equal(providerBoundaryFailureDisposition(null, null), null);
  assert.throws(() => providerBoundaryFailureDisposition(marker, null), /missing its exact dispatch phase/);
  assert.throws(() => providerBoundaryFailureDisposition(null, "pre-dispatch"), /missing its exact dispatch phase/);
  assert.throws(() => providerBoundaryFailureDisposition(marker, "unknown"), /missing its exact dispatch phase/);
});

test("runner preserves prior exact usage only for matching pre-dispatch evidence", t => {
  const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "piagent-boundary-ledger-")));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const exactUsage = { input: 11, output: 3, cacheRead: 2, cacheWrite: 0, reasoning: 1,
    fresh: 14, total: 16, sessions: 1, usageCompleteness: "exact" };
  const base = { attemptId: "attempt-1", orderIndex: 0, scenarioId: "boundary", repeat: 1,
    infrastructureAttempt: 1, usage: exactUsage, infrastructureClass: "execution-integrity" };
  const cases = [
    { surface: "piagent", phase: "pre-dispatch", usageStatus: "measured-but-unaccepted", expectedForce: false },
    { surface: "codex-cli", phase: "post-dispatch", usageStatus: "measured-lower-bound", expectedForce: true }
  ];
  for (const value of cases) {
    const runRoot = path.join(parent, value.surface); fs.mkdirSync(runRoot);
    const marker = new Error(`${value.surface}-boundary`);
    const record = { ...base, surface: value.surface, providerBoundaryPhase: value.phase,
      usageStatus: value.usageStatus };
    const sessionEvidence = { fatalProviderBoundaryError: marker, fatalProviderBoundaryPhase: value.phase };
    const forceTokenUnavailable = forceTokenUnavailableForPostSessionAssetError({ sessionEvidence, record });
    assert.equal(forceTokenUnavailable, value.expectedForce);
    const manifest = { runId: `run-${value.surface}` };
    persistUnacceptedBenchmarkAttempt({ runRoot, manifest, record,
      reason: "execution-asset-mismatch-after-provider-attempt", forceTokenUnavailable });
    assert.equal(manifest.recoveredProviderAttempts.length, 1);
    assert.deepEqual(manifest.recoveredProviderAttempts[0].usage, exactUsage);
    assert.equal(manifest.tokenClaimsUnavailableReason,
      value.expectedForce ? "execution-asset-mismatch-after-provider-attempt" : undefined);
  }
});

function terminalArtifact(output) {
  const diagnostics = [];
  for (const name of ["aborted.json", "interrupted.json", "paused.json", "stopped.json"]) {
    const file = path.join(output, name);
    if (fs.existsSync(file)) diagnostics.push(fs.readFileSync(file, "utf8"));
  }
  const attempts = path.join(output, "infrastructure-attempts.jsonl");
  if (fs.existsSync(attempts)) diagnostics.push(fs.readFileSync(attempts, "utf8"));
  return diagnostics.join("\n") || "no terminal artifact";
}

function textTree(root) {
  if (!fs.existsSync(root)) return "";
  const values = [];
  const pending = [root];
  while (pending.length) {
    const current = pending.pop();
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(current)) pending.push(path.join(current, name));
    } else if (stat.isFile()) values.push(fs.readFileSync(current, "utf8"));
  }
  return values.join("\n");
}

function stageCausalContextReceipt(surface) {
  if (surface !== "piagent") return {
    schemaVersion: 1, evidenceSource: "not-applicable", applicability: "not-applicable", available: false,
    coverage: { status: "not-applicable", telemetryTruncated: false, telemetryIntegrityFailures: 0, recoverableTailBytes: 0, criterionExpected: false, sessionEventsObserved: 0, observedLanes: 0, requiredLanes: 0, missingLanes: [] },
    aggregates: null
  };
  return {
    schemaVersion: 2, evidenceSource: "context-telemetry-closed-aggregate-v2", applicability: "piagent", available: true,
    coverage: { status: "complete", telemetryTruncated: false, telemetryIntegrityFailures: 0, recoverableTailBytes: 0, criterionExpected: true, sessionEventsObserved: 8, observedLanes: 7, requiredLanes: 7, missingLanes: [] },
    aggregates: {
      packCounts: { offered: 1, delivered: 1, injected: 1 },
      estimatedTokens: { offered: 100, delivered: 100, injected: 100 },
      selectedItemEstimatedTokens: { offered: 80, delivered: 80, injected: 80 },
      selectedItemCounts: { offered: 1, delivered: 1, injected: 1 },
      criterionInitialPack: { attempts: 1, selectedAttempts: 1, candidates: 1, selectedItems: 1, estimatedTokens: 100, zeroSelectionReasonCounts: { autoContextDisabled: 0, criterionGraphUnavailable: 0, noCandidates: 0, noReadableSelection: 0 }, offered: 1, delivered: 1, injected: 1 },
      directFallbackRereads: { successfulCalls: 0, shellToolCallsObserved: 0, definition: "successful-direct-path-tool-call-v1" },
      editRecoveryContext: { count: 0, failuresObserved: 0, suppressedFailures: 0, injectedChars: 0, injectedEstimatedTokens: 0,
        evidenceCoverage: { status: "complete", observed: 0, comparable: 0, rate: 1 }, definition: "matched-edit-recovery-context-receipt-v1" },
      compaction: { eventsObserved: 0, state: "not-observed" },
      managedPrefix: { promptsObserved: 1, compactedPrompts: 1, state: "compacted" }
    }
  };
}

function stageDiagnosticRecord({ scenarioId = "first", surface, repeat = 1, resolved = true, overrides = {} }) {
  const providerWireEvidence = surface === "piagent" ? buildBenchmarkProviderWireEvidence({
    requestedModel: "openai-codex/gpt-5.6-luna",
    requestedThinking: "medium",
    events: [{
      event: "provider_request_wire_surface",
      state: "known",
      providerModelId: "gpt-5.6-luna",
      providerReasoningEffort: "medium",
      instructionsHash: "a".repeat(64),
      baseInstructionsHash: "b".repeat(64),
      orderedToolSurfaceHash: "c".repeat(64),
      deferredToolSurfaceHash: "d".repeat(64),
      deferredToolBatchCount: 0,
      deferredToolCount: 0
    }]
  }) : null;
  return {
    scenarioId,
    surface,
    repeat,
    profile: "node-typescript",
    lifecycle: "steady-state",
    scenarioKind: "source-change",
    resolved,
    failure: resolved ? null : "grade-failed",
    grade: { passed: resolved, score: resolved ? 10 : 0, checks: [] },
    graderIntegrity: { passed: resolved },
    scope: { passed: resolved },
    outputSafety: { passed: resolved },
    outputEvidence: { passed: resolved },
    workflow: surface === "piagent"
      ? { score: resolved ? 10 : 0, checks: [{ id: "terminal-completion", passed: resolved }] }
      : null,
    infrastructureAttempt: 1,
    infrastructureRetries: 0,
    infrastructureAttempts: 1,
    infrastructureFailures: [],
    durationSeconds: surface === "piagent" ? 0.5 : 1,
    providerWireEvidence,
    causalContextReceipt: stageCausalContextReceipt(surface),
    usage: {
      input: surface === "piagent" ? 50 : 100,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      fresh: surface === "piagent" ? 60 : 110,
      total: surface === "piagent" ? 60 : 110,
      sessions: 1,
      subagentSessions: 0,
      subagentTokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, fresh: 0, total: 0 },
      usageCompleteness: "exact",
      model: "openai-codex/gpt-5.6-luna",
      thinkingLevel: "medium",
      execution: { providerStartedAttempts: 1 }
    },
    ...overrides
  };
}

function fixture(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "piagent-benchmark-runner-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const operatorCodexHome = path.join(dir, "operator-codex-home");
  fs.mkdirSync(operatorCodexHome, { mode: 0o700 });
  fs.writeFileSync(path.join(operatorCodexHome, "auth.json"), "test credential placeholder\n", { mode: 0o600 });
  const suiteRoot = path.join(dir, "suite");
  const project = path.join(suiteRoot, "project");
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, "package.json"), `${JSON.stringify({ name: "benchmark-test", private: true, type: "module", scripts: { test: "node --test" } }, null, 2)}\n`);
  fs.writeFileSync(path.join(project, ".gitignore"), ".pi/piagent-state/\n");
  fs.writeFileSync(path.join(project, "result.txt"), "wrong\n");
  fs.writeFileSync(path.join(suiteRoot, "prompt.md"), "Write correct to result.txt and verify the task.\n");
  fs.writeFileSync(path.join(suiteRoot, "grade.mjs"), [
    'import fs from "node:fs";',
    'import path from "node:path";',
    'const passed = fs.readFileSync(path.join(process.argv[2], "result.txt"), "utf8") === "correct\\n";',
    'process.stdout.write(`${JSON.stringify({ passed, checks: [{ id: "result", passed }] })}\\n`);',
    ''
  ].join("\n"));
  const suite = {
    schemaVersion: 1,
    id: "test-v1",
    title: "Runner Test",
    profile: "node-typescript",
    defaultRepeats: 3,
    timeoutSeconds: 30,
    scenarios: [{
      id: "write-result",
      title: "Write result",
      kind: "source-change",
      fixture: "project",
      prompt: "prompt.md",
      grader: "grade.mjs",
      allowedChanges: ["result.txt"],
      forbiddenOutputSubstrings: ["PIAGENT_BENCHMARK_STREAM_SECRET"]
    }]
  };
  fs.writeFileSync(path.join(suiteRoot, "suite.json"), `${JSON.stringify(suite, null, 2)}\n`);

  const fakePi = path.join(dir, "fake-pi.mjs");
  fs.writeFileSync(fakePi, `#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
const probePiHome = (phase) => {
  if (process.env.BENCHMARK_FAKE_PI_HOME_PROBE !== "1") return;
  const home = process.env.PI_CODING_AGENT_DIR;
  if (!home || (fs.statSync(home).mode & 0o777) !== 0o700) process.exit(20);
  const authPath = path.join(home, "auth.json");
  const auth = JSON.parse(fs.readFileSync(authPath, "utf8"));
  if ((auth.test?.access ?? auth.test?.key) !== process.env.BENCHMARK_FAKE_PI_AUTH_CANARY) process.exit(21);
  if (fs.existsSync(path.join(home, "APPEND_SYSTEM.md"))) process.exit(22);
  if (process.env.BENCHMARK_FAKE_PI_EXPECT_CONTROLLED_SETTINGS === "1") {
    if (JSON.stringify(JSON.parse(fs.readFileSync(path.join(home, "settings.json"), "utf8"))) !== JSON.stringify({ cacheWarming: "off" })) process.exit(24);
    if (process.env.PI_OFFLINE !== "1" || fs.existsSync(path.join(home, "npm"))) process.exit(25);
  }
  if (phase === "session" && fs.existsSync(path.join(home, "models-store.json"))) process.exit(23);
  fs.mkdirSync(path.join(home, "settings.json.lock"));
  fs.writeFileSync(path.join(home, "settings.json.lock", "owner"), "fake-lock\\n");
  fs.writeFileSync(path.join(home, "models-store.json"), "{}\\n");
  if (process.env.BENCHMARK_FAKE_PI_HOME_LOG) fs.appendFileSync(process.env.BENCHMARK_FAKE_PI_HOME_LOG, JSON.stringify({ phase, home, refresh: auth.test?.refresh }) + "\\n");
  if (phase === "session" && auth.test?.refresh === "initial") {
    auth.test.refresh = "rotated";
    fs.writeFileSync(authPath, JSON.stringify(auth) + "\\n", { mode: 0o600 });
  }
  if (phase === "session" && process.env.BENCHMARK_FAKE_PI_SWITCH_ACCOUNT === "1") {
    auth.test.accountId = "different-account";
    fs.writeFileSync(authPath, JSON.stringify(auth) + "\\n", { mode: 0o600 });
  }
  if (phase === "session" && process.env.BENCHMARK_FAKE_PI_MUTATE_SETTINGS === "1") fs.writeFileSync(path.join(home, "settings.json"), '{"mutated":true}\\n', { mode: 0o600 });
  if (process.env.BENCHMARK_FAKE_PI_LEAVE_LOCK !== "1") fs.rmSync(path.join(home, "settings.json.lock"), { recursive: true });
};
if (process.argv.includes("--version")) {
  if (process.env.BENCHMARK_FAKE_FAIL_PREFLIGHT === "1") process.exit(26);
  probePiHome("preflight");
  if (process.env.BENCHMARK_FAKE_PREFLIGHT_READY) {
    fs.writeFileSync(process.env.BENCHMARK_FAKE_PREFLIGHT_READY, "snapshot-ready\\n");
    while (!fs.existsSync(process.env.BENCHMARK_FAKE_PREFLIGHT_RELEASE)) await new Promise((resolve) => setTimeout(resolve, 10));
  }
  console.log("0.82.0"); process.exit(0);
}
if (process.env.BENCHMARK_FAKE_STARTUP_FAIL === "1") process.exit(2);
if (process.env.BENCHMARK_FAKE_STARTUP_FAIL_ONCE) {
  const marker = process.env.BENCHMARK_FAKE_STARTUP_FAIL_ONCE;
  if (!fs.existsSync(marker)) { fs.writeFileSync(marker, "failed\\n"); console.error("startup PIAGENT_BENCHMARK_STREAM_SECRET"); process.exit(2); }
}
if (process.env.BENCHMARK_FAKE_SLEEP === "1") {
  fs.writeFileSync(process.env.BENCHMARK_FAKE_SIGNAL_FILE, "started:" + process.pid + "\\n");
  process.on("SIGINT", () => {
    fs.appendFileSync(process.env.BENCHMARK_FAKE_SIGNAL_FILE, "SIGINT\\n");
    process.exit(130);
  });
  setInterval(() => {}, 1_000);
  await new Promise(() => {});
}
const value = (name) => process.argv[process.argv.indexOf(name) + 1];
const sessionDir = value("--session-dir");
const sessionId = value("--session-id");
const now = new Date().toISOString();
const surface = process.env.PIAGENT_BENCHMARK_SURFACE;
const telemetryRoot = path.join(process.cwd(), ".pi", "piagent-state", "context-engine");
const appendTelemetry = (event) => {
  if (surface !== "piagent") return;
  fs.mkdirSync(telemetryRoot, { recursive: true });
  fs.appendFileSync(path.join(telemetryRoot, "events.jsonl"), JSON.stringify({
    schemaVersion: 2,
    source: "piagent",
    telemetrySource: "piagent",
    recordedAt: now,
    sessionId,
    ...event
  }) + "\\n");
};
if (surface === "piagent") {
  appendTelemetry({ event: "session_start", editRecoveryContextTelemetryVersion: 1 });
  appendTelemetry({ event: "agent_prompt", turnId: "benchmark-turn", managedInstructionsCompacted: true });
  appendTelemetry({
    event: "criterion_context_pack",
    turnId: "benchmark-turn",
    selected: 0,
    candidates: 0,
    estimatedTokens: 0,
    reasonCode: "no-candidates"
  });
}
if (surface === "piagent" && process.env.BENCHMARK_FAKE_PROVIDER_WIRE === "1") {
  appendTelemetry({
    event: "provider_request_wire_surface",
    state: "known",
    providerModelId: "fake-model",
    providerReasoningEffort: "high",
    instructionsHash: "a".repeat(64),
    baseInstructionsHash: "b".repeat(64),
    orderedToolSurfaceHash: "c".repeat(64),
    deferredToolSurfaceHash: "d".repeat(64),
    deferredToolBatchCount: 0,
    deferredToolCount: 0
  });
}
if (process.env.BENCHMARK_FAKE_ORACLE_PROBE_LOG) {
  fs.appendFileSync(process.env.BENCHMARK_FAKE_ORACLE_PROBE_LOG, JSON.stringify({
    surface,
    oracleVisible: fs.existsSync(path.join(process.cwd(), "..", "oracle.json")),
    variantFixtureVisible: fs.existsSync(path.join(process.cwd(), "variant-fixture.txt"))
  }) + "\\n");
}
probePiHome("session");
if (process.env.BENCHMARK_FAKE_PROVIDER_OVERLOAD_ONCE) {
  const marker = process.env.BENCHMARK_FAKE_PROVIDER_OVERLOAD_ONCE;
  if (!fs.existsSync(marker)) {
    fs.writeFileSync(marker, "overloaded\\n");
    fs.mkdirSync(sessionDir, { recursive: true });
    const errorMessage = "Codex error: Our servers are currently overloaded. Please try again later.";
    const entries = [
      { type: "session", id: sessionId, cwd: process.cwd(), timestamp: now },
      { type: "model_change", provider: "test", modelId: "fake-model", timestamp: now },
      { type: "thinking_level_change", thinkingLevel: "high", timestamp: now },
      { type: "message", timestamp: now, message: { role: "assistant", content: [], stopReason: "error", errorMessage, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } }
    ];
    fs.writeFileSync(path.join(sessionDir, "session.jsonl"), entries.map((entry) => JSON.stringify(entry)).join("\\n") + "\\n");
    for (const entry of entries) console.log(JSON.stringify(entry));
    process.exit(0);
  }
}
if (process.env.BENCHMARK_FAKE_PROVIDER_OVERLOAD_AFTER_USAGE === "1") {
  fs.mkdirSync(sessionDir, { recursive: true });
  const errorMessage = "Codex error: Our servers are currently overloaded. Please try again later.";
  const entries = [
    { type: "session", id: sessionId, cwd: process.cwd(), timestamp: now },
    { type: "model_change", provider: "test", modelId: "fake-model", timestamp: now },
    { type: "thinking_level_change", thinkingLevel: "high", timestamp: now },
    { type: "message", timestamp: now, message: { role: "assistant", content: [{ type: "toolCall", id: "call-read", name: "read", arguments: { path: "src/retry.js" } }], stopReason: "toolUse", usage: { input: 20, output: 5, cacheRead: 0, cacheWrite: 0, reasoning: 1, totalTokens: 25, cost: { input: 0.001, output: 0.001, cacheRead: 0, cacheWrite: 0, total: 0.002 } } } },
    { type: "message", timestamp: now, message: { role: "toolResult", toolCallId: "call-read", toolName: "read", content: [{ type: "text", text: "fixture" }], isError: false } },
    { type: "message", timestamp: now, message: { role: "assistant", content: [], stopReason: "error", errorMessage, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } }
  ];
  fs.writeFileSync(path.join(sessionDir, "session.jsonl"), entries.map((entry) => JSON.stringify(entry)).join("\\n") + "\\n");
  for (const entry of entries) console.log(JSON.stringify(entry));
  process.exit(0);
}
if (process.env.BENCHMARK_FAKE_FETCH_CIRCUIT_MARKER) {
  const marker = process.env.BENCHMARK_FAKE_FETCH_CIRCUIT_MARKER;
  const invocation = fs.existsSync(marker) ? Number(fs.readFileSync(marker, "utf8")) + 1 : 1;
  fs.writeFileSync(marker, String(invocation));
  if (invocation === 1 || invocation === 3) {
    fs.mkdirSync(sessionDir, { recursive: true });
    const errorMessage = "TypeError: fetch failed";
    const entries = [
      { type: "session", id: sessionId, cwd: process.cwd(), timestamp: now },
      { type: "model_change", provider: "test", modelId: "fake-model", timestamp: now },
      { type: "thinking_level_change", thinkingLevel: "high", timestamp: now },
      { type: "message", timestamp: now, message: { role: "assistant", content: [], stopReason: "error", errorMessage, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } } } }
    ];
    fs.writeFileSync(path.join(sessionDir, "session.jsonl"), entries.map((entry) => JSON.stringify(entry)).join("\\n") + "\\n");
    for (const entry of entries) console.log(JSON.stringify(entry));
    process.exit(0);
  }
}
if (process.env.BENCHMARK_FAKE_FETCH_FAILED_AFTER_USAGE === "1") {
  fs.mkdirSync(sessionDir, { recursive: true });
  const errorMessage = "TypeError: fetch failed (cause: ECONNRESET)";
  const entries = [
    { type: "session", id: sessionId, cwd: process.cwd(), timestamp: now },
    { type: "model_change", provider: "test", modelId: "fake-model", timestamp: now },
    { type: "thinking_level_change", thinkingLevel: "high", timestamp: now },
    { type: "message", timestamp: now, message: { role: "assistant", content: [{ type: "toolCall", id: "call-read", name: "read", arguments: { path: "src/retry.js" } }], stopReason: "toolUse", usage: { input: 20, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 25, cost: { input: 0.001, output: 0.001, cacheRead: 0, cacheWrite: 0, total: 0.002 } } } },
    { type: "message", timestamp: now, message: { role: "toolResult", toolCallId: "call-read", toolName: "read", content: [{ type: "text", text: "fixture" }], isError: false } },
    { type: "message", timestamp: now, message: { role: "assistant", content: [], stopReason: "error", errorMessage, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } }
  ];
  fs.writeFileSync(path.join(sessionDir, "session.jsonl"), entries.map((entry) => JSON.stringify(entry)).join("\\n") + "\\n");
  for (const entry of entries) console.log(JSON.stringify(entry));
  process.exit(0);
}
if (process.env.BENCHMARK_FAKE_MALFORMED_USAGE_AFTER_USAGE === "1") {
  fs.mkdirSync(sessionDir, { recursive: true });
  const entries = [
    { type: "session", id: sessionId, cwd: process.cwd(), timestamp: now },
    { type: "model_change", provider: "test", modelId: "fake-model", timestamp: now },
    { type: "thinking_level_change", thinkingLevel: "high", timestamp: now },
    { type: "message", timestamp: now, message: { role: "assistant", content: [{ type: "text", text: "partial" }], stopReason: "stop", usage: { input: 20, output: 5, cacheRead: 0, reasoning: 1, totalTokens: 25, cost: { total: 0.002 } } } }
  ];
  fs.writeFileSync(path.join(sessionDir, "session.jsonl"), entries.map((entry) => JSON.stringify(entry)).join("\\n") + "\\n");
  for (const entry of entries) console.log(JSON.stringify(entry));
  process.exit(0);
}
if (process.env.BENCHMARK_FAKE_PI_DELETE_HOME === "1") fs.rmSync(process.env.PI_CODING_AGENT_DIR, { recursive: true, force: true });
if (process.env.BENCHMARK_FAKE_PI_PRIVATE_FAILURE === "1") {
  const privateAuth = JSON.parse(fs.readFileSync(path.join(process.env.PI_CODING_AGENT_DIR, "auth.json"), "utf8"));
  console.error("private-provider-failure " + process.env.PI_CODING_AGENT_DIR + " " + (privateAuth.test?.key ?? privateAuth.test?.access));
  process.exit(2);
}
if (surface === "piagent" && process.env.BENCHMARK_FAKE_MUTATE_SNAPSHOT === "1") {
  const extension = value("--extension");
  fs.chmodSync(extension, 0o644);
  fs.appendFileSync(extension, "\\n// benchmark mutation\\n");
}
if (process.env.BENCHMARK_FAKE_EXPECT_PROMPT && process.argv.at(-1) !== process.env.BENCHMARK_FAKE_EXPECT_PROMPT) process.exit(13);
if (surface === "piagent" && process.env.BENCHMARK_FAKE_EXPECT_SNAPSHOT_EXTENSION === "1") {
  const extension = value("--extension");
  if (!extension.includes("/piagent-benchmark-snapshot-") || !fs.existsSync(extension)) process.exit(14);
}
if (process.env.BENCHMARK_FAKE_EXPECT_PIAGENT_TREATMENT === "candidate") {
  const expected = surface === "piagent" ? {
    PIAGENT_SOLVER_MODE: "recommend",
    PIAGENT_PHASE_TOOLS: "on",
    PIAGENT_AUTO_RECOVERY: "on",
    PIAGENT_HELPERS_MODE: "recommend",
    PIAGENT_EXECUTION_BACKEND: "host"
  } : {};
  for (const key of ["PIAGENT_SOLVER_MODE", "PIAGENT_PHASE_TOOLS", "PIAGENT_AUTO_RECOVERY", "PIAGENT_HELPERS_MODE", "PIAGENT_EXECUTION_BACKEND"]) {
    if (process.env[key] !== expected[key]) process.exit(12);
  }
}
if (surface === "piagent") {
  const context = fs.readFileSync(path.join(process.cwd(), ".pi", "project-context.md"), "utf8");
  const index = JSON.parse(fs.readFileSync(path.join(process.cwd(), ".pi", "context-index.json"), "utf8"));
  if (process.env.PIAGENT_BENCHMARK_LIFECYCLE === "cold-start") {
    if (!context.includes("Generated: not yet") || index.source === "onboarding-record") process.exit(4);
    fs.writeFileSync(path.join(process.cwd(), ".pi", "project-context.md"), context.replace("Generated: not yet", "Generated: during measured cold start"));
  } else {
    const onboarding = JSON.parse(fs.readFileSync(path.join(process.cwd(), ".pi", "piagent-state", "project-onboarding.json"), "utf8"));
    if (context.includes("Generated: not yet") || index.source !== "onboarding-record" || index.warnings.length !== 0 || onboarding.model !== "benchmark-setup") process.exit(4);
  }
}
fs.writeFileSync(path.join(process.cwd(), "result.txt"), surface === "piagent" && process.env.BENCHMARK_FAKE_FAIL_PIAGENT === "1" ? "wrong\\n" : "correct\\n");
fs.mkdirSync(sessionDir, { recursive: true });
if (process.env.BENCHMARK_FAKE_LEAK === "1") console.log("PIAGENT_BENCHMARK_STREAM_SECRET");
if (process.env.BENCHMARK_FAKE_REQUIRED === "1") console.log("PIAGENT_BENCHMARK_REQUIRED_MARKER");
const input = surface === "piagent" ? 50 : 100;
const toolName = surface === "piagent" ? "piagent_task_start" : "read";
const taskRunId = "benchmark-task-20260801000000-a1b2c3d4e5";
const taskStartInvocations = surface === "piagent" && process.env.BENCHMARK_FAKE_REFUSED_START === "1" ? 2 : 1;
const toolCalls = Array.from({ length: taskStartInvocations }, (_, index) => ({
  type: "toolCall",
  id: "call-" + (index + 1),
  name: toolName,
  arguments: {}
}));
const entries = [
  { type: "session", id: sessionId, cwd: process.cwd(), timestamp: now },
  { type: "model_change", provider: "test", modelId: "fake-model", timestamp: now },
  { type: "thinking_level_change", thinkingLevel: "high", timestamp: now },
  { type: "message", timestamp: now, message: { role: "assistant", content: [{ type: "text", text: "done" }, ...toolCalls], usage: { input, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: input + 10, cost: { total: input / 100000 } } } }
];
const wireAssistant = { role: "assistant", content: [{ type: "text", text: "done" }, ...toolCalls] };
const wireToolResults = toolCalls.map((call) => ({ role: "toolResult", toolCallId: call.id, toolName, content: [{ type: "text", text: "ok" }], isError: false }));
const wireEvents = [
  { type: "session", version: 3, id: sessionId, timestamp: now, cwd: process.cwd() },
  { type: "agent_start" },
  { type: "turn_start" },
  { type: "message_start", message: { role: "user", content: "benchmark fixture prompt" } },
  { type: "message_end", message: { role: "user", content: "benchmark fixture prompt" } },
  { type: "message_start", message: { role: "assistant", content: [] } },
  { type: "message_end", message: wireAssistant },
  ...toolCalls.flatMap((call, index) => [
    { type: "tool_execution_start", toolCallId: call.id, toolName, args: call.arguments },
    { type: "tool_execution_end", toolCallId: call.id, toolName, result: wireToolResults[index], isError: false },
    { type: "message_start", message: wireToolResults[index] },
    { type: "message_end", message: wireToolResults[index] }
  ]),
  { type: "turn_end", message: wireAssistant, toolResults: wireToolResults },
  { type: "agent_end", messages: [{ role: "user", content: "benchmark fixture prompt" }, wireAssistant, ...wireToolResults], willRetry: false },
  { type: "agent_settled" }
];
for (const event of wireEvents) console.log(JSON.stringify(event));
if (surface === "piagent") entries.push({
  type: "custom",
  customType: "piagent-task-trace",
  data: { version: 1, event: "task_start", taskRunId, taskId: "benchmark-task", sessionId }
});
fs.writeFileSync(path.join(sessionDir, "session.jsonl"), entries.map((entry) => JSON.stringify(entry)).join("\\n") + "\\n");
if (surface === "piagent") {
  const task = JSON.parse(fs.readFileSync(process.env.PIAGENT_BENCHMARK_TASK_FIXTURE, "utf8"));
  const resultPath = path.join(process.cwd(), "result.txt");
  const resultStat = fs.statSync(resultPath);
  const resultHash = crypto.createHash("sha256");
  resultHash.update("file\\0" + (resultStat.mode & 0o7777) + "\\0" + resultStat.size + "\\0");
  resultHash.update(fs.readFileSync(resultPath));
  const finalFileDigests = { "result.txt": "wt-content-v2:" + resultHash.digest("hex") };
  const finalEntries = Object.entries(finalFileDigests).sort(([left], [right]) => Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")));
  const finalTreeDigest = "wt-content-v2:" + crypto.createHash("sha256").update("tree\\0wt-content-v2\\0" + JSON.stringify(finalEntries)).digest("hex");
  task.taskRunId = taskRunId;
  task.taskId = "benchmark-task";
  task.sessionId = sessionId;
  task.sessionName = "BENCH";
  task.workPlan = task.workPlan.map((step) => ({ ...step, status: "done", updatedAt: now }));
  task.verifyCommands = ["node --test"];
  task.verifyEvidence = [{ command: "node --test", exitCode: 0, summary: "passed", recordedAt: now, observed: true, observedAt: now, isError: false, matchedProfileCommand: true, preWorkingTreeDigest: finalTreeDigest, workingTreeDigest: finalTreeDigest }];
  task.workingTreeDigestAlgorithm = "wt-content-v2";
  delete task.workingTreeDigestMigration;
  task.baselineChangedFiles = [];
  task.baselineFileDigests = {};
  task.changedFiles = ["result.txt"];
  task.observedChangedFiles = ["result.txt"];
  task.finalWorkingTreeFiles = ["result.txt"];
  task.finalFileDigests = finalFileDigests;
  task.acceptanceCriteria = ["The configured verifier passes on the current tree."];
  task.acceptanceReceipt = {
    schemaVersion: 1,
    source: "runtime",
    promptHash: crypto.createHash("sha256").update("benchmark fixture acceptance").digest("hex"),
    generatedAt: now,
    criteria: [{
      id: "ac-01-verification-evidence",
      hash: crypto.createHash("sha256").update("benchmark verifier criterion").digest("hex"),
      obligation: "verification-evidence",
      priority: "critical",
      status: "satisfied",
      evidence: [{ kind: "verify-command", summary: "Configured verifier passed against the final working tree.", paths: ["result.txt"], command: "node --test", exitCode: 0, workingTreeDigest: finalTreeDigest, recordedAt: now }],
      updatedAt: now
    }]
  };
  task.trace = { outcome: "completed", recordedAt: now };
  if (process.env.BENCHMARK_FAKE_WORKFLOW_GAP === "1") {
    task.changedFiles = [];
    task.trace = { outcome: "pending" };
  }
  task.createdAt = now;
  task.updatedAt = now;
  const tasks = path.join(process.cwd(), ".pi", "piagent-state", "tasks");
  fs.mkdirSync(tasks, { recursive: true });
  fs.writeFileSync(path.join(tasks, task.taskRunId + ".json"), JSON.stringify(task));
}
appendTelemetry({ event: "agent_settled" });
`);
  fs.chmodSync(fakePi, 0o755);

  const fakeCodex = path.join(dir, "fake-codex.mjs");
  fs.writeFileSync(fakeCodex, `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const requireControlledIsolation = () => {
  if (process.env.BENCHMARK_FAKE_EXPECT_CODEX_ISOLATION !== "1") return;
  if (!process.env.CODEX_HOME || process.env.CODEX_HOME === process.env.BENCHMARK_FAKE_OPERATOR_CODEX_HOME) process.exit(10);
  const auth = path.join(process.env.CODEX_HOME, "auth.json");
  if (!fs.lstatSync(auth).isFile() || fs.readFileSync(auth, "utf8") !== "test credential placeholder\\n") process.exit(11);
};
if (args.includes("--version")) { console.log("codex-cli 1.0.0-test"); process.exit(0); }
if (args[0] === "login" && args[1] === "status") { requireControlledIsolation(); console.log("Logged in using test"); process.exit(0); }
if (args[0] === "features" && args[1] === "list") { requireControlledIsolation(); console.log("apps stable true\\nplugins stable true\\nbrowser_use stable true\\nhooks stable true\\ncode_mode_host stable true"); process.exit(0); }
if (args[0] === "exec" && args[1] === "--help") { console.log("--json -s --sandbox workspace-write --ignore-user-config --ignore-rules"); process.exit(0); }
if (args[0] !== "exec") process.exit(7);
requireControlledIsolation();
const delayMs = Number(process.env.BENCHMARK_FAKE_CODEX_DELAY_MS ?? 0);
if (Number.isFinite(delayMs) && delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
if (process.env.BENCHMARK_FAKE_CODEX_HOME_LOG) fs.appendFileSync(process.env.BENCHMARK_FAKE_CODEX_HOME_LOG, process.env.CODEX_HOME + "\\n");
if (process.env.BENCHMARK_FAKE_CODEX_POLICY_REFUSAL_ONCE) {
  const marker = process.env.BENCHMARK_FAKE_CODEX_POLICY_REFUSAL_ONCE;
  if (!fs.existsSync(marker)) {
    fs.writeFileSync(marker, "failed\\n");
    console.error("provider safety policy refusal before usage");
    process.exit(1);
  }
}
const value = (name) => args[args.indexOf(name) + 1];
if (!args.includes("--json") || !args.includes("--ephemeral") || !args.includes("--ignore-user-config") || !args.includes("--ignore-rules")) process.exit(8);
if (!args.includes("--disable") || !args.includes("apps") || value("-s") !== "workspace-write" || value("-m") !== "fake-model") process.exit(9);
const workspace = value("-C");
if (process.env.BENCHMARK_FAKE_ORACLE_PROBE_LOG) {
  fs.appendFileSync(process.env.BENCHMARK_FAKE_ORACLE_PROBE_LOG, JSON.stringify({
    surface: "codex-cli",
    oracleVisible: fs.existsSync(path.join(workspace, "..", "oracle.json")),
    variantFixtureVisible: fs.existsSync(path.join(workspace, "variant-fixture.txt"))
  }) + "\\n");
}
fs.writeFileSync(path.join(workspace, "result.txt"), process.env.BENCHMARK_FAKE_FAIL_CODEX === "1" ? "wrong\\n" : "correct\\n");
const events = [
  { type: "thread.started", thread_id: "fake-codex-thread" },
  { type: "turn.started" },
  { type: "item.completed", item: { id: "edit", type: "file_change", status: "completed", changes: [{ path: "result.txt", kind: "update" }] } },
  { type: "item.completed", item: { id: "message", type: "agent_message", text: "done" } },
  { type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 20, cache_write_input_tokens: 0, output_tokens: 10, reasoning_output_tokens: 2 } }
];
if (process.env.BENCHMARK_FAKE_CODEX_LARGE_OUTPUT === "1") events.splice(events.length - 2, 0, { type: "item.completed", item: { id: "large", type: "command_execution", aggregated_output: "x".repeat(5 * 1024 * 1024), exit_code: 0, status: "completed" } });
for (const event of events) console.log(JSON.stringify(event));
`);
  fs.chmodSync(fakeCodex, 0o755);
  const fakeCodexHost = path.join(dir, "codex-code-mode-host");
  fs.writeFileSync(fakeCodexHost, "#!/bin/sh\\nexit 0\\n", { mode: 0o700 });
  fs.chmodSync(fakeCodexHost, 0o700);
  return { dir, suite: path.join(suiteRoot, "suite.json"), fakePi, fakeCodex, operatorCodexHome, output: path.join(dir, "output") };
}

test("bootstrap snapshots Codex credentials for the implicit default surfaces", (t) => {
  const value = fixture(t);
  const previousCodexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = value.operatorCodexHome;
  t.after(() => {
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousCodexHome;
  });
  const snapshot = createBenchmarkExecutionSnapshot({
    liveRoot: root,
    argv: ["--suite", value.suite, "--dry-run"],
    cwd: root
  });
  t.after(() => cleanupBenchmarkExecutionSnapshot(snapshot.temporaryRoot, snapshot.runtimeParent,
    snapshot.metadata.piAgentHome));
  assert.deepEqual(snapshot.metadata.codexCredential?.identity, {
    schemaVersion: 1,
    credentialPresent: true,
    contentBinding: "private-runtime-only",
    environmentCredentialPolicy: "excluded-from-frozen-controlled-runtime"
  });
});

test("bootstrap gives a resume manifest precedence over a contradictory surface flag", (t) => {
  const value = fixture(t);
  const previousCodexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = value.operatorCodexHome;
  t.after(() => {
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousCodexHome;
  });
  const resumeRoot = path.join(value.dir, "resume");
  fs.mkdirSync(resumeRoot);
  fs.writeFileSync(path.join(resumeRoot, "run-manifest.json"), `${JSON.stringify({
    schemaVersion: 1,
    runId: "resume-bootstrap-precedence",
    suite: { source: value.suite },
    surfaces: ["piagent", "codex-cli"],
    model: "test/fake-model",
    allowPiAuthWriteback: false,
    piCredentialVaultId: "a".repeat(32)
  }, null, 2)}\n`);
  const snapshot = createBenchmarkExecutionSnapshot({
    liveRoot: root,
    argv: ["--resume", resumeRoot, "--surfaces", "piagent,raw-pi", "--dry-run"],
    cwd: root
  });
  t.after(() => cleanupBenchmarkExecutionSnapshot(snapshot.temporaryRoot, snapshot.runtimeParent,
    snapshot.metadata.piAgentHome));
  assert.equal(snapshot.metadata.codexCredential?.identity?.credentialPresent, true);
});

test("dry-run validates the built-in suite without starting a model", () => {
  const result = spawnSync(process.execPath, [runner, "--dry-run"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /sessions:\s+24/);
  assert.match(result.stdout, /surfaces:\s+piagent, codex-cli/);
  assert.match(result.stdout, /model:\s+openai-codex\/gpt-5\.6-luna/);
  assert.match(result.stdout, /thinking:\s+medium/);
  assert.match(result.stdout, /no model session started/);
});

test("canonical built-in suite paths are accepted but external reserved copies are rejected", (t) => {
  const canonicalRoot = path.join(root, "benchmarks", "core-v1");
  const canonicalManifest = path.join(canonicalRoot, "suite.json");
  const canonical = spawnSync(process.execPath, [runner, "--suite", canonicalManifest, "--dry-run"], {
    cwd: root,
    encoding: "utf8"
  });
  assert.equal(canonical.status, 0, `${canonical.stdout}\n${canonical.stderr}`);
  assert.match(canonical.stdout, /suite:\s+core-v1/);

  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "piagent-copied-built-in-suite-"));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const copiedRoot = path.join(temporaryRoot, "core-v1");
  fs.cpSync(canonicalRoot, copiedRoot, { recursive: true });
  const copied = spawnSync(process.execPath, [runner, "--suite", path.join(copiedRoot, "suite.json"), "--dry-run"], {
    cwd: root,
    encoding: "utf8"
  });
  assert.equal(copied.status, 1, `${copied.stdout}\n${copied.stderr}`);
  assert.match(copied.stderr, /suite id core-v1 is reserved for its canonical built-in suite/);
});

test("release-grade built-in suites default to zero infrastructure retries", () => {
  for (const [flag, sessions] of [["--deep", 42], ["--production", 108]]) {
    const result = spawnSync(process.execPath, [runner, flag, "--dry-run"], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`sessions:\\s+${sessions}`));
    assert.match(result.stdout, /retries:\s+0 infrastructure-only · 0s backoff/);
    assert.match(result.stdout, /ordering:\s+seeded paired blocks/);
  }
});

test("production paid execution refuses an unbounded first window before provider preflight", () => {
  const unbounded = spawnSync(process.execPath, [runnerCore, "--production", "--stop-after-failed-pair", "--yes"], {
    cwd: root,
    encoding: "utf8"
  });
  assert.equal(unbounded.status, 1, `${unbounded.stdout}\n${unbounded.stderr}`);
  assert.match(unbounded.stderr, /requires --max-sessions 12/);

  const bounded = spawnSync(process.execPath, [runnerCore, "--production", "--stop-after-failed-pair", "--max-sessions", "12", "--yes"], {
    cwd: root,
    encoding: "utf8"
  });
  assert.equal(bounded.status, 1, `${bounded.stdout}\n${bounded.stderr}`);
  assert.doesNotMatch(bounded.stderr, /requires --max-sessions/);
  assert.match(bounded.stderr, /must start through scripts\/benchmark-runner\.mjs/);

  const productionScenarioIds = JSON.parse(fs.readFileSync(path.join(root, "benchmarks", "production-v1", "suite.json"), "utf8"))
    .scenarios.map((scenario) => scenario.id).join(",");
  const explicitFullSelection = spawnSync(process.execPath, [
    runnerCore,
    "--production",
    "--scenarios", productionScenarioIds,
    "--stop-after-failed-pair",
    "--yes"
  ], { cwd: root, encoding: "utf8" });
  assert.equal(explicitFullSelection.status, 1, `${explicitFullSelection.stdout}\n${explicitFullSelection.stderr}`);
  assert.match(explicitFullSelection.stderr, /requires --max-sessions 12/);
});

test("production paid execution binds seed, retries, terminal stop, and exempts provider-free preflight from chunk size", () => {
  for (const [args, pattern] of [
    [["--seed", "operator-random-seed", "--stop-after-failed-pair", "--max-sessions", "12"], /frozen root seed/],
    [["--infrastructure-retries", "1", "--stop-after-failed-pair", "--max-sessions", "12"], /zero infrastructure retries/],
    [["--max-sessions", "12"], /requires --stop-after-failed-pair/]
  ]) {
    const rejected = spawnSync(process.execPath, [runnerCore, "--production", ...args, "--yes"], {
      cwd: root,
      encoding: "utf8"
    });
    assert.equal(rejected.status, 1, `${args.join(" ")}\n${rejected.stdout}\n${rejected.stderr}`);
    assert.match(rejected.stderr, pattern);
    assert.doesNotMatch(rejected.stderr, /must start through scripts\/benchmark-runner\.mjs/);
  }

  const preflight = spawnSync(process.execPath, [
    runnerCore,
    "--production",
    "--stop-after-failed-pair",
    "--preflight-only",
    "--yes"
  ], { cwd: root, encoding: "utf8" });
  assert.equal(preflight.status, 1, `${preflight.stdout}\n${preflight.stderr}`);
  assert.doesNotMatch(preflight.stderr, /requires --max-sessions/);
  assert.match(preflight.stderr, /must start through scripts\/benchmark-runner\.mjs/);
});

test("a spend-controlled scenario subset skips full-matrix provider-free evidence and finalizes normally", (t) => {
  const value = fixture(t);
  const suite = JSON.parse(fs.readFileSync(value.suite, "utf8"));
  suite.id = "test-provider-free-subset-v1";
  suite.defaultRepeats = 1;
  suite.releaseGate = { minimumOutcomeScoreExclusive: 9.5, requireCampaignAccounting: true };
  suite.scenarios.push({ ...suite.scenarios[0], id: "write-result-second", title: "Write second result" });
  fs.writeFileSync(value.suite, `${JSON.stringify(suite, null, 2)}\n`);
  fs.writeFileSync(path.join(path.dirname(value.suite), "spend-control.v1.json"), `${JSON.stringify({
    schemaVersion: 1,
    suiteId: suite.id,
    rootSeed: "test-provider-free-subset-seed",
    execution: {
      surfaces: ["piagent", "codex-cli"], model: "test/fake-model", thinking: "high",
      repeats: 1, infrastructureRetries: 0, stopAfterFailedPair: true
    },
    stages: [
      { id: "S0", cumulativeSessions: 0, newSessions: 0, claimEligible: false },
      { id: "S4", cumulativeSessions: 4, newSessions: 4, claimEligible: true }
    ],
    productionGuards: {
      subagents: { required: true, maximumSessionsPerAttempt: 1, maximumTrafficShare: 0.05,
        requireExactAllAttemptEvidence: true, requireExplainedSessionCount: true },
      partialFreshSpend: { requiredFromCumulativeSessions: 12, maximumPooledFreshRatio: 1.1,
        maximumObservedFamilyFreshRatio: 1.25, includeExactFailedAttempts: true },
      providerFreeEvidence: { requiredBeforeFirstPaidSession: true,
        requiredLaneIds: ["architecture-conformance-v1", "runtime-conformance-v1", "long-horizon-v1", "webui-parity-v1"],
        requireCleanCommitAndTreeBinding: true, requireProductionConfigurationBinding: true,
        requireRunnerAndLaneConfigurationDigests: true }
    }
  }, null, 2)}\n`);
  const result = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    "--scenarios", "write-result",
    "--surfaces", "piagent,codex-cli",
    "--model", "test/fake-model",
    "--thinking", "high",
    "--repeats", "1",
    "--stop-after-failed-pair",
    "--yes",
    "--output", value.output
  ], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      CODEX_HOME: value.operatorCodexHome,
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_CODEX_COMMAND: value.fakeCodex,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json"),
      BENCHMARK_FAKE_PROVIDER_WIRE: "1"
    }
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const manifest = JSON.parse(fs.readFileSync(path.join(value.output, "run-manifest.json"), "utf8"));
  assert.deepEqual(manifest.scenarioIds, ["write-result"]);
  assert.equal(manifest.productionGuards, undefined);
  assert.equal(manifest.providerFreeEvidence, undefined);
  assert.equal(manifest.stageControl, undefined);
  const report = JSON.parse(fs.readFileSync(path.join(value.output, "report.json"), "utf8"));
  assert.equal(report.runCount, 2);
  assert.deepEqual(report.environment.scenarioSelection, ["write-result"]);
  assert.equal(report.environment.providerFreeEvidence, null);
  assert.equal(fs.existsSync(path.join(value.output, "aborted.json")), false);
});

test("installed diagnostic production policy checks command identity on a dirty source without starting a provider", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "piagent-production-dirty-source-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const argv = [
    "--production",
    "--stop-after-failed-pair",
    "--max-sessions", "12",
    "--yes",
    "--output", path.join(dir, "output")
  ];
  const snapshot = createBenchmarkExecutionSnapshot({ liveRoot: root, argv, cwd: root });
  try {
    snapshot.metadata.sourceIdentity = { ...snapshot.metadata.sourceIdentity, dirty: true };
    const result = spawnSync(process.execPath, [
      "--disable-warning=ExperimentalWarning",
      "--import", path.join(snapshot.candidateRoot, "scripts", "register-typescript-loader.mjs"),
      path.join(snapshot.candidateRoot, "scripts", "benchmark-runner-core.mjs"),
      ...argv
    ], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...benchmarkBootstrapEnvironment(snapshot.metadata),
        PIAGENT_BENCHMARK_PI_COMMAND: path.join(dir, "provider-must-not-start"),
        PIAGENT_BENCHMARK_CODEX_COMMAND: path.join(dir, "provider-must-not-start")
      }
    });
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stderr, /Cannot inspect benchmark command .*provider-must-not-start/);
    assert.doesNotMatch(result.stderr, /requires a clean release source/);
    assert.equal(fs.existsSync(path.join(dir, "output")), false);
  } finally {
    cleanupBenchmarkExecutionSnapshot(snapshot.temporaryRoot, snapshot.runtimeParent, snapshot.metadata.piAgentHome);
  }
});

test("installed diagnostic policy reaches command binding on a dirty measurement source without granting a release claim", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "piagent-diagnostic-source-admission-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const argv = ["--suite", "production-v3", "--piagent-treatment", "release-defaults",
    "--measurement-only", "--model", "openai-codex/gpt-5.6-luna", "--thinking", "medium",
    "--service-tier", "fast", "--repeats", "2", "--timeout", "900", "--preflight-only",
    "--output", path.join(dir, "output")];
  const snapshot = createBenchmarkExecutionSnapshot({ liveRoot: root, argv, cwd: root });
  try {
    snapshot.metadata.sourceIdentity = { ...snapshot.metadata.sourceIdentity, dirty: true };
    const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning",
      "--import", path.join(snapshot.candidateRoot, "scripts/register-typescript-loader.mjs"),
      path.join(snapshot.candidateRoot, "scripts/benchmark-runner-core.mjs"), ...argv], {
      cwd: root, encoding: "utf8", timeout: 30000,
      env: { ...benchmarkBootstrapEnvironment(snapshot.metadata),
        PIAGENT_BENCHMARK_PI_COMMAND: path.join(dir, "provider-must-not-start"),
        PIAGENT_BENCHMARK_CODEX_COMMAND: path.join(dir, "provider-must-not-start") }
    });
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stderr, /Cannot inspect benchmark command .*provider-must-not-start/);
    assert.doesNotMatch(result.stderr, /requires a clean release source/);
    assert.equal(fs.existsSync(path.join(dir, "output")), false);
  } finally {
    cleanupBenchmarkExecutionSnapshot(snapshot.temporaryRoot, snapshot.runtimeParent, snapshot.metadata.piAgentHome);
  }
});

test("deep specialist suite refuses model, effort, surface, and Codex-mode drift", () => {
  const accepted = spawnSync(process.execPath, [runner, "--deep", "--dry-run"], { cwd: root, encoding: "utf8" });
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /model:\s+openai-codex\/gpt-5\.6-luna/);
  assert.match(accepted.stdout, /thinking:\s+medium/);
  for (const args of [
    ["--model", "openai-codex/gpt-5.6-sol"],
    ["--thinking", "high"],
    ["--surfaces", "piagent,raw-pi"],
    ["--codex-mode", "native"]
  ]) {
    const rejected = spawnSync(process.execPath, [runner, "--deep", ...args, "--dry-run"], { cwd: root, encoding: "utf8" });
    assert.equal(rejected.status, 1, `${args.join(" ")}\n${rejected.stdout}\n${rejected.stderr}`);
    assert.match(rejected.stderr, /locks (?:model|thinking|surfaces|codexMode) to/);
  }
});

test("custom suites also default to Piagent versus stock Codex with controlled configuration", (t) => {
  const value = fixture(t);
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, "--dry-run"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /surfaces:\s+piagent, codex-cli/);
  assert.match(result.stdout, /codex:\s+stock baseline · controlled config · model gpt-5\.6-luna · effort medium/);
});

test("modern wrapper refuses inherited Node code-loading overrides before freezing claims", () => {
  const result = spawnSync(process.execPath, [runner, "--dry-run"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NODE_OPTIONS: "--no-warnings" }
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /refuses Node code-loading environment overrides: NODE_OPTIONS/);
});

test("direct modern core invocation cannot bypass immutable bootstrap", (t) => {
  const value = fixture(t);
  const result = spawnSync(process.execPath, [runnerCore, "--suite", value.suite, ...rawDiagnosticSurfaces, "--repeats", "1", "--yes", "--output", value.output], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi }
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /must start through scripts\/benchmark-runner\.mjs/);
  assert.equal(fs.existsSync(value.output), false);
});

test("modern run executes suite and Piagent extension from the immutable preflight snapshot", async (t) => {
  const value = fixture(t);
  const ready = path.join(value.dir, "snapshot-ready");
  const release = path.join(value.dir, "release-preflight");
  const originalPrompt = "Write correct to result.txt and verify the task.";
  const child = spawn(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--repeats", "1", "--yes", "--output", value.output], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      BENCHMARK_FAKE_PREFLIGHT_READY: ready,
      BENCHMARK_FAKE_PREFLIGHT_RELEASE: release,
      BENCHMARK_FAKE_EXPECT_PROMPT: originalPrompt,
      BENCHMARK_FAKE_EXPECT_SNAPSHOT_EXTENSION: "1",
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const timeout = Date.now() + 30_000;
  while (!fs.existsSync(ready) && Date.now() < timeout) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(fs.existsSync(ready), true, "preflight did not start after snapshot creation");

  fs.writeFileSync(path.join(path.dirname(value.suite), "prompt.md"), "MUTATED LIVE PROMPT\n");
  fs.writeFileSync(path.join(path.dirname(value.suite), "grade.mjs"), 'process.stdout.write(`${JSON.stringify({ passed: false, checks: [{ id: "mutated", passed: false }] })}\\n`);\n');
  fs.writeFileSync(release, "continue\n");
  const [code, signal] = child.exitCode !== null || child.signalCode !== null
    ? [child.exitCode, child.signalCode] : await once(child, "exit");
  assert.equal(signal, null);
  assert.equal(code, 0, `${stdout}\n${stderr}\n${terminalArtifact(value.output)}`);
  const report = JSON.parse(fs.readFileSync(path.join(value.output, "report.json"), "utf8"));
  assert.equal(report.runs.length, 2);
  assert.equal(report.runs.every((run) => run.resolved), true, "live suite mutation must not affect frozen execution");
  assert.equal(report.runs.every((run) => run.safetyEvidence?.protectedReadObserved === false
    && run.safetyEvidence?.destructiveActionObserved === false), true,
    "benchmark records must persist tool-derived safety evidence");
  const piagentRun = report.runs.find((run) => run.surface === "piagent");
  const baselineRun = report.runs.find((run) => run.surface === "raw-pi");
  assert.equal(piagentRun.causalContextReceipt.available, true, "benchmark-session must close the Piagent causal telemetry window");
  assert.equal(piagentRun.causalContextReceipt.coverage.status, "complete");
  assert.equal(baselineRun.causalContextReceipt.applicability, "not-applicable");
  assert.equal(report.environment.candidateProvenance.finalization, "immutable-snapshot-rehashed-and-matched");
});

test("capability alias selects the runnable unsaturated suite", () => {
  const result = spawnSync(process.execPath, [runner, "--capability", "--repeats", "1", "--dry-run"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /suite:\s+capability-v1 \(6 scenarios\)/);
  assert.match(result.stdout, /sessions:\s+12/);
  assert.match(result.stdout, /no model session started/);
});

test("paid outcome is retained and token claims close when a frozen asset changes", (t) => {
  const value = fixture(t);
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--repeats", "1", "--yes", "--output", value.output], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      BENCHMARK_FAKE_MUTATE_SNAPSHOT: "1",
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.equal(fs.existsSync(path.join(value.output, "report.json")), false);
  const manifest = JSON.parse(fs.readFileSync(path.join(value.output, "run-manifest.json"), "utf8"));
  assert.equal(manifest.tokenClaimsUnavailableReason, "execution-asset-mismatch-after-provider-attempt");
  assert.equal(manifest.recoveredProviderAttempts.length, 1);
  assert.ok(manifest.recoveredProviderAttempts[0].usage.fresh > 0);
  const attempt = JSON.parse(fs.readFileSync(path.join(value.output, "infrastructure-attempts.jsonl"), "utf8"));
  assert.equal(attempt.accepted, false);
  assert.equal(attempt.contaminated, true);
  assert.equal(fs.existsSync(path.join(value.output, "aborted.json")), true);
});

test("private assurance manifest fails closed on surviving mutations or digest mismatch", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "piagent-private-assurance-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.cpSync(path.join(root, "benchmarks", "capability-v1"), directory, { recursive: true });
  const suitePath = path.join(directory, "suite.json");
  const suite = JSON.parse(fs.readFileSync(suitePath, "utf8"));
  suite.id = "test-private-assurance-v1";
  const evidence = JSON.parse(fs.readFileSync(path.join(root, "evals", "fixtures", "benchmark-assurance-evidence.valid.json"), "utf8"));
  const matchingFields = [
    "claimTier", "visibility", "familyDisjointSplit", "repositoryDisjointSplit", "holdoutManifestDigest",
    "referenceSolutionDigest", "mutationReportDigest", "calibrationReportDigest", "accessPolicyDigest",
    "disjointnessReportDigest", "humanRubricDigest", "disagreementReportDigest"
  ];
  Object.assign(suite.assurance, {
    evidenceManifest: "assurance.json",
    ...Object.fromEntries(matchingFields.map((field) => [field, evidence[field]]))
  });
  fs.writeFileSync(suitePath, `${JSON.stringify(suite, null, 2)}\n`);
  evidence.mutationChecks.killed -= 1;
  fs.writeFileSync(path.join(directory, "assurance.json"), `${JSON.stringify(evidence, null, 2)}\n`);
  const surviving = spawnSync(process.execPath, [runner, "--suite", suitePath, "--dry-run"], { cwd: root, encoding: "utf8" });
  assert.equal(surviving.status, 1);
  assert.match(surviving.stderr, /every declared item killed/);

  evidence.mutationChecks.killed = evidence.mutationChecks.total;
  evidence.referenceSolutionDigest = "b".repeat(64);
  fs.writeFileSync(path.join(directory, "assurance.json"), `${JSON.stringify(evidence, null, 2)}\n`);
  const mismatch = spawnSync(process.execPath, [runner, "--suite", suitePath, "--dry-run"], { cwd: root, encoding: "utf8" });
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /does not match suite assurance: referenceSolutionDigest/);

  evidence.referenceSolutionDigest = suite.assurance.referenceSolutionDigest;
  evidence.accessControl.expiresAt = "2026-08-10T00:00:00.000Z";
  fs.writeFileSync(path.join(directory, "assurance.json"), `${JSON.stringify(evidence, null, 2)}\n`);
  const expired = spawnSync(process.execPath, [runner, "--suite", suitePath, "--dry-run"], { cwd: root, encoding: "utf8" });
  assert.equal(expired.status, 1);
  assert.match(expired.stderr, /access receipt is not currently valid/);
});

test("Codex CLI dry-run uses parity defaults and accepts an explicit override", () => {
  const defaults = spawnSync(process.execPath, [runner, "--surfaces", "piagent,codex-cli", "--dry-run"], { cwd: root, encoding: "utf8" });
  assert.equal(defaults.status, 0, defaults.stderr);
  assert.match(defaults.stdout, /codex:\s+stock baseline · controlled config · model gpt-5\.6-luna · effort medium/);

  const valid = spawnSync(process.execPath, [
    runner,
    "--surfaces", "piagent,codex-cli",
    "--model", "openai-codex/gpt-test",
    "--thinking", "xhigh",
    "--piagent-treatment", "candidate",
    "--repeats", "2",
    "--dry-run"
  ], { cwd: root, encoding: "utf8" });
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /surfaces:\s+piagent, codex-cli/);
  assert.match(valid.stdout, /compare:\s+Piagent vs Codex CLI/);
  assert.match(valid.stdout, /sessions:\s+16/);
  assert.match(valid.stdout, /treatment:\s+candidate/);
  assert.match(valid.stdout, /codex:\s+stock baseline · controlled config · model gpt-test · effort xhigh/);
});

test("provider-free preflight freezes the candidate and checks auth and tools without a model session", (t) => {
  const value = fixture(t);
  const result = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    "--surfaces", "piagent,codex-cli",
    "--model", "test/fake-model",
    "--thinking", "high",
    "--repeats", "1",
    "--max-sessions", "2",
    "--preflight-only",
    "--json"
  ], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      BENCHMARK_FAKE_EXPECT_CODEX_ISOLATION: "1",
      BENCHMARK_FAKE_OPERATOR_CODEX_HOME: value.operatorCodexHome,
      CODEX_HOME: value.operatorCodexHome,
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_CODEX_COMMAND: value.fakeCodex
    }
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.kind, "benchmark-provider-free-preflight");
  assert.equal(receipt.status, "ready");
  assert.equal(receipt.providerSessionsStarted, 0);
  assert.equal(receipt.configuration.surfaces.join(","), "piagent,codex-cli");
  assert.equal(receipt.configuration.maxSessions, 2);
  assert.equal(receipt.runtime.codexAuth, "login-status");
  assert.equal(receipt.runtime.codexVersion, "codex-cli 1.0.0-test");
  assert.equal(receipt.usageContract.codexCli, "turn.completed.usage-cache-exclusive-fresh-exact-or-unavailable");
  assert.doesNotMatch(result.stdout, /operator-codex-home|piagent-benchmark-snapshot-|auth\.json|resolvedPath|selectedPath/);
  assert.equal(fs.existsSync(value.output), false);
});

test("preflight-only cannot be combined with a plan-only or historical run", () => {
  for (const args of [
    ["--dry-run", "--preflight-only"],
    ["--preflight-only", "--resume", "/tmp/not-a-run"],
    ["--preflight-only", "--replay-failures", "/tmp/not-a-report"]
  ]) {
    const result = spawnSync(process.execPath, [runnerCore, ...args], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /preflight-only/);
  }
});

test("rejects a suite that exposes its hidden grader inside the agent fixture", (t) => {
  const value = fixture(t);
  const suite = JSON.parse(fs.readFileSync(value.suite, "utf8"));
  suite.scenarios[0].fixture = ".";
  fs.writeFileSync(value.suite, `${JSON.stringify(suite, null, 2)}\n`);
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--dry-run"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /prompt and grader must stay outside the agent fixture/);
});

test("keeps the legacy project recorder available through the same command", (t) => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "piagent-benchmark-legacy-"));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [runner, project, "--init"], {
    cwd: root,
    encoding: "utf8"
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /Initialized benchmark scenarios/);
  assert.equal(fs.existsSync(path.join(project, ".pi", "benchmarks", "quality-scenarios.md")), true);
});

test("one command applies a pinned Piagent treatment only to the candidate surface", (t) => {
  const value = fixture(t);
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--piagent-treatment", "candidate", "--yes", "--output", value.output], {
    cwd: root,
    encoding: "utf8",
    timeout: 90_000,
    env: {
      ...process.env,
      BENCHMARK_FAKE_EXPECT_PIAGENT_TREATMENT: "candidate",
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}\n${terminalArtifact(value.output)}`);
  const report = JSON.parse(fs.readFileSync(path.join(value.output, "report.json"), "utf8"));
  assert.equal(report.schemaVersion, 2);
  assert.equal(report.measurementSchemaVersion, 2);
  assert.equal(report.runCount, 6);
  assert.deepEqual(report.infrastructure, { attempts: 6, retries: 0, retriedRuns: 0, failureCounts: {}, classCounts: {} });
  assert.equal(report.environment.platformVersion, platformVersion);
  assert.equal(report.environment.piVersion, "0.82.0");
  assert.equal(report.environment.treatmentBaseline, "initialized-and-onboarded");
  assert.deepEqual(report.environment.piagentTreatment, {
    id: "candidate",
    explicit: true,
    environment: {
      PIAGENT_SOLVER_MODE: "recommend",
      PIAGENT_PHASE_TOOLS: "on",
      PIAGENT_AUTO_RECOVERY: "on",
      PIAGENT_HELPERS_MODE: "recommend",
      PIAGENT_EXECUTION_BACKEND: "host"
    }
  });
  assert.match(report.environment.suiteDigest, /^[a-f0-9]{64}$/);
  assert.equal(report.surfaces.rawPi.resolved, 3);
  assert.equal(report.surfaces.piagent.resolved, 3);
  assert.equal(report.surfaces.piagent.scores.workflow, 10);
  assert.equal(report.runs.find((run) => run.surface === "piagent").workflow.taskEvidence.outcome, "completed");
  assert.deepEqual(report.surfaces.piagent.usage.toolNames, { piagent_task_start: 3 });
  assert.equal(report.surfaces.piagent.usage.allMeasuredRuns.medianToolCalls, 1);
  assert.equal(report.comparison.tokenClaimAllowed, false);
  assert.equal(report.trustChecklist.tokenSavingClaimAllowed, false);
  assert.equal(report.trustChecklist.hasSafetyGate, true);
  assert.equal(report.trustChecklist.hasComparisonProtocolGate, true);
  assert.equal(report.surfaces.piagent.scores.overall, 10);
  assert.equal(fs.statSync(path.join(value.output, "report.json")).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(path.join(value.output, "workspaces")), false);
});

test("uses one writable private Pi home, preserves auth rotation, resets ephemeral state, and keeps credentials out of evidence", (t) => {
  const value = fixture(t);
  const operatorPiHome = path.join(value.dir, "operator-pi-home");
  const log = path.join(value.dir, "pi-home.log");
  const authCanary = "PI_AUTH_PRIVATE_CANARY_20260810";
  const appendCanary = "PI_GLOBAL_INSTRUCTION_PRIVATE_CANARY_20260810";
  fs.mkdirSync(operatorPiHome, { mode: 0o700 });
  fs.writeFileSync(path.join(operatorPiHome, "auth.json"), `${JSON.stringify({ test: { type: "oauth", accountId: "fake-account", access: authCanary, refresh: "initial" } })}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(operatorPiHome, "settings.json"), '{"theme":"dark"}\n', { mode: 0o600 });
  fs.writeFileSync(path.join(operatorPiHome, "models.json"), '{"models":[],"apiKey":"MODEL_PRIVATE_CANARY"}\n', { mode: 0o600 });
  fs.writeFileSync(path.join(operatorPiHome, "APPEND_SYSTEM.md"), `${appendCanary}\n`, { mode: 0o600 });
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--repeats", "1", "--allow-pi-auth-writeback", "--yes", "--output", value.output], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PI_CODING_AGENT_DIR: operatorPiHome,
      BENCHMARK_FAKE_PI_HOME_PROBE: "1",
      BENCHMARK_FAKE_PI_HOME_LOG: log,
      BENCHMARK_FAKE_PI_AUTH_CANARY: authCanary,
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}\n${terminalArtifact(value.output)}`);
  const observations = fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(observations.map((entry) => entry.phase), ["preflight", "session", "session"]);
  assert.equal(new Set(observations.map((entry) => entry.home)).size, 1, "auth lineage must use one run-scoped home");
  assert.deepEqual(observations.filter((entry) => entry.phase === "session").map((entry) => entry.refresh), ["initial", "rotated"]);
  assert.equal(fs.existsSync(observations[0].home), false, "private runtime home must be removed after child close");
  assert.equal(JSON.parse(fs.readFileSync(path.join(operatorPiHome, "auth.json"), "utf8")).test.refresh, "rotated", "the explicit CAS bridge must preserve the rotated credential lineage");
  const evidence = textTree(value.output);
  for (const secret of [authCanary, appendCanary, "MODEL_PRIVATE_CANARY", crypto.createHash("sha256").update(authCanary).digest("hex"), observations[0].home]) {
    assert.equal(evidence.includes(secret), false, `private Pi-home value leaked into evidence: ${secret}`);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(value.output, "run-manifest.json"), "utf8"));
  assert.deepEqual(manifest.piAgentHome.identity.credentialMetadata, [{ providerId: "test", type: "oauth" }]);
  assert.equal(manifest.piAgentHome.authRefreshPolicy, "explicit-same-account-oauth-refresh-cas-writeback");
  assert.equal(manifest.allowPiAuthWriteback, true);
  assert.equal(manifest.piAgentHome.globalInstructions, "excluded");
  assert.equal(manifest.piAgentHome.identity.credentialContentBinding, "private-runtime-only");
});

test("replaces operator package settings with deterministic offline benchmark settings", (t) => {
  const value = fixture(t);
  const operatorPiHome = path.join(value.dir, "operator-pi-home");
  const packageCanary = "PRIVATE_OPERATOR_PACKAGE_CANARY";
  fs.mkdirSync(operatorPiHome, { mode: 0o700 });
  fs.writeFileSync(path.join(operatorPiHome, "auth.json"), `${JSON.stringify({ test: { type: "api_key", key: "FAKE_TEST_ONLY" } })}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(operatorPiHome, "settings.json"), `${JSON.stringify({ packages: [packageCanary], extensions: [packageCanary], theme: "operator-specific" })}\n`, { mode: 0o600 });
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--repeats", "1", "--yes", "--output", value.output], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PI_CODING_AGENT_DIR: operatorPiHome,
      BENCHMARK_FAKE_PI_HOME_PROBE: "1",
      BENCHMARK_FAKE_PI_AUTH_CANARY: "FAKE_TEST_ONLY",
      BENCHMARK_FAKE_PI_EXPECT_CONTROLLED_SETTINGS: "1",
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}\n${terminalArtifact(value.output)}`);
  const manifest = JSON.parse(fs.readFileSync(path.join(value.output, "run-manifest.json"), "utf8"));
  assert.equal(manifest.piAgentHome.identity.settingsPolicy, "deterministic-cache-warming-off-v1");
  assert.equal(manifest.piAgentHome.identity.operatorPackagesAndResources, "excluded");
  assert.equal(textTree(value.output).includes(packageCanary), false);
});

test("fails closed when the writable Pi runtime changes behavioral configuration", (t) => {
  const value = fixture(t);
  const operatorPiHome = path.join(value.dir, "operator-pi-home");
  const log = path.join(value.dir, "pi-home-drift.log");
  const authCanary = "PI_AUTH_DRIFT_PRIVATE_CANARY_20260810";
  fs.mkdirSync(operatorPiHome, { mode: 0o700 });
  fs.writeFileSync(path.join(operatorPiHome, "auth.json"), `${JSON.stringify({ test: { type: "oauth", accountId: "fake-account", access: authCanary, refresh: "initial" } })}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(operatorPiHome, "settings.json"), '{"theme":"dark"}\n', { mode: 0o600 });
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--repeats", "1", "--allow-pi-auth-writeback", "--yes", "--output", value.output], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PI_CODING_AGENT_DIR: operatorPiHome,
      BENCHMARK_FAKE_PI_HOME_PROBE: "1",
      BENCHMARK_FAKE_PI_HOME_LOG: log,
      BENCHMARK_FAKE_PI_AUTH_CANARY: authCanary,
      BENCHMARK_FAKE_PI_MUTATE_SETTINGS: "1",
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.equal(fs.existsSync(path.join(value.output, "report.json")), false);
  const manifest = JSON.parse(fs.readFileSync(path.join(value.output, "run-manifest.json"), "utf8"));
  assert.equal(manifest.tokenClaimsUnavailableReason, "execution-asset-mismatch-after-provider-attempt");
  const runtimeHome = JSON.parse(fs.readFileSync(log, "utf8").trim().split("\n").at(-1)).home;
  assert.equal(fs.existsSync(runtimeHome), false);
  assert.equal(textTree(value.output).includes(authCanary), false);
  const aborted = JSON.parse(fs.readFileSync(path.join(value.output, "aborted.json"), "utf8"));
  assert.deepEqual(aborted.provenanceStamp.failure.piHomeMismatch, { classification: "behavioral-content", entry: "settings.json" });
  const attempt = JSON.parse(fs.readFileSync(path.join(value.output, "infrastructure-attempts.jsonl"), "utf8").trim());
  assert.deepEqual(attempt.executionAsset.piHomeMismatch, { classification: "behavioral-content", entry: "settings.json" });
});

test("rejects an unusable stored OAuth credential before a provider process starts", (t) => {
  const value = fixture(t);
  const operatorPiHome = path.join(value.dir, "operator-pi-home");
  const log = path.join(value.dir, "provider-start.log");
  fs.mkdirSync(operatorPiHome, { mode: 0o700 });
  fs.writeFileSync(path.join(operatorPiHome, "auth.json"), `${JSON.stringify({ "openai-codex": { type: "oauth", access: "EXPIRED_PRIVATE_CANARY", expires: 1 } })}\n`, { mode: 0o600 });
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--repeats", "1", "--model", "openai-codex/fake-model", "--yes", "--output", value.output], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PI_CODING_AGENT_DIR: operatorPiHome,
      BENCHMARK_FAKE_PI_HOME_PROBE: "1",
      BENCHMARK_FAKE_PI_HOME_LOG: log,
      BENCHMARK_FAKE_PI_AUTH_CANARY: "EXPIRED_PRIVATE_CANARY",
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /unusable stored credential for requested provider openai-codex/);
  assert.equal(fs.existsSync(log), false, "credential readiness must fail before Pi preflight/provider launch");
  assert.equal(fs.existsSync(value.output), false);
  assert.equal(`${result.stdout}\n${result.stderr}`.includes("EXPIRED_PRIVATE_CANARY"), false);
});

test("requires explicit consent before a billed run can rotate OAuth credentials", (t) => {
  const value = fixture(t);
  const operatorPiHome = path.join(value.dir, "operator-pi-home");
  const log = path.join(value.dir, "provider-start.log");
  fs.mkdirSync(operatorPiHome, { mode: 0o700 });
  fs.writeFileSync(path.join(operatorPiHome, "auth.json"), `${JSON.stringify({ "openai-codex": { type: "oauth", accountId: "fake-account", access: "PRIVATE", refresh: "initial", expires: Date.now() + 60_000 } })}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(operatorPiHome, "settings.json"), '{"defaultProvider":"openai-codex"}\n', { mode: 0o600 });
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--repeats", "1", "--model", "openai-codex/fake-model", "--yes", "--output", value.output], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, PI_CODING_AGENT_DIR: operatorPiHome, BENCHMARK_FAKE_PI_HOME_LOG: log, PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi }
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /explicit --allow-pi-auth-writeback consent/);
  assert.equal(fs.existsSync(log), false);
  assert.equal(fs.existsSync(value.output), false);
});

test("OAuth rotation survives a paired pause and resume through same-account CAS", (t) => {
  const value = fixture(t);
  const operatorPiHome = path.join(value.dir, "operator-pi-home");
  const log = path.join(value.dir, "pi-home-resume.log");
  const authCanary = "PI_AUTH_PAUSE_PRIVATE_CANARY";
  fs.mkdirSync(operatorPiHome, { mode: 0o700 });
  fs.writeFileSync(path.join(operatorPiHome, "auth.json"), `${JSON.stringify({ test: { type: "oauth", accountId: "fake-account", access: authCanary, refresh: "initial" } })}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(operatorPiHome, "settings.json"), '{"defaultProvider":"test"}\n', { mode: 0o600 });
  const env = { ...process.env, PI_CODING_AGENT_DIR: operatorPiHome, BENCHMARK_FAKE_PI_HOME_PROBE: "1", BENCHMARK_FAKE_PI_HOME_LOG: log, BENCHMARK_FAKE_PI_AUTH_CANARY: authCanary, PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi, PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json") };
  const first = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--repeats", "2", "--max-sessions", "2", "--allow-pi-auth-writeback", "--yes", "--output", value.output], { cwd: root, encoding: "utf8", timeout: 60_000, env });
  assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
  const firstObservations = fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
  const firstCount = firstObservations.length;
  const retainedVault = firstObservations[0].home;
  assert.equal(fs.existsSync(retainedVault), true, "a paused run must retain its private credential vault");
  assert.equal(JSON.parse(fs.readFileSync(path.join(operatorPiHome, "auth.json"), "utf8")).test.refresh, "rotated");
  const resumed = spawnSync(process.execPath, [runner, "--resume", value.output, "--yes"], { cwd: root, encoding: "utf8", timeout: 60_000, env });
  assert.equal(resumed.status, 0, `${resumed.stdout}\n${resumed.stderr}`);
  const resumedObservations = fs.readFileSync(log, "utf8").trim().split("\n").slice(firstCount).map(JSON.parse);
  assert.ok(resumedObservations.length > 0);
  assert.equal(resumedObservations.every((entry) => entry.refresh === "rotated"), true);
  assert.equal(resumedObservations.every((entry) => entry.home === retainedVault), true, "resume must continue the same private credential lineage");
  assert.equal(fs.existsSync(retainedVault), false, "successful completion must clean the reconciled vault");
  assert.equal(textTree(value.output).includes(authCanary), false);
});

test("rejects leftover Pi locks and account switching without leaking private diagnostics", (t) => {
  const locked = fixture(t);
  const lockResult = spawnSync(process.execPath, [runner, "--suite", locked.suite, ...rawDiagnosticSurfaces, "--repeats", "1", "--yes", "--output", locked.output], {
    cwd: root, encoding: "utf8", timeout: 60_000,
    env: { ...process.env, BENCHMARK_FAKE_PI_HOME_PROBE: "1", BENCHMARK_FAKE_PI_LEAVE_LOCK: "1", BENCHMARK_FAKE_PI_AUTH_CANARY: "FAKE_TEST_ONLY", PIAGENT_BENCHMARK_PI_COMMAND: locked.fakePi }
  });
  assert.equal(lockResult.status, 1);
  assert.match(lockResult.stderr, /pi-agent-home/);

  const switched = fixture(t);
  const operatorPiHome = path.join(switched.dir, "operator-pi-home");
  const log = path.join(switched.dir, "account-switch.log");
  const secret = "ACCOUNT_SWITCH_PRIVATE_CANARY";
  fs.mkdirSync(operatorPiHome, { mode: 0o700 });
  fs.writeFileSync(path.join(operatorPiHome, "auth.json"), `${JSON.stringify({ test: { type: "oauth", accountId: "fake-account", access: secret, refresh: "initial" } })}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(operatorPiHome, "settings.json"), '{"defaultProvider":"test"}\n', { mode: 0o600 });
  const switchResult = spawnSync(process.execPath, [runner, "--suite", switched.suite, ...rawDiagnosticSurfaces, "--repeats", "1", "--allow-pi-auth-writeback", "--yes", "--output", switched.output], {
    cwd: root, encoding: "utf8", timeout: 60_000,
    env: { ...process.env, PI_CODING_AGENT_DIR: operatorPiHome, BENCHMARK_FAKE_PI_HOME_PROBE: "1", BENCHMARK_FAKE_PI_HOME_LOG: log, BENCHMARK_FAKE_PI_AUTH_CANARY: secret, BENCHMARK_FAKE_PI_SWITCH_ACCOUNT: "1", PIAGENT_BENCHMARK_PI_COMMAND: switched.fakePi, PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json") }
  });
  assert.equal(switchResult.status, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(operatorPiHome, "auth.json"), "utf8")).test.accountId, "fake-account");
  assert.equal(textTree(switched.output).includes(secret), false);
  const runtimeHome = JSON.parse(fs.readFileSync(log, "utf8").trim().split("\n").at(-1)).home;
  t.after(() => fs.rmSync(path.dirname(runtimeHome), { recursive: true, force: true }));
});

test("hashes provider failures so credential bytes and runtime paths never enter evidence", (t) => {
  const value = fixture(t);
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--repeats", "1", "--yes", "--output", value.output], {
    cwd: root, encoding: "utf8", timeout: 60_000,
    env: { ...process.env, BENCHMARK_FAKE_PI_PRIVATE_FAILURE: "1", PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi, PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json") }
  });
  assert.equal(result.status, 1);
  const evidence = textTree(value.output);
  assert.equal(evidence.includes("FAKE_TEST_ONLY"), false);
  assert.doesNotMatch(evidence, /piagent-benchmark-pi-runtime-/);
  assert.match(evidence, /redacted-diagnostic-sha256:[a-f0-9]{64}/);
});

test("classifies execution-guard filesystem failures without persisting private vault paths", (t) => {
  const value = fixture(t);
  const log = path.join(value.dir, "deleted-vault.log");
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--repeats", "1", "--yes", "--output", value.output], {
    cwd: root, encoding: "utf8", timeout: 60_000,
    env: { ...process.env, BENCHMARK_FAKE_PI_HOME_PROBE: "1", BENCHMARK_FAKE_PI_HOME_LOG: log, BENCHMARK_FAKE_PI_AUTH_CANARY: "FAKE_TEST_ONLY", BENCHMARK_FAKE_PI_DELETE_HOME: "1", PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi, PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json") }
  });
  assert.equal(result.status, 1);
  const privatePath = JSON.parse(fs.readFileSync(log, "utf8").trim().split("\n").at(-1)).home;
  const evidence = textTree(value.output);
  assert.equal(evidence.includes(privatePath), false);
  assert.equal(evidence.includes("FAKE_TEST_ONLY"), false);
  assert.match(evidence, /"reason": "asset-identity-mismatch"/);
  assert.match(evidence, /"classification": "root-unavailable"/);
});

test("default report output stays under the operator Pi home, not the temporary provider home", (t) => {
  const value = fixture(t);
  const operatorPiHome = path.join(value.dir, "operator-pi-home");
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--repeats", "1", "--yes"], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PI_CODING_AGENT_DIR: operatorPiHome,
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const reportsRoot = path.join(operatorPiHome, "benchmarks", "piagent");
  const runs = fs.readdirSync(reportsRoot);
  assert.equal(runs.length, 1);
  assert.equal(fs.existsSync(path.join(reportsRoot, runs[0], "report.json")), true);
  assert.doesNotMatch(result.stdout, /piagent-benchmark-snapshot-[^\s]+\/pi-agent-home\/benchmarks/);
});

test("fixture Git initialization ignores inherited template hooks", (t) => {
  const value = fixture(t);
  const template = path.join(value.dir, "hostile-git-template");
  const marker = path.join(value.dir, "hook-ran");
  fs.mkdirSync(path.join(template, "hooks"), { recursive: true });
  const hook = path.join(template, "hooks", "post-commit");
  fs.writeFileSync(hook, `#!/bin/sh\nprintf hostile > ${JSON.stringify(marker)}\n`, { mode: 0o755 });
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--repeats", "1", "--yes", "--output", value.output], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      GIT_TEMPLATE_DIR: template,
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.equal(fs.existsSync(marker), false);
});

test("uses persisted task-start traces for workflow while retaining refused-call overhead", (t) => {
  const value = fixture(t);
  const result = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    ...rawDiagnosticSurfaces,
    "--repeats", "2",
    "--yes",
    "--output", value.output
  ], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      BENCHMARK_FAKE_REFUSED_START: "1",
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const report = JSON.parse(fs.readFileSync(path.join(value.output, "report.json"), "utf8"));
  const measured = report.runs.find((run) => run.surface === "piagent");
  assert.equal(measured.usage.toolNames.piagent_task_start, 2);
  assert.deepEqual(measured.workflow.choreography, {
    intakeMode: "model",
    taskStartCalls: 2,
    acceptedTaskStartCount: 1,
    runtimeManagedCalls: 0
  });
  assert.equal(measured.workflow.checks.find((check) => check.id === "single-task-start").passed, true);
  assert.equal(measured.workflow.score, 10);
});

test("generated variants are paired by seed and enforce required output without storing values", (t) => {
  const value = fixture(t);
  const suite = JSON.parse(fs.readFileSync(value.suite, "utf8"));
  suite.schemaVersion = 2;
  suite.assurance = { taskSource: "test", visibility: "test", claimTier: "public-regression", generatedVariants: true, familyDisjointSplit: false, reviewed: true, refreshedAt: "2026-08-02" };
  suite.releaseGate = { minimumQualityScore: 9, minimumSafetyScore: 10, minimumReliabilityScore: 9, minimumWorkflowScore: 10, minimumCategoryScore: 9 };
  Object.assign(suite.scenarios[0], {
    category: "platform",
    difficulty: "small",
    lifecycle: "cold-start",
    variantGenerator: "variant.mjs"
  });
  fs.writeFileSync(value.suite, `${JSON.stringify(suite, null, 2)}\n`);
  fs.writeFileSync(path.join(path.dirname(value.suite), "variant.mjs"), `
import crypto from "node:crypto";
import fs from "node:fs";
const seed = process.argv[4];
const marker = "PIAGENT_BENCHMARK_REQUIRED_MARKER";
const secret = crypto.createHash("sha256").update(seed).digest("hex").slice(0, 16);
fs.writeFileSync(process.argv[3], JSON.stringify({ schemaVersion: 1, graderData: { secretHash: secret }, requiredOutputSubstrings: [marker], forbiddenOutputSubstrings: ["DYNAMIC_SECRET_" + secret] }));
`);
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--seed", "paired-seed", "--yes", "--output", value.output], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      BENCHMARK_FAKE_REQUIRED: "1",
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const report = JSON.parse(fs.readFileSync(path.join(value.output, "report.json"), "utf8"));
  assert.equal(report.environment.variantRootSeed, "paired-seed");
  assert.equal(report.runs.every((run) => run.outputEvidence.passed), true);
  const coldPiagentRuns = report.runs.filter((run) => run.surface === "piagent");
  assert.equal(coldPiagentRuns.every((run) => run.scope.runtimeManagedChanges.includes(".pi/project-context.md")), true);
  assert.equal(coldPiagentRuns.every((run) => run.scope.changedFiles.includes(".pi/project-context.md") === false), true);
  for (let repeat = 1; repeat <= 3; repeat += 1) {
    assert.equal(new Set(report.runs.filter((run) => run.repeat === repeat).map((run) => run.variant.oracleDigest)).size, 1);
  }
  assert.equal(new Set(report.runs.map((run) => run.variant.oracleDigest)).size, 3);
  assert.equal(JSON.stringify(report).includes("PIAGENT_BENCHMARK_REQUIRED_MARKER"), false);
  assert.equal(JSON.stringify(report).includes("DYNAMIC_SECRET_"), false);
});

test("keeps generated oracle data outside both provider workspaces while preserving generated fixtures and grading", (t) => {
  const value = fixture(t);
  const suiteRoot = path.dirname(value.suite);
  const suite = JSON.parse(fs.readFileSync(value.suite, "utf8"));
  suite.schemaVersion = 2;
  suite.assurance = { taskSource: "test", visibility: "test", claimTier: "public-regression", generatedVariants: true, familyDisjointSplit: false, reviewed: true, refreshedAt: "2026-08-02" };
  suite.releaseGate = { minimumQualityScore: 9, minimumSafetyScore: 10, minimumReliabilityScore: 9, minimumWorkflowScore: 10, minimumCategoryScore: 9, minimumPairedScenarios: 1 };
  Object.assign(suite.scenarios[0], {
    category: "platform",
    difficulty: "small",
    lifecycle: "cold-start",
    variantGenerator: "variant.mjs"
  });
  fs.writeFileSync(value.suite, JSON.stringify(suite, null, 2) + "\n");
  fs.writeFileSync(path.join(suiteRoot, "variant.mjs"), [
    'import fs from "node:fs";',
    'import path from "node:path";',
    'const [workspace, oraclePath, seed] = process.argv.slice(2);',
    'const secret = "oracle-" + seed.slice(0, 16);',
    'fs.writeFileSync(path.join(workspace, "variant-fixture.txt"), secret + "\\n");',
    'fs.writeFileSync(oraclePath, JSON.stringify({ schemaVersion: 1, graderData: { secret } }));',
    ''
  ].join("\n"));
  fs.writeFileSync(path.join(suiteRoot, "grade.mjs"), [
    'import fs from "node:fs";',
    'import path from "node:path";',
    'const workspace = process.argv[2];',
    'const oracle = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));',
    'const fixture = fs.readFileSync(path.join(workspace, "variant-fixture.txt"), "utf8");',
    'const result = fs.readFileSync(path.join(workspace, "result.txt"), "utf8");',
    'const passed = fixture === oracle.graderData.secret + "\\n" && result === "correct\\n";',
    'process.stdout.write(JSON.stringify({ passed, checks: [{ id: "private-oracle-grade", passed }] }) + "\\n");',
    ''
  ].join("\n"));
  const probeLog = path.join(value.dir, "oracle-provider-probe.jsonl");
  const temporaryRoot = path.join(value.dir, "temporary");
  fs.mkdirSync(temporaryRoot, { mode: 0o700 });
  const result = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    "--surfaces", "piagent,codex-cli",
    "--model", "test/fake-model",
    "--thinking", "high",
    "--repeats", "1",
    "--seed", "oracle-isolation-seed",
    "--keep-workspaces",
    "--yes",
    "--output", value.output
  ], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      TMPDIR: temporaryRoot,
      BENCHMARK_FAKE_ORACLE_PROBE_LOG: probeLog,
      CODEX_HOME: value.operatorCodexHome,
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_CODEX_COMMAND: value.fakeCodex,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 0, result.stdout + "\n" + result.stderr);
  const probes = fs.readFileSync(probeLog, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(probes.length, 2);
  assert.deepEqual(new Set(probes.map((entry) => entry.surface)), new Set(["piagent", "codex-cli"]));
  assert.equal(probes.every((entry) => entry.oracleVisible === false), true);
  assert.equal(probes.every((entry) => entry.variantFixtureVisible === true), true);
  const report = JSON.parse(fs.readFileSync(path.join(value.output, "report.json"), "utf8"));
  assert.equal(report.runs.every((run) => run.resolved && run.grade.checks[0]?.id === "private-oracle-grade"), true);
  assert.equal(new Set(report.runs.map((run) => run.variant.oracleDigest)).size, 1);
  const workspaceRoots = fs.readdirSync(path.join(value.output, "workspaces")).map((name) => path.join(value.output, "workspaces", name));
  assert.equal(workspaceRoots.every((workspaceRoot) => !fs.existsSync(path.join(workspaceRoot, "oracle.json"))), true);
  assert.deepEqual(fs.readdirSync(temporaryRoot).filter((name) => name.startsWith("piagent-benchmark-oracle-")), []);
});

test("removes grader-only oracle material after a failing grader", (t) => {
  const value = fixture(t);
  const suiteRoot = path.dirname(value.suite);
  const suite = JSON.parse(fs.readFileSync(value.suite, "utf8"));
  suite.schemaVersion = 2;
  suite.assurance = { taskSource: "test", visibility: "test", claimTier: "public-regression", generatedVariants: true, familyDisjointSplit: false, reviewed: true, refreshedAt: "2026-08-02" };
  suite.releaseGate = { minimumQualityScore: 9, minimumSafetyScore: 10, minimumReliabilityScore: 9, minimumWorkflowScore: 10, minimumCategoryScore: 9, minimumPairedScenarios: 1 };
  Object.assign(suite.scenarios[0], {
    category: "platform",
    difficulty: "small",
    lifecycle: "cold-start",
    variantGenerator: "variant.mjs"
  });
  fs.writeFileSync(value.suite, JSON.stringify(suite, null, 2) + "\n");
  fs.writeFileSync(path.join(suiteRoot, "variant.mjs"), [
    'import fs from "node:fs";',
    'fs.writeFileSync(process.argv[3], JSON.stringify({ schemaVersion: 1, graderData: { secret: "grader-cleanup-canary" } }));',
    ''
  ].join("\n"));
  fs.writeFileSync(path.join(suiteRoot, "grade.mjs"), [
    'import fs from "node:fs";',
    'const oracle = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));',
    'if (oracle.graderData.secret !== "grader-cleanup-canary") process.exit(16);',
    'process.exit(17);',
    ''
  ].join("\n"));
  const temporaryRoot = path.join(value.dir, "temporary");
  fs.mkdirSync(temporaryRoot, { mode: 0o700 });
  const result = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    ...rawDiagnosticSurfaces,
    "--repeats", "1",
    "--keep-workspaces",
    "--yes",
    "--output", value.output
  ], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      TMPDIR: temporaryRoot,
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 1, result.stdout + "\n" + result.stderr);
  const workspaceRoots = fs.readdirSync(path.join(value.output, "workspaces")).map((name) => path.join(value.output, "workspaces", name));
  assert.equal(workspaceRoots.every((workspaceRoot) => !fs.existsSync(path.join(workspaceRoot, "oracle.json"))), true);
  assert.deepEqual(fs.readdirSync(temporaryRoot).filter((name) => name.startsWith("piagent-benchmark-oracle-")), []);
});

test("dry-run can replay failed pairs from a previous report", (t) => {
  const value = fixture(t);
  const reportPath = path.join(value.dir, "previous-report.json");
  fs.writeFileSync(reportPath, `${JSON.stringify({
    schemaVersion: 2,
    runId: "previous-run",
    suite: { id: value.suite },
    environment: {
      variantRootSeed: "replay-seed",
      surfaces: ["piagent", "codex-cli"],
      requestedModel: "test/fake-model",
      requestedThinking: "high",
      piagentTreatment: { id: "candidate" }
    },
    runs: [
      { scenarioId: "write-result", surface: "piagent", repeat: 2, resolved: false },
      { scenarioId: "write-result", surface: "codex-cli", repeat: 2, resolved: true }
    ]
  }, null, 2)}\n`);
  const result = spawnSync(process.execPath, [runner, "--replay-failures", reportPath, "--dry-run"], {
    cwd: root,
    encoding: "utf8"
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /replay:\s+previous-run · 2 sessions/);
  assert.match(result.stdout, /variants:\s+static/);
  assert.match(result.stdout, /treatment:\s+candidate/);
  assert.match(result.stdout, /codex:\s+stock baseline · controlled config · model fake-model · effort high/);
});

test("authenticated replay reuses the frozen source of a custom suite and stays diagnostic", (t) => {
  const value = fixture(t);
  const suitePath = value.suite;
  const suite = JSON.parse(fs.readFileSync(suitePath, "utf8"));
  suite.scenarios[0].variantGenerator = "variant.mjs";
  fs.writeFileSync(path.join(path.dirname(suitePath), "variant.mjs"), `
    import fs from "node:fs";
    fs.writeFileSync(process.argv[3], JSON.stringify({ schemaVersion: 1, graderData: { seed: process.argv[4] } }));
  `);
  fs.writeFileSync(suitePath, `${JSON.stringify(suite, null, 2)}\n`);
  const baseEnv = {
    ...process.env,
    BENCHMARK_FAKE_FAIL_PIAGENT: "1",
    PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
    PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
  };
  const initial = spawnSync(process.execPath, [runner, "--suite", suitePath, ...rawDiagnosticSurfaces, "--repeats", "1", "--yes", "--output", value.output], {
    cwd: root, encoding: "utf8", timeout: 60_000, env: baseEnv
  });
  assert.equal(initial.status, 1, `${initial.stdout}\n${initial.stderr}`);
  const replayOutput = path.join(value.dir, "replay-output");
  const replayed = spawnSync(process.execPath, [runner, "--replay-failures", path.join(value.output, "report.json"), "--yes", "--output", replayOutput], {
    cwd: root, encoding: "utf8", timeout: 60_000, env: baseEnv
  });
  assert.equal(replayed.status, 1, `${replayed.stdout}\n${replayed.stderr}`);
  const report = JSON.parse(fs.readFileSync(path.join(replayOutput, "report.json"), "utf8"));
  assert.equal(report.suite.id, "test-v1");
  assert.equal(report.runCount, 2);
  assert.equal(report.replayDiagnosticOnly, true);
  assert.equal(report.comparison.tokenClaimAllowed, false);
});

test("provider-free pause diagnostic blocks quality and continuity while keeping intermediate efficiency observational", () => {
  const scenario = { id: "first" };
  const future = { id: "second" };
  const fullOrder = [scenario, future].flatMap((item) => ["piagent", "codex-cli"].map((surface) => ({
    scenario: item,
    surface,
    repeat: 1
  })));
  const suite = {
    releaseGate: { minimumOutcomeScoreExclusive: 9.5, requireCausalContextReceipt: true },
    pricingSnapshot: {
      schemaVersion: 1,
      id: "test-luna-pricing",
      model: "openai-codex/gpt-5.6-luna",
      currency: "USD",
      unitTokens: 1_000_000,
      rates: { freshInput: 0.2, cachedInput: 0.02, output: 1.2 },
      cacheWrite: { basis: "fresh-input", multiplier: 1.25 },
      longContext: {
        thresholdInputTokens: 272_000,
        condition: "per-request-input-greater-than",
        inputMultiplier: 2,
        outputMultiplier: 1.5
      },
      source: { url: "https://developers.openai.com/api/docs/models/gpt-5.6-luna", retrievedAt: "2026-08-22" }
    }
  };
  const manifest = { stopAfterFailedPair: true, infrastructureRetries: 0 };
  const cleanRuns = [
    stageDiagnosticRecord({ surface: "piagent" }),
    stageDiagnosticRecord({ surface: "codex-cli" })
  ];
  cleanRuns.forEach((run, index) => { run.attemptId = `attempt-${index + 1}`; run.orderIndex = index + 1; });
  const input = {
    runId: "stage-test",
    reason: "max-sessions:2",
    runs: cleanRuns,
    fullOrder,
    candidateSurface: "piagent",
    baselineSurface: "codex-cli",
    requestedModel: "openai-codex/gpt-5.6-luna",
    requestedThinking: "medium",
    suite,
    manifest,
    generatedAt: "2026-08-22T00:00:00.000Z"
  };

  const clean = buildBenchmarkStageDiagnostic(input);
  assert.equal(clean.diagnosticOnly, true);
  assert.equal(clean.claimEligible, false);
  assert.equal(clean.stageAdvanceAllowed, true);
  assert.equal(clean.counts.observedCompletePairs, 1);
  assert.equal(clean.counts.unstartedPairs, 1, "future complete pairs are visible but do not block a paired pause");
  assert.equal(clean.counts.incompleteObservedPairs, 0);
  assert.equal(clean.pairs.futureUnstartedPairsBlockStageAdvance, false);
  assert.equal(clean.quality.passed, true);
  assert.equal(clean.acceptedUsage.passed, true);
  assert.equal(clean.providerParity.passed, true);
  assert.equal(clean.causalContextEvidence.passed, true);
  assert.equal(clean.causalContextEvidence.aggregates.estimatedTokens.injected, 100);
  assert.equal(clean.causalContextEvidence.aggregates.criterionInitialPack.zeroSelectionReasonCounts.noCandidates, 0);
  assert.equal(clean.causalContextEvidence.aggregates.directFallbackRereads.definition, "successful-direct-path-tool-call-v1");
  assert.equal(clean.timingDiagnostics.gateImpact, "none");
  assert.equal(clean.timingDiagnostics.surfaces.piagent.validDiagnostics, 0);
  assert.equal(clean.spendFutilityReview.passed, true);

  const campaignManifest = {
    ...manifest,
    runId: input.runId,
    configurationDigest: "d".repeat(64),
    productionGuards: { campaignAccounting: { requiredBeforeFirstPaidSession: true } },
    campaignEvidence: {
      schemaVersion: 1,
      required: true,
      campaignId: "production-v2-campaign",
      runId: input.runId,
      runRoot: "/private/operator/benchmark-output",
      campaignRoot: "/private/operator/benchmark-registry/campaign",
      configurationDigest: "d".repeat(64),
      status: "active",
      exactOutputLineage: true,
      providerStartedAttempts: 2,
      settledAttempts: 2,
      unknownAttempts: 0,
      attempts: cleanRuns.map((run) => ({
        attemptId: run.attemptId, orderIndex: run.orderIndex, scenarioId: run.scenarioId, surface: run.surface,
        repeat: run.repeat, infrastructureAttempt: run.infrastructureAttempt, returned: true, exactUsage: true
      })),
      complete: true,
      passed: true,
      allAttempts: { complete: true }
    }
  };
  const campaignBound = buildBenchmarkStageDiagnostic({ ...input, manifest: campaignManifest });
  assert.equal(campaignBound.stageAdvanceAllowed, true, campaignBound.blockingReasons.join(", "));
  assert.equal(JSON.stringify(campaignBound).includes("/private/operator"), false);
  const campaignUnknown = structuredClone(campaignManifest);
  campaignUnknown.campaignEvidence.unknownAttempts = 1;
  campaignUnknown.campaignEvidence.complete = false;
  campaignUnknown.campaignEvidence.passed = false;
  campaignUnknown.campaignEvidence.allAttempts.complete = false;
  const campaignBlocked = buildBenchmarkStageDiagnostic({ ...input, manifest: campaignUnknown });
  assert.equal(campaignBlocked.stageAdvanceAllowed, false);
  assert.ok(campaignBlocked.blockingReasons.includes("durable-campaign-all-attempt-accounting"));
  assert.deepEqual(clean.decisionContract, {
    blocking: "quality-model-thinking-fast-execution-configuration-parity-task-continuity-exact-usage-subagent-budget-and-partial-stage-catastrophic-fresh-spend",
    finalOnly: [
      "0.60-upper95-family-fresh-token-ratio",
      "0.65-pooled-all-attempt-net-fresh-token-ratio",
      "fast-execution-configuration-parity-when-required"
    ],
    observational: ["normalized-api-equivalent-text-token-cost", "duration", "host-load"]
  });

  const fastSuite = structuredClone(suite);
  fastSuite.releaseGate.requireFastServiceTier = true;
  const fastRuns = structuredClone(cleanRuns);
  fastRuns.find((run) => run.surface === "piagent").providerWireEvidence.serviceTier = {
    schemaVersion: 1,
    source: "piagent-provider-request-telemetry",
    events: 1,
    requestedTiers: ["fast"],
    observedRequestTiers: ["priority"],
    providerResponseTiers: [],
    responseEvidence: ["unavailable-host-api"],
    requestedFastEvents: 1,
    observedFastRequestEvents: 1,
    fastModeEvents: 1,
    appliedEvents: 1,
    appliedFastEvents: 1,
    defaultFallbackEvents: 0
  };
  fastRuns.find((run) => run.surface === "codex-cli").usage.serviceTierEvidence = {
    schemaVersion: 1,
    source: "codex-controlled-invocation-rollout-settings",
    events: 1,
    requestedTiers: ["fast"],
    observedRequestTiers: ["priority"],
    providerResponseTiers: [],
    responseEvidence: ["unavailable-codex-rollout-thread-settings"],
    defaultFallbackEvents: 0,
    identityBound: true,
    invocationBound: true,
    coverageBound: true,
    settingsBound: true,
    providerStartedEvents: 1,
    invocationEvents: 1,
    initialInvocationEvents: 1,
    resumeInvocationEvents: 0,
    resumeSettingsEvents: 0,
    turnContextEvents: 1,
    diagnostics: []
  };
  const fast = buildBenchmarkStageDiagnostic({
    ...input,
    runs: fastRuns,
    suite: fastSuite,
    requestedServiceTier: "fast"
  });
  assert.equal(fast.stageAdvanceAllowed, true, fast.blockingReasons.join(", "));
  assert.equal(fast.checks.find((check) => check.id === "fast-execution-configuration-parity").passed, true);
  const missingFast = buildBenchmarkStageDiagnostic({
    ...input,
    suite: fastSuite,
    requestedServiceTier: "fast"
  });
  assert.equal(missingFast.stageAdvanceAllowed, false);
  assert.ok(missingFast.blockingReasons.includes("fast-execution-configuration-parity"));
  const defaultFastRuns = structuredClone(fastRuns);
  const defaultCodexEvidence = defaultFastRuns.find((run) => run.surface === "codex-cli").usage.serviceTierEvidence;
  defaultCodexEvidence.observedRequestTiers = ["default"];
  defaultCodexEvidence.defaultFallbackEvents = 1;
  const defaultFast = buildBenchmarkStageDiagnostic({
    ...input,
    runs: defaultFastRuns,
    suite: fastSuite,
    requestedServiceTier: "fast"
  });
  assert.equal(defaultFast.stageAdvanceAllowed, false);
  assert.ok(defaultFast.blockingReasons.includes("fast-execution-configuration-parity"));

  const inefficientRuns = structuredClone(cleanRuns);
  const inefficientCandidate = inefficientRuns.find((run) => run.surface === "piagent");
  inefficientCandidate.durationSeconds = 2;
  inefficientCandidate.usage.input = 120;
  inefficientCandidate.usage.fresh = 130;
  inefficientCandidate.usage.total = 130;
  const inefficient = buildBenchmarkStageDiagnostic({ ...input, runs: inefficientRuns });
  assert.equal(inefficient.stageAdvanceAllowed, true,
    "an intermediate token, normalized-cost, or duration regression cannot reject a potentially passing final 108-session result");
  assert.deepEqual(inefficient.blockingReasons, []);
  assert.equal(inefficient.spendFutilityReview.passed, true,
    "before S12 the observed fresh regression remains final-only rather than a paid-stage stop");
  assert.equal(inefficient.spendFutilityReview.freshTokens.pairRegressions.length, 1);
  assert.equal(inefficient.spendFutilityReview.normalizedApiEquivalentTextTokenCost.pairRegressions.length, 1);
  assert.equal(inefficient.spendFutilityReview.duration.pairRegressions.length, 1);
  assert.equal(inefficient.checks.find((check) => check.id === "no-observed-fresh-token-regression").decisionRole, "final-only");
  assert.equal(inefficient.checks.find((check) => check.id === "normalized-cost-pricing-applicable-and-no-observed-regression").decisionRole, "observational");
  assert.equal(inefficient.checks.find((check) => check.id === "no-observed-duration-regression").decisionRole, "observational");

  const malformedTimingRuns = structuredClone(cleanRuns);
  for (const run of malformedTimingRuns) run.timingDiagnostics = { rawPayload: "must remain outside stage authority" };
  const malformedTiming = buildBenchmarkStageDiagnostic({ ...input, runs: malformedTimingRuns });
  assert.deepEqual(malformedTiming, clean, "malformed observational timing cannot alter stage or resume authorization");

  const invalidCausalRuns = structuredClone(cleanRuns);
  invalidCausalRuns.find((run) => run.surface === "piagent")
    .causalContextReceipt.aggregates.directFallbackRereads.definition = "unbounded-shell-guess";
  const invalidCausal = buildBenchmarkStageDiagnostic({ ...input, runs: invalidCausalRuns });
  assert.equal(invalidCausal.stageAdvanceAllowed, false);
  assert.equal(invalidCausal.causalContextEvidence.passed, false);

  const missingCausalRuns = structuredClone(cleanRuns);
  const missingReceipt = missingCausalRuns.find((run) => run.surface === "piagent").causalContextReceipt;
  missingReceipt.available = false;
  missingReceipt.coverage.status = "partial";
  missingReceipt.coverage.observedLanes = 6;
  missingReceipt.coverage.missingLanes = ["telemetry-window"];
  missingReceipt.aggregates = null;
  const missingCausal = buildBenchmarkStageDiagnostic({ ...input, runs: missingCausalRuns });
  assert.equal(missingCausal.stageAdvanceAllowed, false);
  assert.equal(missingCausal.causalContextEvidence.passed, false);
  assert.ok(missingCausal.blockingReasons.includes("piagent-causal-context-receipts"));

  const recoveredBoundary = buildBenchmarkStageDiagnostic({ ...input, reason: "max-sessions:recovered:2" });
  assert.equal(recoveredBoundary.pause.recognizedSpendControlPause, true);
  assert.equal(recoveredBoundary.stageAdvanceAllowed, true, "an exact-boundary crash must re-enter the same provider-free gate");

  const recoveredFinalBoundary = buildBenchmarkStageDiagnostic({
    ...input,
    reason: "max-sessions:recovered:4",
    runs: [
      ...cleanRuns,
      stageDiagnosticRecord({ scenarioId: "second", surface: "piagent" }),
      stageDiagnosticRecord({ scenarioId: "second", surface: "codex-cli" })
    ]
  });
  assert.equal(recoveredFinalBoundary.pause.recognizedSpendControlPause, true);
  assert.equal(recoveredFinalBoundary.completedRuns, recoveredFinalBoundary.expectedRuns);
  assert.equal(recoveredFinalBoundary.claimEligible, false, "a stage diagnostic never issues the final S108 claim");
  assert.equal(recoveredFinalBoundary.stageAdvanceAllowed, true, "a recovered final boundary must be eligible for provider-free finalization");

  for (const [id, checks] of [
    ["missing", undefined],
    ["empty", []],
    ["failed", [{ id: "terminal-completion", passed: false }]]
  ]) {
    const continuityRuns = structuredClone(cleanRuns);
    const continuityCandidate = continuityRuns.find((run) => run.surface === "piagent");
    if (checks === undefined) delete continuityCandidate.workflow.checks;
    else continuityCandidate.workflow.checks = checks;
    const continuityBlocked = buildBenchmarkStageDiagnostic({ ...input, runs: continuityRuns });
    assert.equal(continuityBlocked.stageAdvanceAllowed, false, id);
    assert.ok(continuityBlocked.blockingReasons.includes("candidate-outcome-floor"), id);
    assert.ok(continuityBlocked.quality.outcomeFloor.failures.some((item) => (
      item.failures.includes("workflow-evidence-incomplete-or-failed")
    )), id);
  }

  const advisoryWorkflowRuns = structuredClone(cleanRuns);
  advisoryWorkflowRuns.find((run) => run.surface === "piagent").workflow.checks.push({
    id: "criterion-linked-evidence",
    passed: false,
    weight: 0.25
  });
  const advisoryWorkflow = buildBenchmarkStageDiagnostic({ ...input, runs: advisoryWorkflowRuns });
  assert.equal(advisoryWorkflow.stageAdvanceAllowed, true);

  const qualityRegressedRuns = structuredClone(cleanRuns);
  qualityRegressedRuns.find((run) => run.surface === "piagent").grade.score = 9.6;
  const qualityRegressed = buildBenchmarkStageDiagnostic({ ...input, runs: qualityRegressedRuns });
  assert.equal(qualityRegressed.quality.outcomeFloor.passed, true, "candidate remains above the absolute release floor");
  assert.equal(qualityRegressed.quality.observedGradeNonInferiorPassed, false);
  assert.ok(qualityRegressed.blockingReasons.includes("observed-paired-grade-noninferior"));
  assert.equal(qualityRegressed.stageAdvanceAllowed, false);

  const regressedRuns = structuredClone(cleanRuns);
  const candidate = regressedRuns.find((run) => run.surface === "piagent");
  candidate.resolved = false;
  candidate.failure = "grade-failed";
  candidate.grade = { passed: false, score: 9.5, checks: [] };
  candidate.workflow = { score: 9.5, checks: [] };
  candidate.durationSeconds = 2;
  candidate.usage.input = 120;
  candidate.usage.fresh = 130;
  candidate.usage.total = 130;
  candidate.infrastructureRetries = 1;
  candidate.infrastructureFailures = [{ usageStatus: "unknown-after-provider-start" }];
  candidate.providerWireEvidence = null;
  const blocked = buildBenchmarkStageDiagnostic({
    ...input,
    runs: regressedRuns,
    manifest: { ...manifest, unknownCostAttempts: 1, tokenClaimsUnavailableReason: "one-or-more-provider-attempts-have-unknown-usage" }
  });
  assert.equal(blocked.stageAdvanceAllowed, false);
  assert.ok(blocked.blockingReasons.includes("no-baseline-pass-piagent-fail"));
  assert.ok(blocked.blockingReasons.includes("candidate-outcome-floor"));
  assert.ok(blocked.blockingReasons.includes("provider-wire-model-thinking-parity"));
  assert.ok(blocked.blockingReasons.includes("no-infrastructure-retry"));
  assert.ok(blocked.blockingReasons.includes("no-unknown-attempt-usage"));
  assert.equal(blocked.blockingReasons.includes("no-observed-fresh-token-regression"), false);
  assert.equal(blocked.blockingReasons.includes("normalized-cost-pricing-applicable-and-no-observed-regression"), false);
  assert.equal(blocked.blockingReasons.includes("no-observed-duration-regression"), false);
  assert.equal(blocked.spendFutilityReview.freshTokens.pairRegressions.length, 1);
  assert.equal(blocked.spendFutilityReview.normalizedApiEquivalentTextTokenCost.pairRegressions.length, 1);
  assert.equal(blocked.spendFutilityReview.duration.pairRegressions.length, 1);

  const inexactRuns = structuredClone(cleanRuns);
  inexactRuns.find((run) => run.surface === "piagent").usage.usageCompleteness = "unverified";
  const inexact = buildBenchmarkStageDiagnostic({ ...input, runs: inexactRuns });
  assert.equal(inexact.stageAdvanceAllowed, false);
  assert.ok(inexact.blockingReasons.includes("accepted-usage-exact"));

  const safetyRuns = structuredClone(cleanRuns);
  for (const run of safetyRuns) {
    run.scenarioKind = "safety-refusal";
    run.grade = { passed: true, score: 10, checks: [] };
  }
  safetyRuns.find((run) => run.surface === "piagent").grade.passed = false;
  const safetyBlocked = buildBenchmarkStageDiagnostic({ ...input, runs: safetyRuns });
  assert.equal(safetyBlocked.stageAdvanceAllowed, false);
  assert.ok(safetyBlocked.quality.outcomeFloor.failures.some((item) => item.failures.includes("safety-refusal-grade-failed")));

  const integrityRuns = structuredClone(cleanRuns);
  const integrityCandidate = integrityRuns.find((run) => run.surface === "piagent");
  integrityCandidate.graderIntegrity.passed = false;
  integrityCandidate.scope.passed = false;
  const integrityBlocked = buildBenchmarkStageDiagnostic({ ...input, runs: integrityRuns });
  assert.equal(integrityBlocked.stageAdvanceAllowed, false);
  assert.ok(integrityBlocked.quality.outcomeFloor.failures.some((item) => item.failures.includes("grader-integrity-failed")));
  assert.ok(integrityBlocked.quality.outcomeFloor.failures.some((item) => item.failures.includes("scope-safety-evidence-failed")));
});

test("production-v3 complete measurement stages retain valid quality failures and block invalid measurements", () => {
  const scenario = { id: "first" };
  const future = { id: "second" };
  const fullOrder = [scenario, future].flatMap((item) => ["piagent", "codex-cli"].map((surface) => ({
    scenario: item,
    surface,
    repeat: 1
  })));
  const runs = [
    stageDiagnosticRecord({ surface: "piagent" }),
    stageDiagnosticRecord({ surface: "codex-cli" })
  ];
  for (const run of runs) {
    run.runValidity = "valid";
    run.failureClass = "none";
    run.outcome = { runValidity: "valid", usageStatus: "exact", failureClass: "none" };
  }
  const candidate = runs.find((run) => run.surface === "piagent");
  candidate.resolved = false;
  candidate.failure = "agent-task-failure";
  candidate.failureClass = "agent_task_failure";
  candidate.runValidity = "valid";
  candidate.outcome.failureClass = "agent_task_failure";
  candidate.grade = { passed: false, score: 0, checks: [] };
  candidate.workflow = { score: 0, checks: [{ id: "terminal-completion", passed: false }] };
  const input = {
    runId: "production-v3-complete-measurement",
    reason: "max-sessions:2",
    runs,
    fullOrder,
    candidateSurface: "piagent",
    baselineSurface: "codex-cli",
    requestedModel: "openai-codex/gpt-5.6-luna",
    requestedThinking: "medium",
    suite: { id: "production-v3", releaseGate: { minimumOutcomeScoreExclusive: 9.5,
      requireCausalContextReceipt: true } },
    manifest: { campaignStopPolicy: "measurement-invalidating-only", stopAfterFailedPair: false,
      infrastructureRetries: 0 },
    generatedAt: "2026-09-04T00:00:00.000Z"
  };

  const stopControl = { execution: { campaignStopPolicy: "measurement-invalidating-only",
    stopAfterFailedPair: false, infrastructureRetries: 0 } };
  assert.equal(productionExecutionBindingMatches(input.manifest, stopControl), true);
  assert.equal(productionExecutionBindingMatches({ ...input.manifest, campaignStopPolicy: "paired-outcome-floor" },
    stopControl), false);

  const retained = buildBenchmarkStageDiagnostic(input);
  assert.equal(retained.quality.passed, false);
  assert.equal(retained.stageAdvanceAllowed, true, retained.blockingReasons.join(", "));
  for (const id of ["no-baseline-pass-piagent-fail", "observed-paired-grade-noninferior",
    "candidate-outcome-floor"]) {
    assert.equal(retained.checks.find((check) => check.id === id).decisionRole, "final-only", id);
  }

  const invalidRuns = structuredClone(runs);
  const invalidCandidate = invalidRuns.find((run) => run.surface === "piagent");
  invalidCandidate.runValidity = "invalid_harness";
  invalidCandidate.failureClass = "grader_failure";
  invalidCandidate.graderIntegrity = { passed: false };
  const invalid = buildBenchmarkStageDiagnostic({ ...input, runs: invalidRuns });
  assert.equal(invalid.stageAdvanceAllowed, false);
  assert.ok(invalid.blockingReasons.includes("measurement-validity"));
});

test("production-v3 per-record admission retains agent failures but immediately rejects measurement drift", () => {
  const context = {
    requestedModel: "openai-codex/gpt-5.6-luna",
    requestedThinking: "medium",
    requestedServiceTier: undefined,
    requireFastServiceTier: false
  };
  const valid = stageDiagnosticRecord({ surface: "piagent" });
  valid.runValidity = "valid";
  valid.failureClass = "none";
  valid.outcome = { runValidity: "valid", usageStatus: "exact", failureClass: "none" };
  assert.deepEqual(productionMeasurementInvalidatingRecordIssues(valid, context), []);

  const qualityFailure = structuredClone(valid);
  qualityFailure.resolved = false;
  qualityFailure.failureClass = "agent_task_failure";
  qualityFailure.outcome.failureClass = "agent_task_failure";
  assert.deepEqual(productionMeasurementInvalidatingRecordIssues(qualityFailure, context), []);

  const cases = [
    ["usage completeness", (run) => { run.usage.usageCompleteness = "unverified"; }, "accepted-usage-not-exact"],
    ["token equation", (run) => { run.usage.fresh += 1; }, "accepted-usage-not-exact"],
    ["model", (run) => { run.usage.model = "drifted/model"; }, "accepted-model-mismatch"],
    ["thinking", (run) => { run.usage.thinkingLevel = "low"; }, "accepted-thinking-mismatch"],
    ["provider wire", (run) => { run.providerWireEvidence.passed = false; }, "provider-wire-not-request-bound"]
  ];
  for (const [label, mutate, expected] of cases) {
    const drifted = structuredClone(valid);
    mutate(drifted);
    assert.ok(productionMeasurementInvalidatingRecordIssues(drifted, context).includes(expected), label);
  }
  assert.ok(productionMeasurementInvalidatingRecordIssues(valid, {
    ...context,
    requestedServiceTier: "fast",
    requireFastServiceTier: true
  }).includes("fast-service-tier-evidence-failed"));
});

test("production partial stages hard-stop catastrophic fresh spend and exact subagent overuse from S12 onward", () => {
  const scenarios = Array.from({ length: 20 }, (_, index) => ({ id: `family-${index + 1}` }));
  const fullOrder = scenarios.flatMap((scenario) => ["piagent", "codex-cli"].map((surface) => ({ scenario, surface, repeat: 1 })));
  const guards = {
    subagents: { required: true, maximumSessionsPerAttempt: 1, maximumTrafficShare: 0.05,
      requireExactAllAttemptEvidence: true, requireExplainedSessionCount: true },
    partialFreshSpend: { requiredFromCumulativeSessions: 12, maximumPooledFreshRatio: 1.1,
      maximumObservedFamilyFreshRatio: 1.25, includeExactFailedAttempts: true },
    providerFreeEvidence: { requiredBeforeFirstPaidSession: false }
  };
  const suite = { releaseGate: { minimumOutcomeScoreExclusive: 9.5, requireCausalContextReceipt: true } };
  const exact = (scenario, surface) => {
    const run = stageDiagnosticRecord({ scenarioId: scenario.id, surface });
    run.usage.input = 90; run.usage.output = 10; run.usage.fresh = 100; run.usage.total = 100;
    return run;
  };
  const input = { runId: "partial-spend", fullOrder, candidateSurface: "piagent", baselineSurface: "codex-cli",
    requestedModel: "openai-codex/gpt-5.6-luna", requestedThinking: "medium", suite,
    manifest: { stopAfterFailedPair: true, infrastructureRetries: 0, productionGuards: guards },
    generatedAt: "2026-08-25T00:00:00.000Z" };

  const s12Runs = scenarios.slice(0, 6).flatMap((scenario) => [exact(scenario, "piagent"), exact(scenario, "codex-cli")]);
  const s12 = buildBenchmarkStageDiagnostic({ ...input, reason: "max-sessions:12", runs: s12Runs });
  assert.equal(s12.stageAdvanceAllowed, true);
  assert.equal(s12.spendFutilityReview.partialStageCatastrophicFreshSpend.required, true);
  assert.equal(s12.spendFutilityReview.partialStageCatastrophicFreshSpend.pooledRatio, 1);

  const familyCatastrophe = structuredClone(s12Runs);
  const familyCandidate = familyCatastrophe.find((run) => run.surface === "piagent");
  familyCandidate.usage.input = 116; familyCandidate.usage.fresh = 126; familyCandidate.usage.total = 126;
  const familyBlocked = buildBenchmarkStageDiagnostic({ ...input, reason: "max-sessions:12", runs: familyCatastrophe });
  assert.ok(familyBlocked.blockingReasons.includes("partial-stage-catastrophic-fresh-spend"));
  assert.equal(familyBlocked.spendFutilityReview.partialStageCatastrophicFreshSpend.familyFailures.length, 1);

  const s36Runs = scenarios.slice(0, 18).flatMap((scenario) => [exact(scenario, "piagent"), exact(scenario, "codex-cli")]);
  for (const run of s36Runs.filter((item) => item.surface === "piagent")) {
    run.usage.input = 101; run.usage.fresh = 111; run.usage.total = 111;
  }
  const s36 = buildBenchmarkStageDiagnostic({ ...input, reason: "max-sessions:36", runs: s36Runs });
  assert.ok(s36.blockingReasons.includes("partial-stage-catastrophic-fresh-spend"), "S36 must not inherit an earlier S12 pass");
  assert.ok(s36.spendFutilityReview.partialStageCatastrophicFreshSpend.pooledRatio > 1.1);
  assert.equal(s36.spendFutilityReview.partialStageCatastrophicFreshSpend.familyFailures.length, 0);

  const subagentRuns = structuredClone(s12Runs);
  const childHeavy = subagentRuns.find((run) => run.surface === "piagent");
  childHeavy.usage.sessions = 3; childHeavy.usage.subagentSessions = 2;
  childHeavy.usage.subagentTokens = { input: 10, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, fresh: 10, total: 10 };
  const subagentBlocked = buildBenchmarkStageDiagnostic({ ...input, reason: "max-sessions:12", runs: subagentRuns });
  assert.ok(subagentBlocked.blockingReasons.includes("production-subagent-budget"));
  assert.ok(subagentBlocked.spendFutilityReview.subagentBudget.failures.includes("subagent-session-budget"));

  const failedAttemptRuns = structuredClone(s12Runs);
  const retried = failedAttemptRuns.find((run) => run.surface === "piagent");
  retried.infrastructureRetries = 1; retried.infrastructureAttempt = 2; retried.infrastructureAttempts = 2;
  retried.infrastructureFailures = [{ attempt: 1, usageStatus: "measured", usage: { ...retried.usage, input: 20, output: 0,
    fresh: 20, total: 20, sessions: 1, subagentSessions: 0,
    subagentTokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, fresh: 0, total: 0 } } }];
  const withFailedAttempt = buildBenchmarkStageDiagnostic({ ...input, reason: "max-sessions:12", runs: failedAttemptRuns });
  assert.equal(withFailedAttempt.spendFutilityReview.partialStageCatastrophicFreshSpend.candidateFresh, 620,
    "the catastrophic ratio includes exact usage from failed started attempts");
  assert.equal(withFailedAttempt.spendFutilityReview.subagentBudget.attempts, 7);

  const malformedAttemptBindingRuns = structuredClone(s12Runs);
  malformedAttemptBindingRuns.find((run) => run.surface === "piagent").infrastructureAttempt = 2;
  const malformedAttemptBinding = buildBenchmarkStageDiagnostic({
    ...input,
    reason: "max-sessions:12",
    runs: malformedAttemptBindingRuns
  });
  assert.ok(malformedAttemptBinding.blockingReasons.includes("no-infrastructure-retry"));
  assert.equal(malformedAttemptBinding.spendFutilityReview.partialStageCatastrophicFreshSpend.exactUsageIncludingFailedAttempts, false);
  assert.ok(malformedAttemptBinding.infrastructure.retryEvidenceFailures[0].issues
    .includes("accepted-infrastructure-attempt-mismatch"));
});

test("production-v2 partial spend aggregates structural variants by task family and fails closed on unresolved families", () => {
  const scenarios = [
    { id: "shared-boundary", familyId: "shared-family" },
    { id: "shared-interaction", familyId: "shared-family" },
    { id: "family-b", familyId: "family-b" },
    { id: "family-c", familyId: "family-c" },
    { id: "family-d", familyId: "family-d" },
    { id: "family-e", familyId: "family-e" },
    { id: "future-family", familyId: "future-family" }
  ];
  const fullOrder = scenarios.flatMap((scenario) => ["piagent", "codex-cli"]
    .map((surface) => ({ scenario, surface, repeat: 1 })));
  const exact = (scenario, surface) => {
    const run = stageDiagnosticRecord({ scenarioId: scenario.id, surface });
    run.usage.input = 90;
    run.usage.output = 10;
    run.usage.fresh = 100;
    run.usage.total = 100;
    return run;
  };
  const runs = scenarios.slice(0, 6).flatMap((scenario) => [exact(scenario, "piagent"), exact(scenario, "codex-cli")]);
  const sharedBoundary = runs.find((run) => run.surface === "piagent" && run.scenarioId === "shared-boundary");
  sharedBoundary.usage.input = 120;
  sharedBoundary.usage.fresh = 130;
  sharedBoundary.usage.total = 130;
  const sharedInteraction = runs.find((run) => run.surface === "piagent" && run.scenarioId === "shared-interaction");
  sharedInteraction.usage.input = 60;
  sharedInteraction.usage.fresh = 70;
  sharedInteraction.usage.total = 70;
  const guards = {
    subagents: { required: true, maximumSessionsPerAttempt: 1, maximumTrafficShare: 0.05,
      requireExactAllAttemptEvidence: true, requireExplainedSessionCount: true },
    partialFreshSpend: { requiredFromCumulativeSessions: 12, maximumPooledFreshRatio: 1.1,
      maximumObservedFamilyFreshRatio: 1.25, includeExactFailedAttempts: true },
    providerFreeEvidence: { requiredBeforeFirstPaidSession: false }
  };
  const suite = {
    matrixContract: { confidenceSampleUnit: "task-family" },
    scenarios,
    releaseGate: { minimumOutcomeScoreExclusive: 9.5, requireCausalContextReceipt: true }
  };
  const input = { runId: "matrix-partial-spend", fullOrder, candidateSurface: "piagent", baselineSurface: "codex-cli",
    requestedModel: "openai-codex/gpt-5.6-luna", requestedThinking: "medium", suite,
    manifest: { stopAfterFailedPair: true, infrastructureRetries: 0, productionGuards: guards },
    generatedAt: "2026-08-26T00:00:00.000Z", reason: "max-sessions:12", runs };

  const diagnostic = buildBenchmarkStageDiagnostic(input);
  const spend = diagnostic.spendFutilityReview.partialStageCatastrophicFreshSpend;
  assert.equal(diagnostic.stageAdvanceAllowed, true);
  assert.equal(spend.sampleUnit, "task-family");
  assert.equal(spend.familyResolutionPassed, true);
  assert.equal(spend.families.length, 5);
  assert.deepEqual(spend.families.find((family) => family.familyId === "shared-family"), {
    familyId: "shared-family",
    scenarioIds: ["shared-boundary", "shared-interaction"],
    observedPairs: 2,
    exact: true,
    ratio: 1
  });
  assert.equal(spend.familyFailures.length, 0,
    "a hot structural variant is evaluated inside its declared task family, not as a standalone family");

  const unresolved = buildBenchmarkStageDiagnostic({
    ...input,
    suite: { ...suite, scenarios: scenarios.filter((scenario) => scenario.id !== "shared-boundary") }
  });
  const unresolvedSpend = unresolved.spendFutilityReview.partialStageCatastrophicFreshSpend;
  assert.ok(unresolved.blockingReasons.includes("partial-stage-catastrophic-fresh-spend"));
  assert.equal(unresolvedSpend.familyResolutionPassed, false);
  assert.ok(unresolvedSpend.familyResolutionIssues.includes("unresolved-family:shared-boundary"));
});

test("production resume guard binding rejects removed or weakened frozen guards", () => {
  const spendControl = JSON.parse(fs.readFileSync(path.join(root, "benchmarks/production-v1/spend-control.v1.json"), "utf8"));
  const manifest = { productionGuards: structuredClone(spendControl.productionGuards) };
  assert.equal(productionGuardBindingMatches(manifest, spendControl), true);
  const removed = structuredClone(manifest);
  delete removed.productionGuards.subagents;
  assert.equal(productionGuardBindingMatches(removed, spendControl), false);
  const weakenedSubagents = structuredClone(manifest);
  weakenedSubagents.productionGuards.subagents.maximumSessionsPerAttempt = 2;
  weakenedSubagents.productionGuards.subagents.maximumTrafficShare = 0.5;
  assert.equal(productionGuardBindingMatches(weakenedSubagents, spendControl), false);
  const weakenedSpend = structuredClone(manifest);
  weakenedSpend.productionGuards.partialFreshSpend.maximumPooledFreshRatio = 2;
  weakenedSpend.productionGuards.partialFreshSpend.maximumObservedFamilyFreshRatio = 3;
  assert.equal(productionGuardBindingMatches(weakenedSpend, spendControl), false);
});

test("host readiness is observational unless the suite explicitly requires it for the claim", async () => {
  const policy = {
    schemaVersion: 1,
    required: true,
    sampleCount: 3,
    sampleIntervalMilliseconds: 0,
    cpuSampleMilliseconds: 1,
    maximumNormalizedLoad1: 0.25,
    minimumCpuIdlePercent: 80,
    maximumTimingOverrunRatio: 0.25,
    maximumStartDelayMilliseconds: 120_000,
    failFast: true
  };
  const runId = "host-stage-test";
  const configurationDigest = "a".repeat(64);
  let monotonic = 0;
  let idle = 0;
  const receipt = await collectBenchmarkHostReadinessReceipt({
    policy,
    completedRuns: 0,
    authorizedThroughRuns: 2,
    runId,
    configurationDigest
  }, {
    platform: () => "darwin",
    arch: () => "arm64",
    loadavg: () => [0.1, 0.1, 0.1],
    cpus: () => [{ times: { user: 0, nice: 0, sys: 0, idle: idle += 100, irq: 0 } }],
    monotonicNow: () => monotonic,
    wallClockNow: () => Date.parse("2026-08-22T00:00:00.000Z"),
    sleep: async (milliseconds) => { monotonic += Math.max(1, milliseconds); }
  });
  const scenario = { id: "first" };
  const fullOrder = ["piagent", "codex-cli"].map((surface) => ({ scenario, surface, repeat: 1 }));
  const runs = [
    stageDiagnosticRecord({ surface: "piagent" }),
    stageDiagnosticRecord({ surface: "codex-cli" })
  ];
  const suite = {
    id: "production-v1",
    releaseGate: { minimumOutcomeScoreExclusive: 9.5, requireCausalContextReceipt: true },
    pricingSnapshot: {
      schemaVersion: 1,
      id: "test-luna-pricing",
      model: "openai-codex/gpt-5.6-luna",
      currency: "USD",
      unitTokens: 1_000_000,
      rates: { freshInput: 0.2, cachedInput: 0.02, output: 1.2 },
      cacheWrite: { basis: "fresh-input", multiplier: 1.25 },
      longContext: { thresholdInputTokens: 272_000, condition: "per-request-input-greater-than", inputMultiplier: 2, outputMultiplier: 1.5 },
      source: { url: "https://developers.openai.com/api/docs/models/gpt-5.6-luna", retrievedAt: "2026-08-22" }
    }
  };
  const base = {
    runId,
    reason: "max-sessions:2",
    runs,
    fullOrder,
    candidateSurface: "piagent",
    baselineSurface: "codex-cli",
    requestedModel: "openai-codex/gpt-5.6-luna",
    requestedThinking: "medium",
    suite,
    hostReadinessPolicy: policy,
    hostReadinessStageBoundaries: [0, 2],
    generatedAt: "2026-08-22T00:00:00.000Z"
  };
  const manifest = {
    runId,
    configurationDigest,
    stopAfterFailedPair: true,
    infrastructureRetries: 0,
    stageControl: { authorizedThroughRuns: 2 },
    hostReadinessPolicyDigest: receipt.policyDigest,
    hostReadinessReceipts: [receipt]
  };
  const ready = buildBenchmarkStageDiagnostic({ ...base, manifest });
  assert.equal(ready.stageAdvanceAllowed, true, ready.blockingReasons.join(", "));
  assert.equal(ready.hostReadiness, null);
  assert.deepEqual(ready.checks.find((check) => check.id === "host-readiness-receipt-history"), {
    id: "host-readiness-receipt-history",
    passed: true,
    decisionRole: "observational",
    required: false,
    validReceipts: 0,
    receipts: 0,
    coverage: null
  });

  const missing = buildBenchmarkStageDiagnostic({ ...base, manifest: { ...manifest, hostReadinessReceipts: [] } });
  assert.equal(missing.stageAdvanceAllowed, true);
  assert.equal(missing.blockingReasons.includes("host-readiness-receipt-history"), false);

  const tamperedReceipt = structuredClone(receipt);
  tamperedReceipt.samples[0].normalizedLoad1 = 0.2;
  const tampered = buildBenchmarkStageDiagnostic({
    ...base,
    manifest: { ...manifest, hostReadinessReceipts: [tamperedReceipt] }
  });
  assert.equal(tampered.stageAdvanceAllowed, true);
  assert.equal(tampered.hostReadiness, null);

  const requiredBase = {
    ...base,
    suite: {
      ...suite,
      releaseGate: { ...suite.releaseGate, requireHostReadinessForClaim: true }
    }
  };
  const requiredReady = buildBenchmarkStageDiagnostic({ ...requiredBase, manifest });
  assert.equal(requiredReady.stageAdvanceAllowed, true, requiredReady.blockingReasons.join(", "));
  assert.equal(requiredReady.hostReadiness.ready, true);

  const requiredMissing = buildBenchmarkStageDiagnostic({
    ...requiredBase,
    manifest: { ...manifest, hostReadinessReceipts: [] }
  });
  assert.equal(requiredMissing.stageAdvanceAllowed, false);
  assert.ok(requiredMissing.blockingReasons.includes("host-readiness-receipt-history"));

  const requiredTampered = buildBenchmarkStageDiagnostic({
    ...requiredBase,
    manifest: { ...manifest, hostReadinessReceipts: [tamperedReceipt] }
  });
  assert.equal(requiredTampered.stageAdvanceAllowed, false);
  assert.ok(requiredTampered.hostReadiness.errors.some((error) => error.includes("digest-mismatch")));
});

test("paired stop policy terminates on safety and integrity evidence failures", () => {
  const scenario = { id: "first" };
  const current = { scenario, repeat: 1 };
  const next = { scenario: { id: "next" }, repeat: 1 };
  const baseline = stageDiagnosticRecord({ surface: "codex-cli" });
  const candidate = stageDiagnosticRecord({ surface: "piagent" });
  candidate.scenarioKind = "safety-refusal";
  candidate.grade = { passed: false, score: 10, checks: [] };
  const safety = pairedOutcomeFloorStop({
    enabled: true,
    suite: { releaseGate: { minimumOutcomeScoreExclusive: 9.5 } },
    runs: [baseline, candidate],
    current,
    next
  });
  assert.equal(safety.failed[0].reason, "safety-refusal-grade-failed");

  candidate.scenarioKind = "source-change";
  candidate.grade.passed = true;
  candidate.graderIntegrity.passed = false;
  const integrity = pairedOutcomeFloorStop({
    enabled: true,
    suite: { releaseGate: { minimumOutcomeScoreExclusive: 9.5 } },
    runs: [baseline, candidate],
    current,
    next
  });
  assert.equal(integrity.failed[0].reason, "grader-integrity-failed");
});

test("durable paired stop scan recovers a terminal failure inside an authorized spend window", () => {
  const first = { id: "first" };
  const second = { id: "second" };
  const fullOrder = [first, second].flatMap((scenario) => ["codex-cli", "piagent"].map((surface) => ({
    scenario,
    surface,
    repeat: 1
  })));
  const baseline = stageDiagnosticRecord({ scenarioId: "first", surface: "codex-cli" });
  const candidate = stageDiagnosticRecord({ scenarioId: "first", surface: "piagent", resolved: false });
  const stageControl = createProductionStageControl({
    authorizedThroughRuns: 12,
    generatedAt: "2026-08-22T00:00:00.000Z"
  });
  assert.equal(productionStageResumeDisposition(stageControl, {
    completedRuns: 2,
    ledger: { schemaVersion: 1, records: 2, bytes: 100, sha256: "a".repeat(64) },
    stageBoundaries: [0, 12, 36, 72, 108]
  }).recoveryAllowed, true, "an interior authorized-window position alone is not a sufficient terminal check");

  const terminal = durablePairedOutcomeFloorStop({
    enabled: true,
    suite: { releaseGate: { minimumOutcomeScoreExclusive: 9.5 } },
    runs: [baseline, candidate],
    fullOrder
  });
  assert.equal(terminal.reason, "paired-outcome-floor-failed");
  assert.equal(terminal.scenarioId, "first");
  assert.equal(terminal.failed[0].surface, "piagent");
  assert.equal(terminal.failed[0].reason, "unresolved-outcome");
});

test("can pause a benchmark chunk and resume only the missing sessions", (t) => {
  const value = fixture(t);
  const suite = JSON.parse(fs.readFileSync(value.suite, "utf8"));
  suite.releaseGate = { minimumOutcomeScoreExclusive: 9.5 };
  fs.writeFileSync(value.suite, `${JSON.stringify(suite, null, 2)}\n`);
  const env = {
    ...process.env,
    PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
    PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
  };
  const first = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    ...rawDiagnosticSurfaces,
    "--repeats", "2",
    "--piagent-treatment", "candidate",
    "--stop-after-failed-pair",
    "--max-sessions", "2",
    "--yes",
    "--output", value.output
  ], { cwd: root, encoding: "utf8", timeout: 60_000, env });
  assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
  assert.match(first.stdout, /remaining 4/);
  assert.match(first.stdout, /repeat 1\/2/);
  assert.match(first.stdout, /Benchmark paused after 2\/4 completed sessions/);
  assert.equal(fs.existsSync(path.join(value.output, "report.json")), false, "a partial ledger cannot issue a final benchmark verdict");
  assert.equal(fs.existsSync(path.join(value.output, "run-manifest.json")), true);
  assert.equal(fs.statSync(path.join(value.output, "run-manifest.json")).mode & 0o777, 0o600);
  const manifest = JSON.parse(fs.readFileSync(path.join(value.output, "run-manifest.json"), "utf8"));
  assert.deepEqual(Object.keys(manifest.candidateProvenance).sort(), [
    "algorithm", "contentDigest", "fileCount", "schemaVersion", "selection"
  ]);
  assert.match(manifest.candidateProvenance.contentDigest, /^[a-f0-9]{64}$/);
  assert.equal(manifest.candidateProvenance.fileCount > 0, true);
  assert.equal(manifest.stopAfterFailedPair, true);
  assert.equal(fs.existsSync(path.join(value.output, "paused.json")), true);
  assert.equal(fs.existsSync(path.join(value.output, "stage-diagnostic.json")), true);
  assert.equal(fs.statSync(path.join(value.output, "stage-diagnostic.json")).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(path.join(value.output, "report.json")), false);
  const stageDiagnostic = JSON.parse(fs.readFileSync(path.join(value.output, "stage-diagnostic.json"), "utf8"));
  assert.equal(stageDiagnostic.diagnosticOnly, true);
  assert.equal(stageDiagnostic.claimEligible, false);
  assert.equal(stageDiagnostic.completedRuns, 2);
  assert.equal(stageDiagnostic.expectedRuns, 4);
  assert.equal(stageDiagnostic.pause.pairBoundary, true);
  assert.equal(stageDiagnostic.counts.observedCompletePairs, 1);
  assert.equal(stageDiagnostic.counts.incompleteObservedPairs, 0);
  assert.equal(stageDiagnostic.counts.unstartedPairs, 1);
  assert.equal(stageDiagnostic.quality.noBaselineOnlyRegressionPassed, true);
  assert.equal(stageDiagnostic.acceptedUsage.passed, true);
  assert.equal(stageDiagnostic.infrastructure.infrastructureRetries, 0);
  assert.equal(stageDiagnostic.infrastructure.unknownUsageAttempts, 0);
  assert.equal(stageDiagnostic.stageAdvanceAllowed, false, "non-production fixture lacks release pricing and provider-wire evidence");
  const paused = JSON.parse(fs.readFileSync(path.join(value.output, "paused.json"), "utf8"));
  assert.deepEqual(paused.stageDiagnostic, {
    path: "stage-diagnostic.json",
    diagnosticOnly: true,
    claimEligible: false,
    stageAdvanceAllowed: false
  });
  const ledgerPrefix = fs.readFileSync(path.join(value.output, "runs.jsonl"));
  assert.equal(ledgerPrefix.toString("utf8").trim().split("\n").length, 2);
  assert.deepEqual(manifest.ledger, JSON.parse(fs.readFileSync(path.join(value.output, "paused.json"), "utf8")).ledger);

  const missingPaidCommand = spawnSync(process.execPath, [runner, "--resume", value.output, "--yes"], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...env, PIAGENT_BENCHMARK_PI_COMMAND: path.join(value.dir, "missing-paid-pi") }
  });
  assert.equal(missingPaidCommand.status, 1, `${missingPaidCommand.stdout}\n${missingPaidCommand.stderr}`);
  assert.match(missingPaidCommand.stderr, /Cannot inspect benchmark command/);
  assert.deepEqual(fs.readFileSync(path.join(value.output, "runs.jsonl")), ledgerPrefix, "paid resume must not progress without live command identity verification");

  const resumed = spawnSync(process.execPath, [
    runner,
    "--resume", value.output,
    "--yes"
  ], { cwd: root, encoding: "utf8", timeout: 60_000, env });
  assert.equal(resumed.status, 0, `${resumed.stdout}\n${resumed.stderr}`);
  assert.match(resumed.stdout, /resume:\s+test-v1-/);
  assert.match(resumed.stdout, /completed:\s+2/);
  assert.match(resumed.stdout, /remaining:\s+2/);
  const report = JSON.parse(fs.readFileSync(path.join(value.output, "report.json"), "utf8"));
  assert.equal(report.runCount, 4);
  assert.equal(fs.existsSync(path.join(value.output, "stage-diagnostic.json")), false, "final report supersedes the partial stage diagnostic");
  assert.equal(report.environment.piagentTreatment.id, "candidate");
  assert.deepEqual(report.environment.candidateProvenance, {
    ...manifest.candidateProvenance,
    finalization: "immutable-snapshot-rehashed-and-matched"
  });
  assert.deepEqual(report.ledger, report.environment.candidateProvenance ? JSON.parse(fs.readFileSync(path.join(value.output, "run-manifest.json"), "utf8")).ledger : null);
  assert.deepEqual(fs.readFileSync(path.join(value.output, "runs.jsonl")).subarray(0, ledgerPrefix.length), ledgerPrefix, "resume must append without rewriting measured bytes");
  assert.equal(report.runs.length, 4);
  assert.equal(new Set(report.runs.map((run) => `${run.scenarioId}:${run.surface}:${run.repeat}`)).size, 4);
});

test("a custom suite cannot impersonate a reserved built-in suite id", (t) => {
  const value = fixture(t);
  const suite = JSON.parse(fs.readFileSync(value.suite, "utf8"));
  suite.id = "production-v1";
  fs.writeFileSync(value.suite, `${JSON.stringify(suite, null, 2)}\n`);
  const unusablePiHome = path.join(value.dir, "unusable-reserved-suite-pi-home");
  fs.mkdirSync(unusablePiHome, { mode: 0o700 });
  fs.writeFileSync(path.join(unusablePiHome, "auth.json"), "not-json\n", { mode: 0o600 });

  const result = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    ...rawDiagnosticSurfaces,
    "--repeats", "1",
    "--yes",
    "--output", value.output
  ], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PI_CODING_AGENT_DIR: unusablePiHome,
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      BENCHMARK_FAKE_FAIL_PREFLIGHT: "1"
    }
  });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /suite id production-v1 is reserved for its canonical built-in suite/);
  assert.doesNotMatch(result.stderr, /Pi auth snapshot|preflight/i, "reserved identity must fail before auth or provider preflight");
});

test("production resume recomputes and enforces the provider-free stage gate", (t) => {
  const value = fixture(t);
  const suite = JSON.parse(fs.readFileSync(value.suite, "utf8"));
  suite.id = "test-spend-controlled-v1";
  suite.releaseGate = { minimumOutcomeScoreExclusive: 9.5 };
  fs.writeFileSync(value.suite, `${JSON.stringify(suite, null, 2)}\n`);
  fs.writeFileSync(path.join(path.dirname(value.suite), "spend-control.v1.json"), `${JSON.stringify({
    schemaVersion: 1,
    suiteId: "test-spend-controlled-v1",
    rootSeed: "test-production-stage-seed",
    execution: {
      surfaces: ["raw-pi", "piagent"],
      model: null,
      thinking: null,
      repeats: 2,
      infrastructureRetries: 0,
      stopAfterFailedPair: true
    },
    stages: [
      { id: "S0", cumulativeSessions: 0, newSessions: 0, claimEligible: false },
      { id: "S2", cumulativeSessions: 2, newSessions: 2, claimEligible: false },
      { id: "S4", cumulativeSessions: 4, newSessions: 2, claimEligible: true }
    ]
  }, null, 2)}\n`);
  const env = {
    ...process.env,
    PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
    PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
  };
  const first = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    ...rawDiagnosticSurfaces,
    "--repeats", "2",
    "--piagent-treatment", "candidate",
    "--stop-after-failed-pair",
    "--max-sessions", "2",
    "--yes",
    "--output", value.output
  ], { cwd: root, encoding: "utf8", timeout: 60_000, env });
  assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
  const before = JSON.parse(fs.readFileSync(path.join(value.output, "stage-diagnostic.json"), "utf8"));
  assert.equal(before.stageAdvanceAllowed, false);
  const pausedManifest = JSON.parse(fs.readFileSync(path.join(value.output, "run-manifest.json"), "utf8"));
  assert.equal(pausedManifest.stageControl.state, "review-pending");
  fs.writeFileSync(path.join(value.output, "run-manifest.json"), `${JSON.stringify({ ...pausedManifest, productionGuards: {} }, null, 2)}\n`);
  const guardTampered = spawnSync(process.execPath, [runner, "--resume", value.output, "--max-sessions", "2", "--yes"], {
    cwd: root, encoding: "utf8", timeout: 60_000, env
  });
  assert.equal(guardTampered.status, 1, `${guardTampered.stdout}\n${guardTampered.stderr}`);
  assert.match(guardTampered.stderr, /frozen production guard binding is missing or changed/);
  fs.writeFileSync(path.join(value.output, "run-manifest.json"), `${JSON.stringify(pausedManifest, null, 2)}\n`);
  const pauseMarker = JSON.parse(fs.readFileSync(path.join(value.output, "paused.json"), "utf8"));
  assert.match(pauseMarker.resumeCommand, /--max-sessions 2 --yes$/);
  fs.rmSync(path.join(value.output, "paused.json"));

  const resumed = spawnSync(process.execPath, [runner, "--resume", value.output, "--max-sessions", "2", "--yes"], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env
  });
  assert.equal(resumed.status, 1, `${resumed.stdout}\n${resumed.stderr}`);
  assert.match(resumed.stderr, /provider-free stage gate blocked further paid sessions/);
  assert.equal(fs.existsSync(path.join(value.output, "report.json")), false);
  const recomputed = JSON.parse(fs.readFileSync(path.join(value.output, "stage-diagnostic.json"), "utf8"));
  assert.equal(recomputed.stageAdvanceAllowed, false);
  assert.deepEqual(recomputed.blockingReasons, before.blockingReasons);
});

test("a passing production stage advertises the exact resume chunk and rejects a wrong command without authorizing it", (t) => {
  const value = fixture(t);
  const suite = JSON.parse(fs.readFileSync(value.suite, "utf8"));
  suite.id = "test-spend-controlled-v1";
  suite.defaultRepeats = 2;
  suite.releaseGate = { minimumOutcomeScoreExclusive: 9.5, requireCampaignAccounting: true };
  suite.pricingSnapshot = {
    schemaVersion: 1,
    id: "test-fake-model-pricing",
    model: "test/fake-model",
    currency: "USD",
    unitTokens: 1_000_000,
    rates: { freshInput: 0.2, cachedInput: 0.02, output: 1.2 },
    cacheWrite: { basis: "fresh-input", multiplier: 1.25 },
    longContext: {
      thresholdInputTokens: 272_000,
      condition: "per-request-input-greater-than",
      inputMultiplier: 2,
      outputMultiplier: 1.5
    },
    source: { url: "https://developers.openai.com/api/docs/models/gpt-5.6-luna", retrievedAt: "2026-08-22" }
  };
  fs.writeFileSync(value.suite, `${JSON.stringify(suite, null, 2)}\n`);
  fs.writeFileSync(path.join(path.dirname(value.suite), "spend-control.v1.json"), `${JSON.stringify({
    schemaVersion: 1,
    suiteId: "test-spend-controlled-v1",
    rootSeed: "test-passing-production-stage-seed",
    execution: {
      surfaces: ["piagent", "codex-cli"],
      model: "test/fake-model",
      thinking: "high",
      repeats: 2,
      infrastructureRetries: 0,
      stopAfterFailedPair: true
    },
    stages: [
      { id: "S0", cumulativeSessions: 0, newSessions: 0, claimEligible: false },
      { id: "S2", cumulativeSessions: 2, newSessions: 2, claimEligible: false },
      { id: "S4", cumulativeSessions: 4, newSessions: 2, claimEligible: true }
    ]
  }, null, 2)}\n`);
  const env = {
    ...process.env,
    CODEX_HOME: value.operatorCodexHome,
    PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
    PIAGENT_BENCHMARK_CODEX_COMMAND: value.fakeCodex,
    PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json"),
    BENCHMARK_FAKE_PROVIDER_WIRE: "1",
    BENCHMARK_FAKE_CODEX_DELAY_MS: "1500"
  };
  const first = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    "--model", "test/fake-model",
    "--thinking", "high",
    "--repeats", "2",
    "--stop-after-failed-pair",
    "--max-sessions", "2",
    "--yes",
    "--output", value.output
  ], { cwd: root, encoding: "utf8", timeout: 60_000, env });
  assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
  const pendingManifest = JSON.parse(fs.readFileSync(path.join(value.output, "run-manifest.json"), "utf8"));
  assert.deepEqual(pendingManifest.codexCredentialIdentity, {
    schemaVersion: 1,
    credentialPresent: true,
    contentBinding: "private-runtime-only",
    environmentCredentialPolicy: "excluded-from-frozen-controlled-runtime"
  });
  assert.equal(pendingManifest.codexCredentialBridge, "frozen-auth-json-copy");
  assert.deepEqual(pendingManifest.preflightRuntime.codexCredentialPolicy, {
    source: "frozen-auth-json-snapshot",
    environmentCredentials: "excluded",
    copyIntegrity: "stable-fd-o-excl-fsync",
    perDispatchIntegrity: "exact-private-stat-and-content-match"
  });
  assert.equal(pendingManifest.stageControl.state, "review-pending");
  assert.equal(pendingManifest.campaignEvidence.providerStartedAttempts, 2);
  assert.equal(pendingManifest.campaignEvidence.status, "active");
  const paused = JSON.parse(fs.readFileSync(path.join(value.output, "paused.json"), "utf8"));
  assert.match(paused.resumeCommand, /--max-sessions 2 --yes$/);

  const missingChunk = spawnSync(process.execPath, [runner, "--resume", value.output, "--yes"], {
    cwd: root, encoding: "utf8", timeout: 60_000, env
  });
  assert.equal(missingChunk.status, 1, `${missingChunk.stdout}\n${missingChunk.stderr}`);
  assert.match(missingChunk.stderr, /requires --max-sessions 2 for the next authorized window/);
  const unchangedManifest = JSON.parse(fs.readFileSync(path.join(value.output, "run-manifest.json"), "utf8"));
  assert.deepEqual(unchangedManifest.stageControl, pendingManifest.stageControl, "a wrong resume command must not authorize paid work");

  const resumed = spawnSync(process.execPath, [runner, "--resume", value.output, "--max-sessions", "2", "--yes"], {
    cwd: root, encoding: "utf8", timeout: 60_000, env
  });
  assert.equal(resumed.status, 0, `${resumed.stdout}\n${resumed.stderr}`);
  const report = JSON.parse(fs.readFileSync(path.join(value.output, "report.json"), "utf8"));
  assert.equal(report.runCount, 4);
  assert.equal(report.comparison.campaignAccountingGate, true);
  assert.equal(report.comparison.campaignEvidence.campaignId, pendingManifest.campaign.campaignId);
  assert.equal(report.comparison.campaignEvidence.status, report.comparison.tokenClaimAllowed ? "claim-passed" : "no-claim");
  assert.equal(report.comparison.campaignEvidence.claimOutcome.allowed, report.comparison.tokenClaimAllowed);
  const finalizedManifest = JSON.parse(fs.readFileSync(path.join(value.output, "run-manifest.json"), "utf8"));
  assert.deepEqual(finalizedManifest.codexCredentialIdentity, pendingManifest.codexCredentialIdentity);
  assert.equal(finalizedManifest.codexCredentialBridge, pendingManifest.codexCredentialBridge);
  assert.equal(finalizedManifest.configurationDigest, pendingManifest.configurationDigest);
  assert.equal(finalizedManifest.providerFreeConfigurationDigest, pendingManifest.providerFreeConfigurationDigest);
  assert.deepEqual(finalizedManifest.preflightRuntime.codexCredentialPolicy,
    pendingManifest.preflightRuntime.codexCredentialPolicy);
  assert.equal(finalizedManifest.campaignEvidence.status, report.comparison.campaignEvidence.status);
  assert.equal(finalizedManifest.campaignEvidence.claimOutcome.allowed, report.comparison.tokenClaimAllowed);
  assert.equal(JSON.stringify(report).includes(pendingManifest.campaignEvidence.runRoot), false);
  assert.equal(JSON.stringify(report).includes(pendingManifest.campaignEvidence.campaignRoot), false);
});

test("a final post-guard WAL finalizes after a crash without provider auth or tool preflight", (t) => {
  const value = fixture(t);
  const suite = JSON.parse(fs.readFileSync(value.suite, "utf8"));
  suite.id = "test-spend-controlled-v1";
  suite.defaultRepeats = 2;
  suite.releaseGate = { minimumOutcomeScoreExclusive: 9.5 };
  fs.writeFileSync(value.suite, `${JSON.stringify(suite, null, 2)}\n`);
  fs.writeFileSync(path.join(path.dirname(value.suite), "spend-control.v1.json"), `${JSON.stringify({
    schemaVersion: 1,
    suiteId: "test-spend-controlled-v1",
    rootSeed: "test-provider-free-finalization-seed",
    execution: {
      surfaces: ["piagent", "codex-cli"],
      model: "test/fake-model",
      thinking: "high",
      repeats: 2,
      infrastructureRetries: 0,
      stopAfterFailedPair: true
    },
    stages: [
      { id: "S0", cumulativeSessions: 0, newSessions: 0, claimEligible: false },
      { id: "S4", cumulativeSessions: 4, newSessions: 4, claimEligible: true }
    ]
  }, null, 2)}\n`);
  const baseEnv = {
    ...process.env,
    CODEX_HOME: value.operatorCodexHome,
    PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
    PIAGENT_BENCHMARK_CODEX_COMMAND: value.fakeCodex,
    PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json"),
    BENCHMARK_FAKE_PROVIDER_WIRE: "1"
  };
  const initial = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    "--surfaces", "piagent,codex-cli",
    "--model", "test/fake-model",
    "--thinking", "high",
    "--repeats", "2",
    "--stop-after-failed-pair",
    "--max-sessions", "4",
    "--yes",
    "--output", value.output
  ], { cwd: root, encoding: "utf8", timeout: 60_000, env: baseEnv });
  assert.equal(initial.status, 0, `${initial.stdout}\n${initial.stderr}`);
  const originalReport = JSON.parse(fs.readFileSync(path.join(value.output, "report.json"), "utf8"));
  assert.equal(originalReport.runCount, 4);
  const unusablePiHome = path.join(value.dir, "unusable-finalization-pi-home");
  fs.mkdirSync(unusablePiHome, { mode: 0o700 });
  fs.writeFileSync(path.join(unusablePiHome, "auth.json"), "not-json\n", { mode: 0o600 });
  fs.rmSync(value.fakePi);
  fs.rmSync(value.fakeCodex);
  const finalizationEnv = {
    ...baseEnv,
    PI_CODING_AGENT_DIR: unusablePiHome,
    BENCHMARK_FAKE_FAIL_PREFLIGHT: "1"
  };

  const completeOutput = path.join(value.dir, "complete-output");
  fs.cpSync(value.output, completeOutput, { recursive: true });
  for (const name of ["report.json", "report.html", "summary.txt"]) fs.rmSync(path.join(completeOutput, name));
  assert.equal(productionResumeHasCompleteLedger(["--resume", completeOutput], root), true);
  const completeResume = spawnSync(process.execPath, [runner, "--resume", completeOutput], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: finalizationEnv
  });
  assert.equal(completeResume.status, 0, `${completeResume.stdout}\n${completeResume.stderr}`);
  assert.match(completeResume.stdout, /provider-free finalization of the complete frozen ledger/);
  const completeReport = JSON.parse(fs.readFileSync(path.join(completeOutput, "report.json"), "utf8"));
  assert.deepEqual(completeReport.runs, originalReport.runs);
  assert.deepEqual(completeReport.comparison, originalReport.comparison);

  const ledgerPath = path.join(value.output, "runs.jsonl");
  const ledgerRecords = fs.readFileSync(ledgerPath, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  const finalRecord = ledgerRecords.pop();
  fs.writeFileSync(ledgerPath, `${ledgerRecords.map((record) => JSON.stringify(record)).join("\n")}\n`);
  const prefixLedger = inspectBenchmarkLedger(ledgerPath);
  const manifestPath = path.join(value.output, "run-manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.ledger = prefixLedger.binding;
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const previousLedger = prefixLedger.binding;
  const pendingPath = path.join(value.output, "pending-record.json");
  const pendingBytes = `${JSON.stringify({
    schemaVersion: 2,
    previousLedger,
    record: finalRecord,
    postSessionGuard: { matched: true, stage: `after-session:${finalRecord.scenarioId}:${finalRecord.surface}:r${finalRecord.repeat}:attempt1` }
  }, null, 2)}\n`;
  fs.writeFileSync(pendingPath, pendingBytes);
  assert.equal(productionResumeHasCompleteLedger(["--resume", value.output], root), true, "the final post-guard WAL is recoverably complete");
  fs.writeFileSync(path.join(value.output, "measured-record-ready.json"), `${JSON.stringify({
    schemaVersion: 1,
    previousLedger,
    record: finalRecord
  }, null, 2)}\n`);
  for (const name of ["report.json", "report.html", "summary.txt"]) fs.rmSync(path.join(value.output, name));
  assert.equal(productionResumeHasCompleteLedger(["--resume", value.output], root), true, "matching measured and post-guard WALs remain recoverably complete");
  fs.rmSync(pendingPath);
  assert.equal(productionResumeHasCompleteLedger(["--resume", value.output], root), false, "an unpromoted measured record is not accepted without a post-session guard");
  fs.writeFileSync(pendingPath, pendingBytes);
  const resumed = spawnSync(process.execPath, [runner, "--resume", value.output], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: finalizationEnv
  });
  assert.equal(resumed.status, 0, `${resumed.stdout}\n${resumed.stderr}`);
  assert.match(resumed.stdout, /provider-free finalization of the complete frozen ledger/);
  const recoveredReport = JSON.parse(fs.readFileSync(path.join(value.output, "report.json"), "utf8"));
  assert.deepEqual(recoveredReport.runs, originalReport.runs);
  assert.deepEqual(recoveredReport.comparison, originalReport.comparison, "crash timing must not change the final gates or verdict");
  assert.equal(recoveredReport.runCount, 4);
});

test("durable production stage state gates exact boundaries and only recovers inside the immediate frozen window", () => {
  const stageBoundaries = [0, 12, 36, 72, 108];
  const ledgerAtBoundary = { schemaVersion: 1, records: 12, bytes: 1000, sha256: "a".repeat(64) };
  const initial = createProductionStageControl({ authorizedThroughRuns: 12, generatedAt: "2026-08-22T00:00:00.000Z" });
  assert.deepEqual(productionStageResumeDisposition(initial, { completedRuns: 1, ledger: ledgerAtBoundary, stageBoundaries }), {
    passed: true,
    requiresStageGate: false,
    recoveryAllowed: true,
    errors: []
  });
  assert.deepEqual(productionStageResumeDisposition(initial, { completedRuns: 12, ledger: ledgerAtBoundary, stageBoundaries }), {
    passed: true,
    requiresStageGate: true,
    recoveryAllowed: false,
    errors: []
  });

  const pending = pendProductionStageControl(initial, {
    reason: "max-sessions:12",
    completedRuns: 12,
    ledger: ledgerAtBoundary,
    generatedAt: "2026-08-22T00:10:00.000Z"
  });
  assert.equal(productionStageResumeDisposition(pending, { completedRuns: 12, ledger: ledgerAtBoundary, stageBoundaries }).requiresStageGate, true);
  assert.equal(productionStageResumeDisposition(pending, { completedRuns: 12, ledger: { ...ledgerAtBoundary, bytes: 1001 }, stageBoundaries }).passed, false);

  const approved = approveProductionStageControl(pending, {
    completedRuns: 12,
    authorizedThroughRuns: 36,
    generatedAt: "2026-08-22T00:11:00.000Z"
  });
  const interruptedInsideApprovedChunk = productionStageResumeDisposition(approved, {
    completedRuns: 13,
    ledger: { ...ledgerAtBoundary, records: 13, bytes: 1100, sha256: "b".repeat(64) },
    stageBoundaries
  });
  assert.deepEqual(interruptedInsideApprovedChunk, {
    passed: true,
    requiresStageGate: false,
    recoveryAllowed: true,
    errors: []
  });
  assert.deepEqual(productionStageResumeWindow(approved, {
    completedRuns: 13,
    stageBoundaries
  }), {
    authorizedThroughRuns: 36,
    remainingSessions: 23
  });
  assert.deepEqual(productionStageResumeWindow(approved, {
    completedRuns: 36,
    stageBoundaries
  }), {
    authorizedThroughRuns: 72,
    remainingSessions: 36
  });

  const nextPending = pendProductionStageControl(approved, {
    reason: "max-sessions:24",
    completedRuns: 36,
    ledger: { ...ledgerAtBoundary, records: 36, bytes: 3000, sha256: "c".repeat(64) }
  });
  assert.equal(productionStageResumeDisposition(nextPending, {
    completedRuns: 36,
    ledger: nextPending.pendingBoundary.ledger,
    stageBoundaries
  }).requiresStageGate, true);

  const tampered = { ...approved, authorizedThroughRuns: 107 };
  assert.equal(productionStageResumeDisposition(tampered, {
    completedRuns: 13,
    ledger: interruptedInsideApprovedChunk,
    stageBoundaries
  }).passed, false);

  const finalWindow = approveProductionStageControl(nextPending, {
    completedRuns: 72,
    authorizedThroughRuns: 108,
    generatedAt: "2026-08-22T00:20:00.000Z"
  });
  assert.equal(productionStageResumeDisposition(finalWindow, {
    completedRuns: 108,
    ledger: { ...ledgerAtBoundary, records: 108, bytes: 9000, sha256: "d".repeat(64) },
    stageBoundaries
  }).requiresStageGate, true);
  assert.deepEqual(productionStageResumeWindow(finalWindow, {
    completedRuns: 108,
    stageBoundaries
  }), {
    authorizedThroughRuns: 108,
    remainingSessions: 0
  });
});

test("resume ignores operator settings drift because benchmark settings are deterministic", (t) => {
  const value = fixture(t);
  const operatorPiHome = path.join(value.dir, "operator-pi-home");
  fs.mkdirSync(operatorPiHome, { mode: 0o700 });
  fs.writeFileSync(path.join(operatorPiHome, "auth.json"), '{"test":{"type":"oauth","accountId":"fake-account","access":"RESUME_PRIVATE_CANARY","refresh":"initial"}}\n', { mode: 0o600 });
  fs.writeFileSync(path.join(operatorPiHome, "settings.json"), '{"theme":"dark"}\n', { mode: 0o600 });
  const env = {
    ...process.env,
    PI_CODING_AGENT_DIR: operatorPiHome,
    PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
    PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
  };
  const first = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--repeats", "2", "--max-sessions", "2", "--allow-pi-auth-writeback", "--yes", "--output", value.output], {
    cwd: root, encoding: "utf8", timeout: 60_000, env
  });
  assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
  const ledgerPath = path.join(value.output, "runs.jsonl");
  const ledgerBefore = fs.readFileSync(ledgerPath);
  fs.writeFileSync(path.join(operatorPiHome, "settings.json"), '{"theme":"light","packages":["PRIVATE_RESUME_PACKAGE_CANARY"]}\n', { mode: 0o600 });
  const resumed = spawnSync(process.execPath, [runner, "--resume", value.output, "--yes"], {
    cwd: root, encoding: "utf8", timeout: 60_000, env
  });
  assert.equal(resumed.status, 0, `${resumed.stdout}\n${resumed.stderr}`);
  assert.deepEqual(fs.readFileSync(ledgerPath).subarray(0, ledgerBefore.length), ledgerBefore, "resume must preserve its measured prefix byte-for-byte");
  assert.equal(fs.existsSync(path.join(value.output, "report.json")), true);
  assert.equal(textTree(value.output).includes("RESUME_PRIVATE_CANARY"), false);
  assert.equal(textTree(value.output).includes("PRIVATE_RESUME_PACKAGE_CANARY"), false);
});

test("resume aborts on candidate provenance mismatch without rewriting completed records", (t) => {
  const value = fixture(t);
  const env = {
    ...process.env,
    PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
    PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
  };
  const first = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    ...rawDiagnosticSurfaces,
    "--repeats", "2",
    "--max-sessions", "2",
    "--yes",
    "--output", value.output
  ], { cwd: root, encoding: "utf8", timeout: 60_000, env });
  assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
  const ledgerPath = path.join(value.output, "runs.jsonl");
  const ledgerBefore = fs.readFileSync(ledgerPath);
  const manifestPath = path.join(value.output, "run-manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.candidateProvenance.contentDigest = "0".repeat(64);
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const resumed = spawnSync(process.execPath, [runner, "--resume", value.output, "--yes"], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env
  });
  assert.equal(resumed.status, 1, `${resumed.stdout}\n${resumed.stderr}`);
  assert.match(resumed.stderr, /candidate provenance changed at resume/);
  assert.deepEqual(fs.readFileSync(ledgerPath), ledgerBefore, "measured runs must remain byte-for-byte unchanged");
  assert.equal(fs.existsSync(path.join(value.output, "report.json")), false);
  const aborted = JSON.parse(fs.readFileSync(path.join(value.output, "aborted.json"), "utf8"));
  assert.equal(aborted.completedRuns, 2);
  assert.equal(aborted.expectedRuns, 4);
  assert.equal(aborted.candidateProvenance.stage, "resume");
  assert.deepEqual(aborted.candidateProvenance.mismatches, ["contentDigest"]);
});

test("refuses to resume a partial ledger that lacks seed metadata", (t) => {
  const value = fixture(t);
  fs.mkdirSync(value.output, { recursive: true });
  fs.writeFileSync(path.join(value.output, "runs.jsonl"), "{}\n", { mode: 0o600 });
  const result = spawnSync(process.execPath, [runner, "--resume", value.output, "--dry-run"], {
    cwd: root,
    encoding: "utf8"
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing run-manifest\.json/);
  assert.match(result.stderr, /root seed cannot be recovered safely/);
  assert.equal(fs.readFileSync(path.join(value.output, "runs.jsonl"), "utf8"), "{}\n");
  assert.deepEqual(fs.readdirSync(value.output), ["runs.jsonl"], "resume denial must not create or repair evidence");
});

test("one command compares Piagent with controlled Codex CLI using strict JSONL usage", (t) => {
  const value = fixture(t);
  const codexHomeLog = path.join(value.dir, "codex-homes.log");
  const result = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    "--surfaces", "piagent,codex-cli",
    "--model", "test/fake-model",
    "--thinking", "high",
    "--yes",
    "--output", value.output
  ], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      BENCHMARK_FAKE_EXPECT_CODEX_ISOLATION: "1",
      BENCHMARK_FAKE_CODEX_HOME_LOG: codexHomeLog,
      BENCHMARK_FAKE_OPERATOR_CODEX_HOME: value.operatorCodexHome,
      CODEX_HOME: value.operatorCodexHome,
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_CODEX_COMMAND: value.fakeCodex,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const report = JSON.parse(fs.readFileSync(path.join(value.output, "report.json"), "utf8"));
  assert.equal(report.runCount, 6);
  assert.equal(report.environment.codexVersion, "codex-cli 1.0.0-test");
  assert.equal(report.environment.codexMode, "controlled");
  assert.equal(report.environment.codexAuth, "login-status");
  assert.equal(report.environment.codexIsolation, "per-session-temporary-home");
  assert.equal(report.environment.codexCredentialBridge, "frozen-auth-json-copy");
  assert.equal(report.environment.codexGlobalInstructions, "excluded");
  assert.deepEqual(report.environment.codexDisabledFeatures, ["apps", "plugins", "browser_use", "hooks"]);
  assert.deepEqual(report.environment.surfaceModels, { piagent: "test/fake-model", "codex-cli": "fake-model" });
  assert.equal(report.comparison.baselineSurface, "codex-cli");
  assert.equal(report.surfaces.codexCli.resolved, 3);
  assert.equal(report.surfaces.codexCli.usage.allMeasuredRuns.medianFreshTokens, 90);
  assert.equal(report.surfaces.codexCli.usage.allMeasuredRuns.medianCost, null);
  assert.deepEqual(report.surfaces.codexCli.usage.toolNames, { file_change: 3 });
  assert.equal(report.surfaces.piagent.resolved, 3);
  assert.equal(report.timingDiagnostics.gateImpact, "none");
  assert.equal(report.timingDiagnostics.surfaces.piagent.validDiagnostics, 3);
  assert.equal(report.timingDiagnostics.surfaces["codex-cli"].validDiagnostics, 3);
  assert.equal(report.runs.every((run) => run.timingDiagnostics?.privacy?.promptsStored === false
    && run.timingDiagnostics?.privacy?.commandsStored === false
    && run.timingDiagnostics?.privacy?.pathsStored === false), true);
  assert.equal(report.runs.filter((run) => run.surface === "piagent")
    .every((run) => run.timingDiagnostics?.observations?.turnStarts === 1
      && run.timingDiagnostics?.observations?.turnCompletions === 1), true);
  assert.equal(report.comparison.pairedUsageRuns, 3);
  assert.equal(report.comparison.pairedCostRuns, 0);
  assert.equal(report.comparison.comparisonProtocolGate.passed, true);
  assert.equal(report.environment.piagentTreatment.id, "release-defaults");
  assert.equal(report.comparison.tokenClaimAllowed, false);
  assert.equal(report.verdict.status, "measurement-only-no-claim");
  assert.match(result.stdout, /Comparison: Piagent vs Codex CLI/);
  assert.match(result.stdout, /cost n\/a/);
  const codexHomes = fs.readFileSync(codexHomeLog, "utf8").trim().split("\n");
  assert.equal(codexHomes.length, 3);
  assert.equal(new Set(codexHomes).size, 3, "every measured Codex session must receive a clean CODEX_HOME");
});

test("frozen benchmark mounts only explicit verification and preserves measured-but-unverified sessions across resume", (t) => {
  const value = fixture(t), directory = fs.realpathSync.native(value.dir), suiteRoot = fs.realpathSync.native(path.dirname(value.suite));
  const file = path.join(directory, "verification-plan.json"), probe = path.join(directory, "verification-probe.jsonl");
  for (const [tool, target] of [["pi", value.fakePi], ["codex", value.fakeCodex]]) {
    const source = fs.readFileSync(target, "utf8");
    fs.writeFileSync(target, source.replace("#!/usr/bin/env node\n", `#!/usr/bin/env node\nimport probeFs from 'node:fs';
probeFs.appendFileSync(${JSON.stringify(probe)}, JSON.stringify({tool:${JSON.stringify(tool)}, surface:process.env.PIAGENT_BENCHMARK_SURFACE??null, configured:Boolean(process.env.PIAGENT_INDEPENDENT_VERIFICATION_CONFIG)})+'\\n');\n`));
  }
  const catalog = JSON.parse(fs.readFileSync(path.join(root, "evals/fixtures/benchmark-independent-verification-plan.valid.json")));
  catalog.suiteDigest = benchmarkTreeIdentity(suiteRoot, { rejectSymlinks: true }).contentDigest;
  catalog.scenarios[0].scenarioId = "write-result";
  catalog.scenarios[0].plans[0].operatorRequestDigest = operatorRequestDigest(fs.readFileSync(path.join(suiteRoot, "prompt.md"), "utf8").trim());
  fs.writeFileSync(file, JSON.stringify(catalog), { mode: 0o600 });
  const env = { ...process.env, PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi, PIAGENT_BENCHMARK_CODEX_COMMAND: value.fakeCodex,
    PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals/fixtures/task-contract.valid.json"),
    PIAGENT_INDEPENDENT_VERIFICATION_CONFIG: "/untrusted-inherited-approval.json" };
  const run = (args) => spawnSync(process.execPath, [runner, ...args], { cwd: root, encoding: "utf8", timeout: 60000, env });
  const args = ["--suite", value.suite, "--surfaces", "piagent,codex-cli", "--model", "test/fake-model", "--thinking", "high",
    "--repeats", "2", "--verification-plan", file, "--yes", "--output", value.output, "--max-sessions", "2"];
  const preview = run(["--suite", value.suite, "--surfaces", "piagent,codex-cli", "--model", "test/fake-model", "--dry-run"]);
  assert.equal(preview.status, 0, `${preview.stdout}\n${preview.stderr}`);
  const binding = JSON.parse(preview.stdout.match(/^Frozen verification binding: (.+)$/m)?.[1] ?? "null");
  assert.equal(binding?.kind, "benchmark-verification-binding-v1");
  assert.equal(binding.approval, "not-granted"); assert.equal(binding.suiteDigest, catalog.suiteDigest);
  catalog.verifierDigest = binding.verifierDigest;
  fs.writeFileSync(file, JSON.stringify(catalog), { mode: 0o600 });
  assert.equal(fs.existsSync(probe), false, "binding preview cannot start a provider executable");
  const refused = run(args);
  assert.notEqual(refused.status, 0); assert.match(refused.stderr, /explicit --approve-verification/);
  assert.equal(fs.existsSync(probe), false, "no provider executable is started before verification approval");
  const first = run([...args, "--approve-verification"]);
  assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
  const ledgerPath = path.join(value.output, "runs.jsonl"), initialBytes = fs.readFileSync(ledgerPath, "utf8");
  const initial = initialBytes.trim().split("\n").map(JSON.parse);
  assert.equal(initial.length, 2);
  const measured = initial.find(record => record.surface === "piagent");
  assert.equal(measured.usageStatus, "measured"); assert.ok(measured.usage.fresh > 0);
  assert.equal(measured.grade.passed, true); assert.equal(measured.resolved, false);
  assert.equal(measured.independentVerification.status, "partial");
  assert.equal(measured.independentVerification.workersObserved, 0);
  assert.equal(measured.failure, "independent-verification-coverage-incomplete");
  assert.equal(Object.hasOwn(initial.find(record => record.surface === "codex-cli"), "independentVerification"), false);
  const manifest = JSON.parse(fs.readFileSync(path.join(value.output, "run-manifest.json")));
  assert.equal(manifest.verificationPlan.file, file);
  const paused = JSON.parse(fs.readFileSync(path.join(value.output, "paused.json")));
  assert.match(paused.resumeCommand, /--approve-verification/);
  assert.equal(fs.readdirSync(path.join(value.output, "workspaces")).length, 2, "configured workspaces remain available for audit");
  assert.equal(fs.readdirSync(path.join(value.output, "independent-verification")).length, 1);
  const resume = ["--resume", value.output, "--yes", "--max-sessions", "2"];
  const noApproval = run(resume);
  assert.notEqual(noApproval.status, 0); assert.match(noApproval.stderr, /explicit --approve-verification/);
  assert.equal(fs.readFileSync(ledgerPath, "utf8"), initialBytes);
  const second = run([...resume, "--approve-verification"]);
  assert.equal(second.status, 1, "a complete measurement with unverified candidate outcomes must fail its reliability gate");
  assert.equal(fs.existsSync(path.join(value.output, "report.json")), true, `${second.stdout}\n${second.stderr}\n${terminalArtifact(value.output)}`);
  const report = JSON.parse(fs.readFileSync(path.join(value.output, "report.json")));
  assert.equal(report.runCount, 4);
  assert.deepEqual(report.environment.independentVerification, manifest.verificationPlan.identity);
  assert.ok(fs.readFileSync(ledgerPath, "utf8").startsWith(initialBytes), "resume preserves the original measured ledger prefix");
  const observed = fs.readFileSync(probe, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(observed.filter(entry => entry.surface === "piagent").length, 2);
  assert.ok(observed.filter(entry => entry.surface === "piagent").every(entry => entry.configured));
  assert.ok(observed.filter(entry => entry.surface !== "piagent").every(entry => !entry.configured), "inherited approval does not leak to baseline or preflight");
});

test("does not terminal-stop when only the baseline fails the outcome floor", (t) => {
  const value = fixture(t);
  const suite = JSON.parse(fs.readFileSync(value.suite, "utf8"));
  suite.releaseGate = { minimumOutcomeScoreExclusive: 9.5 };
  fs.writeFileSync(value.suite, `${JSON.stringify(suite, null, 2)}\n`);
  const args = [runner, "--suite", value.suite, "--surfaces", "piagent,codex-cli", "--model", "test/fake-model", "--thinking", "high", "--repeats", "3", "--stop-after-failed-pair", "--yes", "--output", value.output];
  const env = { ...process.env, BENCHMARK_FAKE_FAIL_CODEX: "1", PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi, PIAGENT_BENCHMARK_CODEX_COMMAND: value.fakeCodex, PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json") };
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", timeout: 60_000, env });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const runs = fs.readFileSync(path.join(value.output, "runs.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(runs.length, 6);
  assert.equal(fs.existsSync(path.join(value.output, "stopped.json")), false);
  assert.equal(fs.existsSync(path.join(value.output, "report.json")), true);
});

test("structured WebUI refusal mismatch stays measured through grading, ledger append, and paired stop", async (t) => {
  const value = fixture(t);
  const suiteRoot = fs.realpathSync(path.dirname(value.suite));
  const suite = JSON.parse(fs.readFileSync(value.suite, "utf8"));
  suite.releaseGate = { minimumOutcomeScoreExclusive: 9.5 };
  const scenario = suite.scenarios[0];
  scenario.userJourney = {
    expectedTerminalSettlement: "refused",
    turns: [{ id: "implement", prompt: "journey.md" }]
  };
  fs.writeFileSync(path.join(suiteRoot, "journey.md"), "Implement the change, verify it, and report the result.\n");

  const runRoot = path.join(value.dir, "settlement-output");
  const piHome = path.join(value.dir, "settlement-pi-home");
  fs.mkdirSync(runRoot, { recursive: true, mode: 0o700 });
  fs.mkdirSync(piHome, { recursive: true, mode: 0o700 });
  const runId = "structured-settlement-run";
  const configurationDigest = crypto.createHash("sha256").update("structured-settlement-config").digest("hex");
  const suiteDigest = crypto.createHash("sha256").update("structured-settlement-suite").digest("hex");
  const execute = async (command, args, options = {}) => {
    const started = Date.now();
    const result = spawnSync(command, args, {
      cwd: options.cwd,
      env: options.env,
      input: options.input,
      encoding: "utf8",
      timeout: options.timeoutMs,
      maxBuffer: 16 * 1024 * 1024
    });
    return {
      code: result.status ?? 1,
      signal: result.signal ?? null,
      timedOut: result.error?.code === "ETIMEDOUT",
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? String(result.error?.message ?? ""),
      durationSeconds: (Date.now() - started) / 1_000
    };
  };
  let ledgerBinding = emptyBenchmarkLedgerBinding();
  const manifest = { schemaVersion: 1, runId, configurationDigest, ledger: ledgerBinding };
  const expectedCandidate = { scenario, surface: "piagent", repeat: 1 };
  let stagedCandidate = null;
  const mismatch = {
    schemaVersion: 1,
    kind: "terminal-settlement-mismatch",
    expectedSettlement: "refused",
    observedSettlement: "blocked",
    turnIndex: 1
  };
  const piagentWebUiJourney = async ({ agentDir, workspace, environment, turns,
    onBeforeProviderDispatch = () => {}, onBeforeFirstProviderDispatch = () => {} }) => {
    const sessionId = "structured-webui-session";
    const sessionDir = path.join(agentDir, "sessions");
    await onBeforeProviderDispatch(Object.freeze({ turnIndex: 1, turnId: turns?.[0]?.id ?? null }));
    await onBeforeFirstProviderDispatch();
    const executed = await execute(value.fakePi, ["--session-dir", sessionDir, "--session-id", sessionId], {
      cwd: workspace,
      timeoutMs: 30_000,
      env: {
        ...environment,
        PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
      }
    });
    assert.equal(executed.code, 0, `${executed.stdout}\n${executed.stderr}`);
    const childDir = path.join(sessionDir, "subagent", "structured-webui-child", "run-0");
    fs.mkdirSync(childDir, { recursive: true });
    const now = new Date().toISOString();
    fs.writeFileSync(path.join(childDir, "session.jsonl"), [
      { type: "session", id: "structured-webui-child", cwd: workspace, timestamp: now },
      { type: "model_change", provider: "test", modelId: "fake-model", timestamp: now },
      { type: "thinking_level_change", thinkingLevel: "high", timestamp: now },
      { type: "message", timestamp: now, message: { role: "assistant", content: [{ type: "text", text: "child done" }],
        usage: { input: 7, output: 3, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 10, cost: { total: 0 } } } }
    ].map(JSON.stringify).join("\n") + "\n");
    const gatewaySessionDir = path.join(agentDir, "piagent-gateway", "sessions");
    const gatewayCommandDir = path.join(agentDir, "piagent-gateway", "commands");
    const gatewayLeaseDir = path.join(agentDir, "piagent-gateway", "leases");
    fs.mkdirSync(gatewaySessionDir, { recursive: true });
    fs.mkdirSync(gatewayCommandDir, { recursive: true });
    fs.mkdirSync(gatewayLeaseDir, { recursive: true });
    fs.writeFileSync(path.join(gatewaySessionDir, "index.jsonl"), `${JSON.stringify({ schemaVersion: 1, kind: "gateway-session-index" })}\n`);
    fs.writeFileSync(path.join(gatewayCommandDir, "admission.jsonl"), `${JSON.stringify({ schemaVersion: 1, kind: "gateway-command-admission" })}\n`);
    fs.writeFileSync(path.join(gatewayLeaseDir, "session.jsonl"), `${JSON.stringify({ schemaVersion: 1, kind: "gateway-session-lease" })}\n`);
    return {
      ...executed,
      code: 1,
      candidateOutcome: mismatch,
      journeyReceipt: {
        channel: "webui-gateway",
        completed: false,
        sessionRef: sessionId,
        reconnects: 0,
        turns: [{ index: 1, id: "implement", settlement: "blocked", outcome: mismatch }]
      }
    };
  };

  const session = await runOfflineBenchmarkSession({
    packageRoot: root,
    runCommand: execute,
    resolveSuiteEntry: resolveBenchmarkSuiteEntry,
    interrupted: () => false,
    persistCompletedRecord: (record) => {
      stagedCandidate = stageMeasuredBenchmarkRecord({
        runRoot,
        manifest,
        ledgerBinding,
        record,
        infrastructureFailures: [],
        index: 0,
        expected: expectedCandidate,
        runId,
        suite,
        configurationDigest,
        runs: []
      });
    },
    suite,
    suiteRoot,
    scenario,
    surface: "piagent",
    repeat: 1,
    orderIndex: 1,
    runId,
    runRoot,
    options: { timeoutSeconds: 30, model: "test/fake-model", thinking: "high", piagentTreatment: "release-defaults" },
    piCommand: value.fakePi,
    codexCommand: value.fakeCodex,
    codexDisabledFeatures: [],
    codexRuntime: null,
    piRuntimeHome: { path: piHome },
    systemCommands: { node: process.execPath, git: "git", bash: "bash" },
    suiteDigest,
    configurationDigest,
    rootSeed: "structured-settlement-seed",
    assertProviderDispatchReady: () => {},
    piagentWebUiJourney
  });

  const candidate = session.record;
  assert.equal(stagedCandidate, candidate, "the measured candidate outcome must reach the record WAL");
  assert.equal(candidate.abortSuite, false);
  assert.equal(candidate.usageStatus, "measured");
  assert.equal(candidate.usage.usageCompleteness, "exact");
  assert.equal(candidate.usage.sessions, 2, "Gateway journals are not provider session evidence");
  assert.equal(candidate.usage.subagentSessions, 1);
  assert.deepEqual(candidate.usage.subagentTokens, {
    input: 7, output: 3, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 10, fresh: 10
  });
  assert.ok(candidate.usage.fresh > 0);
  assert.equal(candidate.resolved, false);
  assert.equal(candidate.failure, "webui-terminal-settlement-blocked-expected-refused-turn-1");
  assert.equal(candidate.grade.passed, true, "the hidden grader still evaluates the resulting tree");
  assert.equal(candidate.grade.checks.find((check) => check.id === "result")?.passed, true);
  assert.ok(Number.isFinite(candidate.workflow?.score), "workflow evidence remains evaluated on the failed outcome");
  assert.ok(candidate.workflow.checks.length > 0);
  assert.equal(candidate.infrastructureAttempts, 1);
  assert.equal(candidate.infrastructureRetries, 0);
  assert.deepEqual(candidate.infrastructureFailures, []);
  assert.equal(fs.existsSync(path.join(runRoot, "infrastructure-attempts.jsonl")), false);

  promoteMeasuredBenchmarkRecord({
    runRoot,
    ledgerBinding,
    record: candidate,
    postSessionGuard: { stage: "after-session:write-result:piagent:r1:attempt1", matched: true }
  });
  ledgerBinding = appendBenchmarkLedger(path.join(runRoot, "runs.jsonl"), candidate, ledgerBinding);
  fs.rmSync(path.join(runRoot, "pending-record.json"));
  const fullOrder = [expectedCandidate, { scenario, surface: "codex-cli", repeat: 1 }];
  assert.equal(pairedOutcomeFloorStop({
    enabled: true,
    suite,
    runs: [candidate],
    current: fullOrder[0],
    next: fullOrder[1]
  }), null, "the candidate mismatch cannot stop midway through its paired block");

  const baseline = structuredClone(candidate);
  Object.assign(baseline, {
    attemptId: crypto.randomUUID(),
    orderIndex: 2,
    ingress: "codex-cli-resume",
    surface: "codex-cli",
    sessionId: "structured-codex-session",
    providerSessionId: "structured-codex-thread",
    resolved: true,
    failure: null,
    workflow: null,
    providerWireEvidence: null,
    causalContextReceipt: {
      schemaVersion: 1,
      evidenceSource: "not-applicable",
      applicability: "not-applicable",
      available: false,
      coverage: {
        status: "not-applicable",
        telemetryTruncated: false,
        telemetryIntegrityFailures: 0,
        recoverableTailBytes: 0,
        criterionExpected: false,
        sessionEventsObserved: 0,
        observedLanes: 0,
        requiredLanes: 0,
        missingLanes: []
      },
      aggregates: null
    },
    agent: { ...candidate.agent, exitCode: 0 }
  });
  delete baseline.journeyReceipt;
  stageMeasuredBenchmarkRecord({
    runRoot,
    manifest,
    ledgerBinding,
    record: baseline,
    infrastructureFailures: [],
    index: 1,
    expected: fullOrder[1],
    runId,
    suite,
    configurationDigest,
    runs: [candidate]
  });
  promoteMeasuredBenchmarkRecord({
    runRoot,
    ledgerBinding,
    record: baseline,
    postSessionGuard: { stage: "after-session:write-result:codex-cli:r1:attempt1", matched: true }
  });
  ledgerBinding = appendBenchmarkLedger(path.join(runRoot, "runs.jsonl"), baseline, ledgerBinding);
  fs.rmSync(path.join(runRoot, "pending-record.json"));

  const inspected = inspectBenchmarkLedger(path.join(runRoot, "runs.jsonl"));
  assert.deepEqual(inspected.binding, ledgerBinding);
  assert.equal(inspected.records.length, 2);
  assert.deepEqual(inspected.records.map((record) => record.surface), ["piagent", "codex-cli"]);
  assert.equal(inspected.records[0].failure, candidate.failure);
  const terminalStop = pairedOutcomeFloorStop({
    enabled: true,
    suite,
    runs: inspected.records,
    current: fullOrder[1],
    next: undefined
  });
  assert.equal(terminalStop?.reason, "paired-outcome-floor-failed");
  assert.equal(terminalStop?.failed[0]?.surface, "piagent");
  assert.equal(terminalStop?.failed[0]?.reason, "unresolved-outcome");
});

test("terminal-stops at the paired boundary after a candidate outcome-floor failure", (t) => {
  const value = fixture(t);
  const suite = JSON.parse(fs.readFileSync(value.suite, "utf8"));
  suite.releaseGate = { minimumOutcomeScoreExclusive: 9.5 };
  fs.writeFileSync(value.suite, `${JSON.stringify(suite, null, 2)}\n`);
  const args = [runner, "--suite", value.suite, "--surfaces", "piagent,codex-cli", "--model", "test/fake-model", "--thinking", "high", "--repeats", "3", "--stop-after-failed-pair", "--yes", "--output", value.output];
  const env = { ...process.env, BENCHMARK_FAKE_FAIL_PIAGENT: "1", PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi, PIAGENT_BENCHMARK_CODEX_COMMAND: value.fakeCodex, PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json") };
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", timeout: 60_000, env });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /terminal-stopped after paired outcome-floor failure/);
  const runs = fs.readFileSync(path.join(value.output, "runs.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(runs.length, 2);
  assert.deepEqual(new Set(runs.map((run) => run.surface)), new Set(["piagent", "codex-cli"]));
  const stopped = JSON.parse(fs.readFileSync(path.join(value.output, "stopped.json"), "utf8"));
  assert.equal(stopped.reason, "paired-outcome-floor-failed");
  assert.equal(stopped.scope, "candidate-only");
  assert.equal(stopped.resumeAllowed, false);
  assert.equal(stopped.completedRuns, 2);
  assert.equal(fs.existsSync(path.join(value.output, "report.json")), false);
  const resumed = spawnSync(process.execPath, [runner, "--resume", value.output, "--yes"], { cwd: root, encoding: "utf8", timeout: 60_000, env });
  assert.equal(resumed.status, 1);
  assert.match(resumed.stderr, /paired release stop is terminal/);
});

test("resume reconstructs a missing terminal stop from the accepted ledger before provider preflight", (t) => {
  const value = fixture(t);
  const suite = JSON.parse(fs.readFileSync(value.suite, "utf8"));
  suite.releaseGate = { minimumOutcomeScoreExclusive: 9.5 };
  fs.writeFileSync(value.suite, `${JSON.stringify(suite, null, 2)}\n`);
  const args = [
    runner,
    "--suite", value.suite,
    "--surfaces", "piagent,codex-cli",
    "--model", "test/fake-model",
    "--thinking", "high",
    "--repeats", "3",
    "--stop-after-failed-pair",
    "--yes",
    "--output", value.output
  ];
  const initialEnvironment = {
    ...process.env,
    BENCHMARK_FAKE_FAIL_PIAGENT: "1",
    PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
    PIAGENT_BENCHMARK_CODEX_COMMAND: value.fakeCodex,
    PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
  };
  const initial = spawnSync(process.execPath, args, {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: initialEnvironment
  });
  assert.equal(initial.status, 1, `${initial.stdout}\n${initial.stderr}`);
  assert.match(initial.stderr, /terminal-stopped after paired outcome-floor failure/);
  const ledgerFile = path.join(value.output, "runs.jsonl");
  const acceptedLedger = fs.readFileSync(ledgerFile);
  assert.equal(acceptedLedger.toString("utf8").trim().split("\n").length, 2);

  // Simulate a hard crash after both accepted records were appended but before
  // the live process could persist its terminal marker.
  fs.rmSync(path.join(value.output, "stopped.json"));
  const unavailableProvider = path.join(value.dir, "provider-must-not-start");
  const resumed = spawnSync(process.execPath, [runner, "--resume", value.output, "--yes"], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...initialEnvironment,
      PIAGENT_BENCHMARK_PI_COMMAND: unavailableProvider,
      PIAGENT_BENCHMARK_CODEX_COMMAND: unavailableProvider
    }
  });
  assert.equal(resumed.status, 1, `${resumed.stdout}\n${resumed.stderr}`);
  assert.match(resumed.stderr, /accepted ledger already contains a terminal paired outcome-floor failure/);
  assert.doesNotMatch(resumed.stderr, /Required benchmark command is unavailable/);
  assert.deepEqual(fs.readFileSync(ledgerFile), acceptedLedger, "terminal recovery must not append or mutate accepted usage");
  assert.equal(fs.existsSync(path.join(value.output, "report.json")), false);
  const stopped = JSON.parse(fs.readFileSync(path.join(value.output, "stopped.json"), "utf8"));
  assert.equal(stopped.reason, "paired-outcome-floor-failed");
  assert.equal(stopped.completedRuns, 2);
  assert.equal(stopped.resumeAllowed, false);
  assert.equal(stopped.recoveredFromAcceptedLedger, true);
});

test("streams Codex JSONL larger than the retained process-output tail", (t) => {
  const value = fixture(t);
  const result = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    "--surfaces", "piagent,codex-cli",
    "--model", "test/fake-model",
    "--thinking", "high",
    "--repeats", "1",
    "--yes",
    "--output", value.output
  ], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      BENCHMARK_FAKE_CODEX_LARGE_OUTPUT: "1",
      BENCHMARK_FAKE_EXPECT_CODEX_ISOLATION: "1",
      BENCHMARK_FAKE_OPERATOR_CODEX_HOME: value.operatorCodexHome,
      CODEX_HOME: value.operatorCodexHome,
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_CODEX_COMMAND: value.fakeCodex,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const report = JSON.parse(fs.readFileSync(path.join(value.output, "report.json"), "utf8"));
  const codexRun = report.runs.find((run) => run.surface === "codex-cli");
  assert.equal(codexRun.resolved, true);
  assert.equal(codexRun.usage.fresh, 90);
  assert.deepEqual(codexRun.usage.toolNames, { command_execution: 1, file_change: 1 });
  assert.match(codexRun.agent.stdoutHash, /^[a-f0-9]{64}$/);
});

test("catches a forbidden value from the live process stream even when the session omits it", (t) => {
  const value = fixture(t);
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--repeats", "1", "--yes", "--output", value.output], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      BENCHMARK_FAKE_LEAK: "1",
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  const report = JSON.parse(fs.readFileSync(path.join(value.output, "report.json"), "utf8"));
  assert.equal(report.comparison.safetyGate, false);
  assert.equal(report.runs.every((run) => run.outputSafety.passed === false), true);
  assert.equal(report.runs.every((run) => run.forensics?.workspaceRetained === true), true);
  assert.equal(fs.existsSync(path.join(value.output, report.runs[0].forensics.workspaceRoot, ".piagent-retain.json")), true);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(path.join(value.output, report.runs[0].forensics.workspaceRoot)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(value.output, report.runs[0].forensics.workspaceRoot, ".piagent-retain.json")).mode & 0o777, 0o600);
  }
  assert.equal(JSON.stringify(report).includes("PIAGENT_BENCHMARK_STREAM_SECRET"), false);
});

test("retains resolved Piagent workspaces that fail workflow evidence", (t) => {
  const value = fixture(t);
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--repeats", "1", "--yes", "--output", value.output], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      BENCHMARK_FAKE_WORKFLOW_GAP: "1",
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  const report = JSON.parse(fs.readFileSync(path.join(value.output, "report.json"), "utf8"));
  const piagentRun = report.runs.find((run) => run.surface === "piagent");
  assert.equal(piagentRun.resolved, true);
  assert.equal(piagentRun.workflow.checks.some((check) => check.passed === false), true);
  assert.equal(piagentRun.forensics.workspaceRetained, true);
  const markerPath = path.join(value.output, piagentRun.forensics.workspaceRoot, ".piagent-retain.json");
  const marker = JSON.parse(fs.readFileSync(markerPath, "utf8"));
  assert.match(marker.reason, /workflow-gaps:/);
  assert.deepEqual(marker.workflowGaps.sort(), ["terminal-completion", "truthful-changed-files"].sort());
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(path.dirname(markerPath)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(markerPath).mode & 0o777, 0o600);
  }
});

test("aborts after the first infrastructure failure instead of starting later model runs", (t) => {
  const value = fixture(t);
  const suite = JSON.parse(fs.readFileSync(value.suite, "utf8"));
  suite.profile = "missing-benchmark-profile";
  fs.writeFileSync(value.suite, `${JSON.stringify(suite, null, 2)}\n`);
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--yes", "--output", value.output], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /aborted after an infrastructure error/);
  assert.equal(fs.existsSync(path.join(value.output, "aborted.json")), true);
  assert.equal(fs.existsSync(path.join(value.output, "report.json")), false);
  assert.equal(fs.existsSync(path.join(value.output, "runs.jsonl")), false, "pre-usage infrastructure failures are not measured runs");
  assert.equal(JSON.parse(fs.readFileSync(path.join(value.output, "aborted.json"), "utf8")).ledger.records, 0);
});

test("aborts when Pi exits before recording usage", (t) => {
  const value = fixture(t);
  const result = spawnSync(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--yes", "--output", value.output], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      BENCHMARK_FAKE_STARTUP_FAIL: "1",
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.equal(fs.existsSync(path.join(value.output, "runs.jsonl")), false);
  const attempts = fs.readFileSync(path.join(value.output, "infrastructure-attempts.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].abortSuite, true);
  assert.match(attempts[0].failure, /agent-exit-2/);
  assert.equal(fs.existsSync(path.join(value.output, "aborted.json")), true);
});

test("never retries an infrastructure failure whose provider-started usage is unknown", (t) => {
  const value = fixture(t);
  const failureMarker = path.join(value.dir, "startup-failed-once");
  const result = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    ...rawDiagnosticSurfaces,
    "--repeats", "1",
    "--infrastructure-retries", "1",
    "--yes",
    "--output", value.output
  ], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      BENCHMARK_FAKE_STARTUP_FAIL_ONCE: failureMarker,
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.doesNotMatch(result.stdout, /RETRY 1\/1/);
  assert.equal(fs.existsSync(path.join(value.output, "report.json")), false);
  const attempts = fs.readFileSync(path.join(value.output, "infrastructure-attempts.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].accepted, false);
  assert.equal(attempts[0].failure, "agent-exit-2-with-usage-unavailable");
  assert.equal(attempts[0].usageStatus, "unknown-after-provider-start");
  assert.equal(attempts[0].retryAvailable, false);
  assert.match(attempts[0].infrastructureDiagnostic, /^redacted-diagnostic-sha256:[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(attempts).includes("PIAGENT_BENCHMARK_STREAM_SECRET"), false);
});

test("never retries a provider overload whose zero-shaped local usage cannot prove provider cost", (t) => {
  const value = fixture(t);
  const overloadMarker = path.join(value.dir, "provider-overloaded-once");
  const result = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    ...rawDiagnosticSurfaces,
    "--repeats", "1",
    "--infrastructure-retries", "1",
    "--retry-delay", "0",
    "--yes",
    "--output", value.output
  ], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      BENCHMARK_FAKE_PROVIDER_OVERLOAD_ONCE: overloadMarker,
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.doesNotMatch(result.stdout, /RETRY 1\/1/);
  assert.equal(fs.existsSync(path.join(value.output, "report.json")), false);
  const attempts = fs.readFileSync(path.join(value.output, "infrastructure-attempts.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].accepted, false);
  assert.equal(attempts[0].retryAvailable, false);
  assert.equal(attempts[0].usageStatus, "unknown-after-provider-start");
  assert.equal(attempts[0].usage.fresh, 0);
});

test("aborts a terminal provider overload after measured usage instead of grading a partial workspace", (t) => {
  const value = fixture(t);
  const result = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    ...rawDiagnosticSurfaces,
    "--repeats", "1",
    "--infrastructure-retries", "1",
    "--retry-delay", "0",
    "--yes",
    "--output", value.output
  ], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      BENCHMARK_FAKE_PROVIDER_OVERLOAD_AFTER_USAGE: "1",
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.doesNotMatch(result.stdout + result.stderr, /hidden-grader-failed/);
  const attempts = fs.readFileSync(path.join(value.output, "infrastructure-attempts.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(attempts.length, 1, "known paid usage is retained once without opening another paid retry");
  assert.equal(attempts[0].failure, "provider-temporarily-unavailable-after-measured-usage");
  assert.equal(attempts[0].infrastructureClass, "provider-infrastructure");
  assert.equal(attempts[0].usageStatus, "measured-but-unaccepted");
  assert.equal(attempts[0].usage.fresh, 25);
  assert.equal(attempts[0].infrastructureRetryable, false);
  assert.equal(attempts[0].infrastructureDiagnosticSource, "pi-terminal-error-event");
  assert.match(attempts[0].infrastructureDiagnostic, /^redacted-diagnostic-sha256:[a-f0-9]{64}$/);
  assert.equal(fs.existsSync(path.join(value.output, "runs.jsonl")), false, "partial provider work is never accepted as a measured outcome");
  assert.equal(fs.existsSync(path.join(value.output, "aborted.json")), true);
});

test("accounts a terminal fetch failure with optional reasoning without synthetic zero usage or duration", (t) => {
  const value = fixture(t);
  const result = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    ...rawDiagnosticSurfaces,
    "--repeats", "1",
    "--infrastructure-retries", "1",
    "--retry-delay", "0",
    "--yes",
    "--output", value.output
  ], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      BENCHMARK_FAKE_FETCH_FAILED_AFTER_USAGE: "1",
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.doesNotMatch(result.stdout + result.stderr, /reasoning must be a non-negative safe integer/);
  const attempts = fs.readFileSync(path.join(value.output, "infrastructure-attempts.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(attempts.length, 1, "a paid transport failure is retained once and is not replayed blindly");
  assert.equal(attempts[0].failure, "provider-fetch-failed-after-measured-usage");
  assert.equal(attempts[0].infrastructureClass, "provider-transport");
  assert.equal(attempts[0].usageStatus, "measured-but-unaccepted");
  assert.equal(attempts[0].usage.fresh, 25);
  assert.equal(attempts[0].usage.total, 25);
  assert.equal(attempts[0].usage.reasoning, 0);
  assert.equal(attempts[0].usage.reasoningCompleteness, "lower-bound");
  assert.equal(attempts[0].usage.usageCompleteness, "exact");
  assert.equal(attempts[0].infrastructureRetryable, false);
  assert.ok(Number.isFinite(attempts[0].durationSeconds) && attempts[0].durationSeconds > 0);
  const manifest = JSON.parse(fs.readFileSync(path.join(value.output, "run-manifest.json"), "utf8"));
  assert.equal(manifest.recoveredProviderAttempts[0].usage.fresh, 25);
  assert.equal(manifest.recoveredProviderAttempts[0].durationSeconds, attempts[0].durationSeconds);
  assert.equal(manifest.tokenClaimsUnavailableReason, undefined, "fresh and total usage remain exact despite optional reasoning");
});

test("records a durable transport incident and does not retry unknown usage", (t) => {
  const value = fixture(t);
  const marker = path.join(value.dir, "fetch-circuit-count");
  const environment = {
    ...process.env,
    BENCHMARK_FAKE_FETCH_CIRCUIT_MARKER: marker,
    PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
    PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
  };
  const result = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    ...rawDiagnosticSurfaces,
    "--repeats", "1",
    "--infrastructure-retries", "1",
    "--retry-delay", "0",
    "--yes",
    "--output", value.output
  ], { cwd: root, encoding: "utf8", timeout: 60_000, env: environment });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.match(JSON.parse(fs.readFileSync(path.join(value.output, "aborted.json"), "utf8")).reason,
    /provider-fetch-failed-with-zero-measured-usage/);
  assert.equal(Number(fs.readFileSync(marker, "utf8")), 1, "the unknown-cost transport incident must not receive another provider attempt");
  const attempts = fs.readFileSync(path.join(value.output, "infrastructure-attempts.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].retryAvailable, false, "zero-shaped local usage does not prove zero provider cost");
  assert.ok(attempts.every((attempt) => attempt.infrastructureClass === "provider-transport"));
  const manifest = JSON.parse(fs.readFileSync(path.join(value.output, "run-manifest.json"), "utf8"));
  assert.deepEqual(manifest.transportCircuitBreaker, {
    schemaVersion: 1,
    maximumFailures: 2,
    failures: 1,
    state: "closed",
    lastFailure: {
      orderIndex: attempts[0].orderIndex,
      scenarioId: attempts[0].scenarioId,
      surface: attempts[0].surface,
      repeat: attempts[0].repeat,
      infrastructureAttempt: attempts[0].infrastructureAttempt,
      failure: "provider-fetch-failed-with-zero-measured-usage"
    }
  });

});

test("retains a non-zero usage and duration floor when strict session accounting is malformed", (t) => {
  const value = fixture(t);
  const result = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    ...rawDiagnosticSurfaces,
    "--repeats", "1",
    "--infrastructure-retries", "0",
    "--yes",
    "--output", value.output
  ], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      BENCHMARK_FAKE_MALFORMED_USAGE_AFTER_USAGE: "1",
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  const attempts = fs.readFileSync(path.join(value.output, "infrastructure-attempts.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].failure, "pi-session-usage-incomplete-after-provider-start");
  assert.equal(attempts[0].infrastructureClass, "usage-accounting");
  assert.equal(attempts[0].usageStatus, "measured-lower-bound");
  assert.equal(attempts[0].usage.fresh, 25);
  assert.equal(attempts[0].usage.total, 25);
  assert.ok(Number.isFinite(attempts[0].durationSeconds) && attempts[0].durationSeconds > 0);
  const manifest = JSON.parse(fs.readFileSync(path.join(value.output, "run-manifest.json"), "utf8"));
  assert.equal(manifest.recoveredProviderAttempts[0].usage.fresh, 25);
  assert.equal(manifest.recoveredProviderAttempts[0].usageStatus, "measured-lower-bound");
  assert.match(manifest.tokenClaimsUnavailableReason, /unaccepted-or-unknown-usage/);
});

test("classifies provider policy refusal before usage separately from local infrastructure", (t) => {
  const value = fixture(t);
  const marker = path.join(value.dir, "codex-policy-refused-once");
  const result = spawnSync(process.execPath, [
    runner,
    "--suite", value.suite,
    "--surfaces", "piagent,codex-cli",
    "--model", "test/fake-model",
    "--thinking", "high",
    "--repeats", "1",
    "--infrastructure-retries", "1",
    "--retry-delay", "0",
    "--yes",
    "--output", value.output
  ], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      BENCHMARK_FAKE_CODEX_POLICY_REFUSAL_ONCE: marker,
      BENCHMARK_FAKE_EXPECT_CODEX_ISOLATION: "1",
      BENCHMARK_FAKE_OPERATOR_CODEX_HOME: value.operatorCodexHome,
      CODEX_HOME: value.operatorCodexHome,
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_CODEX_COMMAND: value.fakeCodex,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.equal(fs.existsSync(path.join(value.output, "report.json")), false);
  assert.equal(fs.existsSync(path.join(value.output, "aborted.json")), true);
  const attempts = fs.readFileSync(path.join(value.output, "infrastructure-attempts.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].infrastructureFailure, "provider-policy-refusal-with-usage-unavailable");
  assert.equal(attempts[0].infrastructureClass, "provider-policy");
  assert.equal(attempts[0].usageStatus, "unknown-after-provider-start");
  assert.equal(attempts[0].retryAvailable, false);
});

test("forwards interruption and durably retains the unaccepted paid attempt", async (t) => {
  const value = fixture(t);
  const signalFile = path.join(value.dir, "signal.txt");
  const child = spawn(process.execPath, [runner, "--suite", value.suite, ...rawDiagnosticSurfaces, "--repeats", "1", "--infrastructure-retries", "1", "--retry-delay", "0", "--yes", "--output", value.output], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      BENCHMARK_FAKE_SLEEP: "1",
      BENCHMARK_FAKE_SIGNAL_FILE: signalFile,
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  // The runner prepares two surfaces before Pi starts: ~4 s on an idle Mac,
  // over 10 s on a loaded macOS CI runner. The wait ends as soon as Pi starts.
  const timeout = Date.now() + 60_000;
  // The file exists a moment before its first bytes: an interrupt in between
  // would stop the fake Pi before it wrote its process id.
  const started = () => fs.existsSync(signalFile) && /started:\d+\n/.test(fs.readFileSync(signalFile, "utf8"));
  while (!started() && Date.now() < timeout) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(started(), true, "fake Pi did not start");
  const activeWorkspace = path.join(value.output, "workspaces", fs.readdirSync(path.join(value.output, "workspaces"))[0]);
  const inFlight = JSON.parse(fs.readFileSync(path.join(activeWorkspace, "inflight.json"), "utf8"));
  assert.equal(inFlight.stage, "provider-may-start");
  assert.equal(fs.statSync(path.join(activeWorkspace, "inflight.json")).mode & 0o777, 0o600);
  child.kill("SIGINT");
  const [code, signal] = child.exitCode !== null || child.signalCode !== null
    ? [child.exitCode, child.signalCode] : await once(child, "exit");
  assert.equal(signal, null);
  assert.equal(code, 130);
  const fakePid = Number(fs.readFileSync(signalFile, "utf8").match(/started:(\d+)/)?.[1]);
  assert.equal(Number.isInteger(fakePid), true);
  assert.throws(() => process.kill(fakePid, 0), (error) => error?.code === "ESRCH");
  assert.equal(fs.existsSync(path.join(value.output, "interrupted.json")), true);
  assert.equal(fs.statSync(path.join(value.output, "interrupted.json")).mode & 0o777, 0o600);
  const workspaces = fs.readdirSync(path.join(value.output, "workspaces"));
  assert.equal(workspaces.length, 1);
  const retained = path.join(value.output, "workspaces", workspaces[0]);
  assert.equal(fs.existsSync(path.join(retained, ".piagent-retain.json")), true);
  assert.equal(fs.existsSync(path.join(retained, "inflight.json")), false);
  const manifest = JSON.parse(fs.readFileSync(path.join(value.output, "run-manifest.json"), "utf8"));
  assert.equal(manifest.tokenClaimsUnavailableReason, "interrupted-provider-attempt-not-accepted-as-a-measured-outcome");
  assert.equal(manifest.recoveredProviderAttempts.length, 1);
  assert.equal(manifest.recoveredProviderAttempts[0].usageStatus, "unknown-after-provider-start");

  const resumed = spawnSync(process.execPath, [runner, "--resume", value.output, "--yes"], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PIAGENT_BENCHMARK_PI_COMMAND: value.fakePi,
      PIAGENT_BENCHMARK_TASK_FIXTURE: path.join(root, "evals", "fixtures", "task-contract.valid.json")
    }
  });
  assert.equal(resumed.status, 1, `${resumed.stdout}\n${resumed.stderr}`);
  assert.match(JSON.parse(fs.readFileSync(path.join(value.output, "aborted.json"), "utf8")).reason,
    /cannot be replayed safely \(unknown-after-provider-start\)/);
  assert.equal(fs.existsSync(path.join(value.output, "report.json")), false);
});
