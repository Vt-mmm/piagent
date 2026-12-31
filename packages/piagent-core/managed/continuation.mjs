import { checkpointsOf } from './checkpoints.mjs';
import { takeWorkspaceMemberEditNotice } from '../runtime/session/workspace-member-edits.mjs';
import { unfinished, planText, currentPlan, workflowPolicy } from './workflow.mjs';
import { failureCode } from '../runtime/managed-failure.mjs';
import { providerResumeMessage, resumeMessage } from './studio-link.mjs';

// A main agent often ends its turn between the steps of its own checklist
// ("STEP06 done, STEP07 next"), though the member asked for all of them.
// Under plan "require" the harness sends it back to the next open step, as a
// new run (as if the member had sent "continue": each round gets its own
// helpers, checks and review), until the checklist is done, the member stops
// it, a round fails, or IDLE_ROUNDS rounds in a row change nothing.
export const IDLE_ROUNDS = 2;
// A checklist holds at most 30 steps: one round per step at most.
export const MAX_ROUNDS = 30;
// How the member's message ended, shown under the last answer.
export const TURN_END_ENTRY = 'agent-watch-turn-end';
export const TURN_END_STATES = ['done', 'midway', 'failed', 'cancelled'];
// A round cut by a passing failure of the model provider (its error event in
// the middle of an answer, an answer cut or never sent) is asked again by the
// turn's own retry; where that retry does not run (the WebUI does not replay a
// round once a tool ran), the next round starts by itself after a pause: at
// most PROVIDER_RESUME_DELAYS_MS.length times per member message, 15 s
// doubling to 5 min (about 23 min in all); a round that ends well resets it.
export const PROVIDER_RESUME_CODES = new Set(['upstream_server_error', 'upstream_interrupted', 'upstream_incomplete', 'upstream_timeout', 'upstream_unavailable', 'connector_execution_failed', 'output_limit_exceeded']);
export const PROVIDER_RESUME_DELAYS_MS = [15_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000];

const completed = plan => plan?.plan?.filter(p => p.status === 'completed').length ?? 0;
const deferred = plan => plan?.plan?.filter(p => p.status === 'deferred').length ?? 0;

export class Continuation {
  constructor(policy) {
    Object.assign(this, { policy, rounds: 0, idle: 0, touched: false, reason: null, startDone: 0 });
  }
  // A round is about to start: what its progress is measured from.
  begin(plan) { this.startDone = completed(plan); }
  // A round ended (its run closed). The message that starts the next round,
  // or null: then `reason` says why the harness stopped sending it back.
  next({ plan, planUpdated, changed, stopped, failed }) {
    if (planUpdated) this.touched = true;
    if (stopped) { this.reason = 'stopped'; return null; }
    if (failed) { this.reason = 'failed'; return null; }
    if (!this.touched || !unfinished(plan)) { this.reason = null; return null; }
    if (this.policy.plan !== 'require') { this.reason = 'policy'; return null; }
    // The member's own round always gets one round back; a harness round
    // that neither completed a step nor changed code counts as idle.
    if (this.rounds > 0) this.idle = completed(plan) > this.startDone || changed ? 0 : this.idle + 1;
    if (this.idle >= IDLE_ROUNDS) { this.reason = 'idle'; return null; }
    if (this.rounds >= MAX_ROUNDS) { this.reason = 'limit'; return null; }
    this.rounds += 1;
    const steps = plan.plan.length, done = completed(plan), open = steps - done - deferred(plan);
    return { customType: 'agent-watch-process', display: true,
      content: `Harness: your checklist still has ${open} open step(s) (${done}/${steps} completed):\n${planText(plan)}\nThe member asked for all of it, unless they told you to stop at this point. Continue with the next open step now and keep going until every step is completed; update the checklist with update_plan as you go. Do not stop to report progress between steps. If the member asked you to stop here (to review a plan before any change, for example) or you cannot go on without them (a decision, access, a service that is not running), ask with ask_user instead of going on. If a step is no longer needed, take it out of the checklist and say why in your final answer.`,
      details: { phase: 'continue', round: this.rounds, maxRounds: MAX_ROUNDS, planOpen: open, planDone: done, planSteps: steps, ...(this.idle ? { idle: this.idle } : {}) } };
  }
}

