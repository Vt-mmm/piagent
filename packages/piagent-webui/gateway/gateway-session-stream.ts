import { randomBytes } from "node:crypto";

import { redactSensitiveText } from "../../piagent-core/security/sensitive-data.js";
import { hasVisibleText } from "../shared/text-visibility.ts";
import { summarizeToolCall } from "../server/tool-call-summary.ts";
import type { TerminalDeliveryReceipt } from "../server/terminal-delivery-receipt.ts";
import { effectiveStopReason } from "../server/message-stop-reason.ts";
import { GatewayEventStore, type GatewayTaskStatus } from "./gateway-events.ts";
import { SessionOperationLifecycle, type SessionOperationObservation,
  type SessionOperationPhase, type SessionOperationRetryPolicyOptions } from "./session-operation-lifecycle.ts";

const MAX_BUFFER = 65_536;
// Text events of one operation. The event store keeps a bounded ring, so this
// only stops a runaway answer; a long turn streams to its end.
const MAX_EVENTS = 10_000;
const MAX_DELTA = 16_384;
const PRIVATE_BEGIN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const PRIVATE_END = /-----END [A-Z ]*PRIVATE KEY-----/;
// Within a line, text goes out as it arrives except its last words: a secret
// written over several words ("Authorization: Basic …", "password: …",
// "--token …") is then whole on one side of every cut.
const HELD_WORDS = 6;
// A key whose quoted value has not closed yet (`password = "two words…`).
const OPEN_QUOTED_VALUE = /(?:(?::=|:|=)\s*|--[A-Za-z][A-Za-z0-9_.-]*\s+)(["'])(?:(?!\1)[^\r\n])*$/;
// Text leaves at a steady beat: at most one event each FLUSH_MS, whatever the
// size of the model's own bursts. The first text of a message leaves at once.
const FLUSH_MS = 50;
const PIECE_MIN_CHARS = 12;
const RUNTIME_DRIFT = /Installed Piagent runtime changed (?:during this session|while the capability lock was being re-pinned)/i;
const COMPLETION_GATE = /^\[Piagent completion gate: (CONTINUING|NOT APPROVED)\]/i;

export type GatewayOperationSettlement = "completed" | "blocked" | "aborted" | "error" | "unknown";
type Settlement = { outcome: GatewayOperationSettlement; reasonCode: string | null };

function projectedTaskStatus(taskOutcome: string | null, override: GatewayTaskStatus | null): GatewayTaskStatus {
  if (override) return override;
  if (taskOutcome === "pending") return "pending";
  if (taskOutcome === "completed") return "completed";
  if (["blocked", "partial", "failed"].includes(String(taskOutcome))) return "failed";
  return "unknown";
}

function clean(value: unknown): string {
  return String(value ?? "").replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|[@-_])/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ");
}
function safeTool(value: unknown): string {
  const safe = redactSensitiveText(clean(value));
  if (safe.redacted) return "redacted-tool";
  return safe.text.replace(/[^A-Za-z0-9._:-]/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 160) || "tool";
}

const DIRECT_FILE_KEYS = ["file", "filePath", "file_path", "filename", "targetFile", "target_file"] as const;
const PATH_KEYS = ["path", "targetPath", "target_path"] as const;
const FILE_MUTATION_OR_READ_TOOL = /(?:^|[._:-])(read|write|edit|patch|apply)(?:[._:-]|$)/i;
const FILE_SEARCH_TOOL = /(?:^|[._:-])(grep|search|find|glob|list|ls)(?:[._:-]|$)/i;
const FILE_LIKE_BASENAME = /(?:^\.[^./\\]+$)|(?:\.[A-Za-z0-9][A-Za-z0-9+_-]{0,15}$)|^(?:Dockerfile|Containerfile|Makefile|README|LICENSE|CHANGELOG)$/i;
const PATCH_FILE_HEADER = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/m;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function firstString(records: readonly Record<string, unknown>[], keys: readonly string[]): string | null {
  for (const source of records) for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.trim()) return value;
    if (Array.isArray(value)) {
      const first = value.find((item) => typeof item === "string" && item.trim());
      if (typeof first === "string") return first;
    }
  }
  return null;
}

