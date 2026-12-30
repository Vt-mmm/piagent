import assert from "node:assert/strict";
import { test } from "node:test";

import { neighbourSession, nextWaiting, runClock, sessionActivity, sessionSections } from "../packages/piagent-webui/client/src/session-order.ts";

const session = (sessionRef, extra = {}) => ({ sessionRef, title: sessionRef, archived: false, state: "gateway-owned", liveState: "idle", needsAttention: false, ...extra });
const live = (extra = {}) => ({ user: "u", assistant: "", attachments: [], activities: [], operationRef: "op-1", complete: false, error: null, ...extra });
const refs = (sessions) => sessions.map((item) => item.sessionRef);

const groups = [
  { projectRef: "web", label: "web", sessions: [session("quiet-1"), session("runs"), session("ended"), session("asks", { liveState: "waiting-approval" })] },
  { projectRef: "api", label: "api", sessions: [session("stuck", { state: "recovery-required", needsAttention: true, liveState: "uncertain" }), session("terminal", { state: "terminal-owned" })] },
  { projectRef: "notes", label: "notes", sessions: [session("quiet-2")] }
];
const sections = sessionSections(groups, { runs: live() }, new Set(["ended"]));

test("each conversation is listed once: waiting, running, then its project", () => {
  assert.deepEqual(refs(sections.waiting), ["asks", "stuck", "ended"]);
  assert.deepEqual(refs(sections.running), ["runs", "terminal"]);
  assert.deepEqual(sections.groups.map((group) => [group.label, refs(group.sessions)]), [["web", ["quiet-1"]], ["notes", ["quiet-2"]]], "a project with nothing quiet leaves the list");
});

test("a running turn that asks waits for the member; a failed one says so", () => {
  assert.equal(sessionActivity(session("a", { liveState: "waiting-approval" }), live()), "attention");
  assert.equal(sessionActivity(session("a"), live({ complete: true, error: "upstream_unavailable" })), "failed");
  assert.equal(sessionActivity(session("a"), live({ complete: true })), "idle");
});

test("next and previous follow the sidebar's order and wrap", () => {
  assert.equal(neighbourSession(sections, "ended", 1), "runs");
  assert.equal(neighbourSession(sections, "asks", -1), "quiet-2");
  assert.equal(neighbourSession(sections, "quiet-2", 1), "asks");
  assert.equal(neighbourSession(sections, undefined, 1), "asks");
  assert.equal(neighbourSession(sections, undefined, -1), "quiet-2");
  assert.equal(neighbourSession({ waiting: [], running: [], groups: [] }, undefined, 1), undefined);
});

test("the next waiting conversation is never the open one", () => {
  assert.equal(nextWaiting(sections.waiting, "quiet-1"), "asks");
  assert.equal(nextWaiting(sections.waiting, "asks"), "stuck");
  assert.equal(nextWaiting(sections.waiting, "ended"), "asks");
  assert.equal(nextWaiting([session("only")], "only"), undefined);
  assert.equal(nextWaiting([], undefined), undefined);
});

test("the run clock counts from the start of the turn", () => {
  const start = "2026-10-09T10:00:00.000Z", at = (seconds) => Date.parse(start) + seconds * 1_000;
  assert.equal(runClock(start, at(7)), "0:07");
  assert.equal(runClock(start, at(760)), "12:40");
  assert.equal(runClock(start, at(3_729)), "1:02:09");
  assert.equal(runClock(start, at(-5)), "0:00", "a clock behind the Gateway's does not go negative");
  assert.equal(runClock(undefined, at(1)), null);
});