// How a member's message ended: every step done (or answered without a
// checklist), stopped with steps open (and why the harness did not go on),
// failed (which role, which kind) or stopped by the member.
export function turnEnd(continuation, plan, { stopped, failure, unchecked = false }) {
  const steps = continuation.touched ? plan?.plan?.length ?? 0 : 0, done = continuation.touched ? completed(plan) : 0;
  const state = stopped ? 'cancelled' : failure ? 'failed' : continuation.touched && unfinished(plan) ? 'midway' : 'done';
  const later = continuation.touched ? deferred(plan) : 0;
  return { state, planSteps: steps, planDone: done, ...(later ? { planDeferred: later } : {}), rounds: continuation.rounds,
    ...(state === 'midway' && continuation.reason ? { reason: continuation.reason } : {}),
    // Done, but no check passed on the final code: said beside "done" (owner, 2026-11-16).
    ...(state === 'done' && unchecked ? { unchecked: true } : {}),
    ...(state === 'failed' ? { role: failure.role ?? 'main', code: String(failure.code || 'unknown').toLowerCase().replace(/[^a-z0-9_]+/g, '_').slice(0, 64) } : {}),
    at: new Date().toISOString() };
}

// One member message: its round, then the rounds the harness adds while the
// checklist has open steps. `runRound(text, deliver)` runs one Studio run and
// returns { result, preflight, planUpdated, changed, closeFailed }. A message the member
// sends while a round closes (no model runs then) becomes the next round;
// Stop ends the turn. Listeners hear "settled" once, after the last round.
// "tiếp tục", "continue", the dashboard's Continue button: the member asks
// for the open checklist, so it is this message's work even before the agent
// touches it again.
const CONTINUE = /^(tiep tuc|lam tiep|lam not|continue|go on|keep going|resume)\b/;
export function asksToContinue(text) {
  const normal = String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase().trim();
  return normal.length <= 60 && CONTINUE.test(normal);
}
const fresh = (self, manager, text) => {
  self.memberRequest = text; // rounds the harness adds keep it (delivery-gate.mjs)
  const continuation = new Continuation(workflowPolicy(self.manifest));
  if (asksToContinue(text) && unfinished(currentPlan(manager))) continuation.touched = true;
  return continuation;
};