function safeBasename(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const source = clean(value).trim();
  if (!source || source.includes("\n") || source.includes("\r") || /(?:^|\s)(?:https?|data):\/\//i.test(source)) return null;
  const parts = source.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
  const basename = (parts.at(-1) ?? "").trim().replace(/^["']|["']$/g, "");
  if (!basename || basename === "." || basename === "..") return null;
  const projected = redactSensitiveText(basename);
  if (projected.redacted || projected.text !== basename || /[\u0000-\u001f\u007f/\\]/.test(basename)) return null;
  return basename.slice(0, 160);
}

/**
 * Returns only a redaction-checked basename suitable for the compact chat
 * progress row. Raw arguments and full paths remain confined to the runtime;
 * the Activity inspector keeps its independent, richer projection.
 */
export function safeToolFileLabel(toolName: unknown, args: unknown): string | null {
  const tool = safeTool(toolName), direct = record(args); if (!direct) return null;
  const nested = record(direct.args), input = record(direct.input);
  const records = [direct, ...(nested ? [nested] : []), ...(input ? [input] : [])];
  const explicitFile = firstString(records, DIRECT_FILE_KEYS);
  if (explicitFile) return safeBasename(explicitFile);
  const path = firstString(records, PATH_KEYS);
  if (path) {
    const basename = safeBasename(path);
    if (basename && (FILE_MUTATION_OR_READ_TOOL.test(tool)
      || FILE_SEARCH_TOOL.test(tool) && FILE_LIKE_BASENAME.test(basename))) return basename;
  }
  if (FILE_MUTATION_OR_READ_TOOL.test(tool)) {
    const patch = firstString(records, ["patch"]);
    const headerPath = typeof patch === "string" ? PATCH_FILE_HEADER.exec(patch)?.[1] : null;
    if (headerPath) return safeBasename(headerPath);
  }
  return null;
}
const HELPER_KEY = /^[a-z][a-z0-9_#-]{0,31}$/;
function ref(prefix: string): string { return `${prefix}_${randomBytes(18).toString("base64url")}`; }
function messageText(message: any): string {
  if (typeof message?.content === "string") return message.content;
  if (!Array.isArray(message?.content)) return "";
  return message.content.filter((item: any) => item?.type === "text" && typeof item.text === "string")
    .map((item: any) => item.text).join("\n");
}
function assistantSettlement(message: any): Settlement {
  const stopReason = effectiveStopReason(message);
  if (stopReason === "aborted") return { outcome: "aborted", reasonCode: "operation-aborted" };
  if (stopReason === "error") return { outcome: "error", reasonCode: "assistant-response-failed" };
  if (stopReason === "length") return { outcome: "error", reasonCode: "assistant-output-incomplete" };
  const gate = COMPLETION_GATE.exec(messageText(message).trimStart());
  if (gate) return { outcome: "blocked", reasonCode: gate[1]?.toUpperCase() === "CONTINUING"
    ? "completion-gate-continuing" : "completion-gate-not-approved" };
  if (stopReason === "stop") return hasVisibleText(redactSensitiveText(clean(messageText(message))).text)
    ? { outcome: "completed", reasonCode: null }
    : { outcome: "unknown", reasonCode: "assistant-message-empty" };
  if (["toolUse", "pending", "deferred"].includes(stopReason)) return { outcome: "unknown", reasonCode: "assistant-message-intermediate" };
  return { outcome: "unknown", reasonCode: "operation-settlement-unknown" };
}

function containsRuntimeDrift(value: unknown, depth = 0, remaining = { value: 16_384 }): boolean {
  if (depth > 5 || remaining.value <= 0 || value === null || value === undefined) return false;
  if (typeof value === "string") {
    const text = value.slice(0, remaining.value); remaining.value -= text.length;
    return RUNTIME_DRIFT.test(text);
  }
  if (Array.isArray(value)) return value.some((item) => containsRuntimeDrift(item, depth + 1, remaining));
  if (typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return ["reason", "message", "text", "content", "result", "details"]
    .some((key) => containsRuntimeDrift(record[key], depth + 1, remaining));
}

export function runtimeRestartReasonCode(event: unknown): "runtime-restart-required" | null {
  if (!event || typeof event !== "object" || (event as Record<string, unknown>).isError !== true) return null;
  return containsRuntimeDrift((event as Record<string, unknown>).result) ? "runtime-restart-required" : null;
}

export class GatewaySessionStream {
  readonly sessionRef: string;
  readonly operationRef: string;
  readonly messageRequestId: string | null;
  readonly #events: GatewayEventStore;
  #messageRef: string | null = null;
  #messageSequence = 0;
  #eventCount = 0;
  #flushedAt = 0;
  readonly #now: () => number;
  #buffer = "";
  #truncated = false;
  #startListeners: Array<() => void> = [];
  #runtimeRestartRequired = false;
  #lastMessageRef: string | null = null;
  #settlement: Settlement = { outcome: "unknown", reasonCode: "operation-settlement-unknown" };
  #forcedSettlement: Settlement | null = null;
  #lifecycleTerminationReasonCode: string | null = null;
  #settleListeners: Array<() => void> = [];
  readonly #toolRefs = new Map<string, string>();
  readonly #toolLabels = new Map<string, string>();
  readonly #helperSteps = new Map<string, { step: string; toolCallRef: string; payload: Record<string, unknown> }>();
  readonly #toolFileLabels = new Map<string, string | null>();
  readonly #lifecycle: SessionOperationLifecycle;
  readonly #commitTerminalDeliveryReceipt: ((message: unknown) => TerminalDeliveryReceipt | undefined) | undefined;
  #terminalDeliveryMessage: unknown;
  #receiptOnly = true;
  #compactionRef: string | null = null;
  readonly #capacityRefs = new Map<string, string>();

  get runtimeRestartRequired(): boolean { return this.#runtimeRestartRequired; }
  get lifecycleTerminationReasonCode(): string | null { return this.#lifecycleTerminationReasonCode; }
  get operationPhase(): SessionOperationPhase { return this.#lifecycle.phase; }
  get retryAbortRequired(): boolean { return this.#lifecycle.retryAbortRequired; }

  markAborted(reasonCode = "operation-aborted"): void { this.#forcedSettlement = { outcome: "aborted", reasonCode }; }
  markBlocked(reasonCode = "operation-blocked"): void {
    if (!this.#forcedSettlement) this.#forcedSettlement = { outcome: "blocked", reasonCode };
  }
  markError(reasonCode = "operation-failed"): void {
    if (!this.#forcedSettlement) this.#forcedSettlement = { outcome: "error", reasonCode };
  }
  forceLifecycleTermination(reasonCode: string): void {
    this.#lifecycleTerminationReasonCode ??= reasonCode;
    const wasStarted = this.#lifecycle.started, wasSettled = this.#lifecycle.hostSettled;
    this.#lifecycle.forceHostSettlement();
    if (!wasStarted) for (const resolve of this.#startListeners.splice(0)) resolve();
    if (!wasSettled) for (const resolve of this.#settleListeners.splice(0)) resolve();
  }

  constructor(options: { sessionRef: string; operationRef: string; messageRequestId?: string | null; events: GatewayEventStore;
    retryPolicy?: SessionOperationRetryPolicyOptions;
    commitTerminalDeliveryReceipt?: (message: unknown) => TerminalDeliveryReceipt | undefined; now?: () => number }) {
    this.#now = options.now ?? Date.now;
    this.sessionRef = options.sessionRef; this.operationRef = options.operationRef;
    this.messageRequestId = options.messageRequestId ?? null; this.#events = options.events;
    this.#lifecycle = new SessionOperationLifecycle({ operationRef: options.operationRef, retryPolicy: options.retryPolicy });
    this.#commitTerminalDeliveryReceipt = options.commitTerminalDeliveryReceipt;
  }

  #correlation(): { messageRequestId?: string } {
    return this.messageRequestId ? { messageRequestId: this.messageRequestId } : {};
  }

  started(): Promise<void> {
    if (this.#lifecycle.started) return Promise.resolve();
    return new Promise((resolve) => this.#startListeners.push(resolve));
  }

  settled(): Promise<void> {
    if (this.#lifecycle.hostSettled) return Promise.resolve();
    return new Promise((resolve) => this.#settleListeners.push(resolve));
  }

  observe(event: any): SessionOperationObservation {
    // A company subagent started or ended while the main agent was quiet: its
    // count in the catalog row ("Subagent 1/2") changed, and no agent event says so.
    if (event?.type === "managed_helpers") this.#events.publish("catalog.changed", { reasonCode: "managed-helpers-changed" });
    if (event?.type === "managed_helper_state" && Array.isArray(event.helpers)) this.#helperState(event.helpers);
    const wasStarted = this.#lifecycle.started, wasSettled = this.#lifecycle.hostSettled;
    // Summarising the older part of a long conversation can take a minute,
    // right before the model is asked or after it answered: shown as a step
    // of the running turn, not as silence.
    if (event?.type === "compaction_start" || event?.type === "compaction_end") this.#compaction(event);
    // A company request waiting in line for a free model account: a step of
    // the running turn until Studio admits it, it gives up or Stop ends it.
    if (event?.type === "managed_capacity_wait") this.#capacityWait(event);
    const observation = this.#lifecycle.observe(event);
    if (!observation.accepted) return observation;
    if (event?.type === "agent_start" || event?.message?.role === "assistant" || event?.assistantMessageEvent
      || String(event?.type ?? "").startsWith("tool_execution_")) this.#receiptOnly = false;
    if (event?.type === "message_end" && event.message?.role === "custom") this.#terminalDeliveryMessage = event.message;
    if (!wasStarted && this.#lifecycle.started) for (const resolve of this.#startListeners.splice(0)) resolve();
    if (!wasSettled && this.#lifecycle.hostSettled) for (const resolve of this.#settleListeners.splice(0)) resolve();
    if (observation.retry === "abort") this.markError(observation.reasonCode ?? "automatic-retry-blocked");
    if (event?.type === "agent_start") {
      return observation;
    }
    if (event?.type === "agent_settled") {
      this.#settleActiveTools("operation-settled-before-tool-result");
      return observation;
    }
    if (event?.type === "message_start" && event.message?.role === "assistant") {
      this.#messageRef = ref("message"); this.#buffer = ""; this.#flushedAt = 0; return observation;
    }
    if (event?.type === "message_update" && event.assistantMessageEvent?.type === "text_delta"
      && typeof event.assistantMessageEvent.delta === "string") {
      const remaining = MAX_BUFFER - this.#buffer.length;
      if (remaining <= 0) { this.#truncated = true; return observation; }
      this.#buffer += event.assistantMessageEvent.delta.slice(0, remaining);
      if (event.assistantMessageEvent.delta.length > remaining) this.#truncated = true;
      this.#flush(false); return observation;
    }
    // The text is whole: its last words do not wait for the tool call after it.
    if (event?.type === "message_update" && event.assistantMessageEvent?.type === "text_end") { this.#flush(true); return observation; }
    if (event?.type === "message_end" && event.message?.role === "assistant") {
      this.#flush(true); this.#lastMessageRef = this.#messageRef; this.#settlement = assistantSettlement(event.message); return observation;
    }
    if (event?.type === "tool_execution_start" && typeof event.toolCallId === "string") {
      const toolCallRef = ref("tool"), toolLabel = safeTool(event.toolName), fileLabel = safeToolFileLabel(event.toolName, event.args);
      this.#toolRefs.set(event.toolCallId, toolCallRef); this.#toolLabels.set(event.toolCallId, toolLabel);
      this.#toolFileLabels.set(event.toolCallId, fileLabel);
      this.#events.publish("tool.started", { sessionRef: this.sessionRef, operationRef: this.operationRef, ...this.#correlation(), toolCallRef,
        toolLabel, fileLabel, isError: null, reasonCode: null });
      return observation;
    }
    if (event?.type === "tool_execution_end" && typeof event.toolCallId === "string") {
      const toolCallRef = this.#toolRefs.get(event.toolCallId); if (!toolCallRef) return observation;
      const reasonCode = runtimeRestartReasonCode(event);
      if (reasonCode) this.#runtimeRestartRequired = true;
      this.#events.publish("tool.completed", { sessionRef: this.sessionRef, operationRef: this.operationRef, ...this.#correlation(), toolCallRef,
        toolLabel: safeTool(event.toolName), fileLabel: this.#toolFileLabels.get(event.toolCallId) ?? null,
        isError: event.isError === true, reasonCode });
      this.#toolRefs.delete(event.toolCallId); this.#toolLabels.delete(event.toolCallId); this.#toolFileLabels.delete(event.toolCallId);
    }
    if (event?.type === "turn_end") this.#settleActiveTools("turn-ended-before-tool-result");
    return observation;
  }

  #compaction(event: any): void {
    if (event.type === "compaction_start") {
      if (this.#compactionRef) return;
      this.#compactionRef = ref("tool");
      this.#events.publish("tool.started", { sessionRef: this.sessionRef, operationRef: this.operationRef, ...this.#correlation(),
        toolCallRef: this.#compactionRef, toolLabel: "compaction", fileLabel: null, isError: null, reasonCode: null });
      return;
    }
    if (!this.#compactionRef) return;
    const failed = typeof event.errorMessage === "string" && event.errorMessage.length > 0;
    this.#events.publish("tool.completed", { sessionRef: this.sessionRef, operationRef: this.operationRef, ...this.#correlation(),
      toolCallRef: this.#compactionRef, toolLabel: "compaction", fileLabel: null, isError: failed, reasonCode: failed ? "compaction-failed" : null });
    this.#compactionRef = null;
  }

  #capacityWait(event: any): void {
    const id = typeof event.id === "string" ? event.id : null;
    if (!id) return;
    if (event.state === "start" && !this.#capacityRefs.has(id)) {
      const toolCallRef = ref("tool"); this.#capacityRefs.set(id, toolCallRef);
      this.#events.publish("tool.started", { sessionRef: this.sessionRef, operationRef: this.operationRef, ...this.#correlation(),
        toolCallRef, toolLabel: "capacity-wait", fileLabel: null, isError: null, reasonCode: null });
      return;
    }
    const toolCallRef = this.#capacityRefs.get(id);
    if (event.state !== "end" || !toolCallRef) return;
    this.#capacityRefs.delete(id);
    const failed = event.outcome === "gave-up";
    this.#events.publish("tool.completed", { sessionRef: this.sessionRef, operationRef: this.operationRef, ...this.#correlation(),
      toolCallRef, toolLabel: "capacity-wait", fileLabel: null, isError: failed, reasonCode: failed ? "capacity-wait-expired" : null });
  }

  // What a company subagent calls: one Activity row per step, named after the
  // subagent. A helper reports only its starts, so the next step ends the last.
  // A helper ending after the turn settled must not reopen it in the browser.
  #helperState(helpers: any[]): void {
    if (this.#lifecycle.hostSettled) return;
    const current = new Map(helpers.filter((helper) => typeof helper?.key === "string" && HELPER_KEY.test(helper.key)).map((helper) => [helper.key as string, helper]));
    for (const [key, shown] of this.#helperSteps) {
      if (current.get(key)?.step === shown.step) continue;
      this.#events.publish("tool.completed", { ...shown.payload, isError: false, reasonCode: null });
      this.#helperSteps.delete(key);
    }
    for (const [key, helper] of current) {
      if (this.#helperSteps.has(key) || typeof helper.tool !== "string") continue;
      const { summary } = summarizeToolCall(helper.tool, helper.args ?? {});
      const detail = redactSensitiveText(String(summary.target ?? summary.detail ?? "")).text.replace(/[\u0000-\u001F\u007F]+/g, " ").trim().slice(0, 400);
      const toolCallRef = ref("tool"), payload = { sessionRef: this.sessionRef, operationRef: this.operationRef, ...this.#correlation(), toolCallRef,
        toolLabel: safeTool(helper.tool), fileLabel: null, agent: key, ...(detail ? { detail } : {}) };
      this.#helperSteps.set(key, { step: helper.step, toolCallRef, payload });
      this.#events.publish("tool.started", { ...payload, isError: null, reasonCode: null });
    }
  }

  #settleActiveTools(reasonCode: string): void {
    for (const shown of this.#helperSteps.values()) this.#events.publish("tool.completed", { ...shown.payload, isError: false, reasonCode: null });
    this.#helperSteps.clear();
    for (const [toolCallId, toolCallRef] of this.#toolRefs) {
      this.#events.publish("tool.completed", { sessionRef: this.sessionRef, operationRef: this.operationRef, ...this.#correlation(), toolCallRef,
        toolLabel: this.#toolLabels.get(toolCallId) ?? "tool", fileLabel: this.#toolFileLabels.get(toolCallId) ?? null,
        isError: true, reasonCode });
    }
    this.#toolRefs.clear(); this.#toolLabels.clear(); this.#toolFileLabels.clear();
    for (const toolCallRef of this.#capacityRefs.values()) {
      this.#events.publish("tool.completed", { sessionRef: this.sessionRef, operationRef: this.operationRef, ...this.#correlation(), toolCallRef,
        toolLabel: "capacity-wait", fileLabel: null, isError: false, reasonCode: null });
    }
    this.#capacityRefs.clear();
  }

  #flush(final: boolean): void {
    if (!this.#messageRef || !this.#buffer || this.#eventCount >= MAX_EVENTS) {
      if (this.#eventCount >= MAX_EVENTS) this.#truncated = true;
      return;
    }
    if (!final && this.#now() - this.#flushedAt < FLUSH_MS) return;
    let take = final ? this.#buffer.length : this.#buffer.lastIndexOf("\n") + 1;
    // A long line goes out in pieces cut after a space. Credentials hold no
    // space, so one still arriving is never sent half-formed (redaction knows
    // a token only by its whole shape); a blob without any space is sent at 16 KiB.
    if (take <= 0 && this.#buffer.length >= 1_024) {
      const space = this.#buffer.search(/\s\S*$/);
      take = space >= 0 ? space + 1 : this.#buffer.length >= 16_384 ? this.#buffer.length : 0;
    }
    if (take <= 0 && !final) take = this.#pieceEnd();
    if (take <= 0) return;
    const candidate = this.#buffer.slice(0, take), privateStart = candidate.search(PRIVATE_BEGIN);
    if (privateStart >= 0 && !PRIVATE_END.test(candidate.slice(privateStart))) {
      if (!final) take = privateStart;
      else {
        const before = redactSensitiveText(clean(candidate.slice(0, privateStart))).text;
        this.#buffer = ""; this.#emit(`${before}[REDACTED_SECRET]`); return;
      }
    }
    if (take <= 0) return;
    const source = this.#buffer.slice(0, take); this.#buffer = this.#buffer.slice(take);
    this.#emit(redactSensitiveText(clean(source)).text);
  }

  #pieceEnd(): number {
    const line = this.#buffer, words = [...line.matchAll(/\s+(?=\S)/g)];
    if (words.length < HELD_WORDS) return 0;
    const word = words[words.length - HELD_WORDS]!, end = word.index + word[0].length;
    if (end < PIECE_MIN_CHARS) return 0;
    // Wait for the quote to close: its words would otherwise leave the key.
    if (OPEN_QUOTED_VALUE.test(line)) return 0;
    const head = line.slice(0, end), tail = line.slice(end);
    // The cut must not change what redaction finds in the text known so far.
    return redactSensitiveText(head).text + redactSensitiveText(tail).text === redactSensitiveText(line).text ? end : 0;
  }

  #emit(value: string): void {
    this.#flushedAt = this.#now();
    for (let offset = 0; offset < value.length; offset += MAX_DELTA) {
      if (this.#eventCount >= MAX_EVENTS) { this.#truncated = true; break; }
      this.#events.publish("message.delta", { sessionRef: this.sessionRef, operationRef: this.operationRef, ...this.#correlation(),
        messageRef: this.#messageRef!, messageSequence: this.#messageSequence++, delta: value.slice(offset, offset + MAX_DELTA) });
      this.#eventCount += 1;
    }
  }

  complete(sessionRevision: string | null, taskOutcome: string | null = null,
    taskStatusOverride: GatewayTaskStatus | null = null): void {
    if (!this.#lifecycle.markTerminal()) return;
    const receipt = this.#receiptOnly && !this.#forcedSettlement && !this.#runtimeRestartRequired
      && sessionRevision !== null && taskOutcome !== null && taskOutcome !== "pending"
      ? this.#commitTerminalDeliveryReceipt?.(this.#terminalDeliveryMessage) : undefined;
    if (receipt) {
      // The canonical transcript renders a custom receipt. Never stream it as
      // assistant text or open a model turn just to supply a final message.
      this.#lastMessageRef = ref("receipt");
      const diagnostic = receipt.details.diagnosticDelivery as { mode?: string; qualityClaim?: string } | undefined;
      const diagnosticDelivered = taskOutcome === "completed" && receipt.details.completionApproved === false
        && diagnostic?.mode === "diagnostic" && diagnostic.qualityClaim === "withheld";
      const completedTask = receipt.details.outcome === "completed" && (receipt.details.completionApproved || diagnosticDelivered)
        && receipt.details.gateDecision === "pass";
      // Delivery of an already refused task is a completed operation, never
      // approval to perform the refused action. Both the committed receipt
      // and the supervisor's current native task projection must agree.
      const refusedTask = taskOutcome === "blocked" && taskStatusOverride === "refused"
        && receipt.details.outcome === "blocked" && receipt.details.completionApproved === false
        && receipt.details.gateDecision === "fail";
      this.#settlement = completedTask || refusedTask ? { outcome: "completed", reasonCode: null }
        : { outcome: "blocked", reasonCode: "terminal-receipt-not-approved" };
    }
    this.#flush(true);
    this.#settleActiveTools("operation-settled-before-tool-result");
    let settlement = this.#forcedSettlement ?? (this.#runtimeRestartRequired
      ? { outcome: "unknown" as const, reasonCode: "runtime-restart-required" }
      : this.#settlement);
    const messageRef = this.#lastMessageRef ?? this.#messageRef;
    const taskStatus = projectedTaskStatus(taskOutcome, taskStatusOverride);
    if (settlement.outcome === "completed" && !messageRef) {
      settlement = { outcome: "unknown", reasonCode: "assistant-message-unavailable" };
    } else if (settlement.outcome === "completed" && sessionRevision === null) {
      // Streaming text is not durable success until the canonical session
      // projection confirms it. Still terminate the UI, but do not show draft.
      settlement = { outcome: "unknown", reasonCode: "session-projection-unavailable" };
    }
    if (settlement.outcome === "completed" && messageRef && sessionRevision) {
      this.#events.publish("message.completed", { sessionRef: this.sessionRef, operationRef: this.operationRef, ...this.#correlation(),
        messageRef, sessionRevision, truncated: this.#truncated });
    }
    this.#events.publish("operation.settled", { sessionRef: this.sessionRef, operationRef: this.operationRef, ...this.#correlation(),
      messageRef, sessionRevision, settlement: settlement.outcome,
      taskStatus,
      reasonCode: settlement.outcome === "completed" ? null : settlement.reasonCode ?? "operation-settlement-unknown" });
  }
}
