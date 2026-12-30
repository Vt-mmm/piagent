import type { SessionRow } from "../../contracts/generated/session-catalog-v1.ts";
import { sessionNeed } from "./attention-view-model.ts";
import type { LiveConversation } from "./live-state-view-model.ts";

export type SessionActivity = "running" | "elsewhere" | "attention" | "recovery" | "failed" | "idle";

// running · needs a decision · needs recovery · failed last turn · idle
export function sessionActivity(session: SessionRow, live?: LiveConversation): SessionActivity {
  if (sessionNeed(session, live)) return "attention";
  if (live && !live.complete) return "running";
  if (session.state === "terminal-owned") return "elsewhere";
  if (session.state === "recovery-required") return "recovery";
  if (session.needsAttention) return "attention";
  if (live?.complete && live.error) return "failed";
  return session.liveState === "running" ? "running" : "idle";
}

type Group = { projectRef: string; sessions: SessionRow[] };
type Live = Readonly<Record<string, LiveConversation | undefined>>;
export type SessionSections<T extends Group> = { waiting: SessionRow[]; running: SessionRow[]; groups: T[] };

// A decision first, then a conversation to restart, then turns that ended unseen.
const WAITING_ORDER: Partial<Record<SessionActivity, number>> = { attention: 0, recovery: 1, failed: 2, idle: 3 };

// The sidebar's order: what waits for the member, what runs, then the rest by
// project. Each conversation is listed once.
export function sessionSections<T extends Group>(groups: readonly T[], live: Live, unseen: ReadonlySet<string>): SessionSections<T> {
  const waiting: SessionRow[] = [], running: SessionRow[] = [], rest: T[] = [];
  const activity = (session: SessionRow) => sessionActivity(session, live[session.sessionRef]);
  for (const group of groups) {
    const quiet: SessionRow[] = [];
    for (const session of group.sessions) {
      const state = activity(session);
      if (state === "running" || state === "elsewhere") running.push(session);
      else if (state !== "idle" || unseen.has(session.sessionRef)) waiting.push(session);
      else quiet.push(session);
    }
    if (quiet.length) rest.push({ ...group, sessions: quiet });
  }
  waiting.sort((left, right) => (WAITING_ORDER[activity(left)] ?? 4) - (WAITING_ORDER[activity(right)] ?? 4));
  return { waiting, running, groups: rest };
}

// The conversation `step` places away in the sidebar's order, wrapping at both
// ends; without an open one, the first or the last.
export function neighbourSession(sections: SessionSections<Group>, openRef: string | undefined, step: 1 | -1): string | undefined {
  const refs = [...sections.waiting, ...sections.running, ...sections.groups.flatMap((group) => group.sessions)].map((session) => session.sessionRef);
  if (!refs.length) return undefined;
  const at = openRef ? refs.indexOf(openRef) : -1;
  return at < 0 ? refs[step > 0 ? 0 : refs.length - 1] : refs[(at + step + refs.length) % refs.length];
}

// The next conversation that waits for the member, after the open one.
export function nextWaiting(waiting: readonly SessionRow[], openRef: string | undefined): string | undefined {
  const at = waiting.findIndex((session) => session.sessionRef === openRef);
  const next = waiting[(at + 1) % Math.max(1, waiting.length)];
  return next && next.sessionRef !== openRef ? next.sessionRef : undefined;
}

// How long a turn has run, as a clock: 0:07, 12:40, 1:02:09.
export function runClock(startedAt: string | undefined, now: number): string | null {
  const started = Date.parse(startedAt ?? "");
  if (!Number.isFinite(started)) return null;
  const seconds = Math.max(0, Math.floor((now - started) / 1_000)), pad = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(seconds / 3_600), minutes = Math.floor(seconds / 60) % 60;
  return hours ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}` : `${minutes}:${pad(seconds % 60)}`;
}