export async function memberTurn(self, { manager, prompt, runRound }, text, deliver) {
  const notice = takeWorkspaceMemberEditNotice(manager);
  if (notice) await self.session.sendCustomMessage(notice, { triggerTurn: false });
  // /undo from the WebUI (the Terminal has its own command): the last turn's
  // files go back, said in a note, with no model request (checkpoints.mjs).
  if (/^\s*\/undo\s*$/.test(text)) {
    const { text: content, ...undo } = await checkpointsOf(self).undo();
    await self.session.sendCustomMessage({ customType: 'agent-watch-process', content, display: true, details: { phase: 'undo', undo } }, { triggerTurn: false });
    return;
  }
  let continuation = fresh(self, manager, text), result, waiting = null, ended = null, providerResumes = 0;
  self.stopRequested = false; self.queued = [];
  try {
    for (let first = true; ; first = false) {
      continuation.begin(currentPlan(manager));
      self.between = false;
      let round;
      try { round = await runRound(text, deliver); }
      catch (error) { waiting?.reject(error); waiting = null; throw error; }
      if (first) result = round.result; else waiting?.resolve(round.result);
      waiting = null;
      const last = self.session.messages.findLast(m => m.role === 'assistant');
      let stopped = self.stopRequested || last?.stopReason === 'aborted';
      const failure = round.preflight || last?.stopReason === 'error' ? { role: 'main', code: failureCode(last?.errorMessage ?? '') }
        : round.closeFailed ? { role: 'main', code: round.closeFailed } : null;
      // A round cut because Studio or the way to it stopped answering (an
      // update overnight) goes on once Studio is back, however long that
      // takes; Stop ends the wait (studio-link.mjs).
      let resume = null;
      if (failure && !stopped && !self.queued.length && self.studioLink?.waits(failure.code)) {
        try { const back = await self.studioLink.waitUntilBack({ phase: 'continue', code: failure.code, conversation: manager.getSessionId?.() ?? null }); resume = back && resumeMessage(back, failure.code); }
        catch { /* stopped while waiting */ }
        stopped ||= self.stopRequested;
        if (round.planUpdated) continuation.touched = true;
      }
      const delays = self.providerResumeDelaysMs ?? PROVIDER_RESUME_DELAYS_MS;
      if (!failure) providerResumes = 0;
      else if (!resume && !stopped && !self.queued.length && PROVIDER_RESUME_CODES.has(failure.code) && providerResumes < delays.length) {
        const delay = delays[providerResumes++], conversation = manager.getSessionId?.() ?? null;
        self.studioLink?.log({ kind: 'provider_retry', code: failure.code, attempt: providerResumes, of: delays.length, delay_ms: delay, conversation });
        self.notify({ type: 'managed_provider_retry', code: failure.code, attempt: providerResumes, of: delays.length, delayMs: delay });
        self.studioLink?.status(`The model provider failed while answering (${failure.code}). Going on in ${Math.round(delay / 1000)} s (${providerResumes}/${delays.length}). Esc stops.`);
        try { await (self.studioLink ? self.studioLink.hold(delay) : new Promise(r => setTimeout(r, delay))); resume = providerResumeMessage(failure.code, providerResumes, delays.length); }
        catch { /* stopped while waiting */ }
        stopped ||= self.stopRequested;
        if (round.planUpdated) continuation.touched = true;
      } else if (PROVIDER_RESUME_CODES.has(failure.code) && providerResumes >= delays.length)
        self.studioLink?.log({ kind: 'provider_retry', code: failure.code, outcome: 'gave_up', attempts: providerResumes, conversation: manager.getSessionId?.() ?? null });
      const plan = currentPlan(manager), message = resume && !stopped ? resume : continuation.next({ plan, planUpdated: round.planUpdated, changed: round.changed, stopped, failed: !!failure });
      if (self.queued.length) {
        // The member wrote while the round closed: theirs is the next round,
        // a new request (Stop before it applied to the round before).
        waiting = self.queued.shift(); self.stopRequested = false;
        const next = waiting; text = next.text;
        deliver = () => prompt(next.text, { ...next.options, expandPromptTemplates: false });
        continuation = fresh(self, manager, next.text);
      } else if (message) {
        text = message.content;
        deliver = () => { self.nextPurpose = 'continue'; return self.session.sendCustomMessage(message, { triggerTurn: true }); };
      } else { ended = turnEnd(continuation, plan, { stopped, failure, unchecked: self.run?.uncheckedEnd === true }); break; }
    }
  } finally {
    self.between = false;
    for (const queued of self.queued.splice(0)) queued.reject(Error('managed-turn-stopped'));
    // How the member's message ended: an entry of the conversation (not a
    // message: the model never reads it), shown under the last answer, and
    // told to listeners (the company Terminal).
    if (ended) {
      try { manager.appendCustomEntry(TURN_END_ENTRY, ended); } catch { /* the answer stands */ }
      self.notify({ type: 'managed_turn_end', end: ended, text: turnEndText(ended) });
    }
    self.activePrompt = false;
    self.notify({ type: 'agent_settled' });
  }
  return result;
}

// The plain text of a turn's end (the Terminal shows it; the WebUI reads details).
export function turnEndText(end) {
  if (end.state === 'cancelled') return 'Turn stopped by the member.';
  if (end.state === 'failed') return `Turn failed: ${end.role} agent, ${end.code}. Send "continue" to go on.`;
  if (end.state === 'midway') return `Turn ended with ${end.planSteps - end.planDone - (end.planDeferred ?? 0)} of ${end.planSteps} checklist step(s) open${end.reason === 'idle' ? `: the agent stopped ${IDLE_ROUNDS} times in a row without progress` : end.reason === 'limit' ? `: ${MAX_ROUNDS} rounds reached` : ''}. Send "continue" to go on.`;
  if (end.planDeferred) return `Done: ${end.planDone} of ${end.planSteps} checklist steps completed, ${end.planDeferred} left for later.`;
  return `${end.planSteps ? `Done: all ${end.planSteps} checklist steps completed.` : 'Done.'}${end.unchecked ? ' No check passed on the final code.' : ''}`;
}
