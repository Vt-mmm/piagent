import { reviewUnavailableReason } from './patch-snapshot.mjs';
import { failureCode, unnamedFailureText } from '../runtime/managed-failure.mjs';
import { TsDiagnostics } from './ts-diagnostics.mjs';
import { checkpointsOf } from './checkpoints.mjs';
import { declaredChecks, detectedChecks, repositoryChecks, isCheckCommand, isReadOnlyCommand, nonCodePath, onlyNonCode } from './repository-checks.mjs';
export { declaredChecks, detectedChecks, repositoryChecks, isCheckCommand, isReadOnlyCommand, nonCodePath, onlyNonCode };
import { askCheckScope, asksFullChecks, beforeCheckOrPush, checkScope, suitePart } from './check-questions.mjs';
import { recordCheck, relevantChecks } from './check-evidence.mjs';
import { LANE_LIMITS, patchStats, changeLane, lanePolicy } from './risk-lanes.mjs';
import { expectationsText, isTrial, trialAsk, writeExpectations } from './expectations.mjs';
import { briefCounts, decisionsText, ledgerGuard, ledgerOf, ledgerWords, reviewFocus, saveLedger, setStatus, settleLedger } from './ledger.mjs';
import { planPhase, phaseHead, PHASE_PROMPT } from './plan-phase.mjs';
import { reviewOvertaken } from './review-overtaken.mjs';
import { alwaysBypass } from './permission.mjs';
import { orderText, reviewCovers, reviewFresh } from './delivery-gate.mjs';

// The process layer of the company harness: a plan for multi-step work, the
// repository's checks after a code change, an independent review of the patch.
// Studio's Harness sets the policy. "suggest" tells the agent and records what
// happened; "require" is enforced here, in code, before a code-changing turn
// ends: the agent is sent back at most max_fix_loops times.
const MODES = ['off', 'suggest', 'require'];
export function workflowPolicy(manifest) {
  const config = manifest?.harness?.configuration ?? {}, w = config.workflow ?? {};
  const mode = value => MODES.includes(value) ? value : 'suggest';
  const loops = Number.isInteger(w.max_fix_loops) && w.max_fix_loops >= 0 && w.max_fix_loops <= 3 ? w.max_fix_loops : 2;
  // A review needs a review helper; without one in the Harness it is off.
  return { plan: mode(w.plan), verify: mode(w.verify), review: config.review ? mode(w.review) : 'off', maxFixLoops: loops, lanes: w.lanes !== false };
}
// Always bypass (owner, 2026-12-30): the process advises and never stops the
// work. What the Harness requires is only suggested, no change is raised to a
// stricter lane, no edit waits for a plan and no objection has to be answered.
// Plan "require" still carries an unfinished checklist on to its next step
// (continuation.mjs): that keeps the work going.
export const openPolicy = policy => {
  const ease = mode => mode === 'require' ? 'suggest' : mode;
  return { ...policy, verify: ease(policy.verify), review: ease(policy.review), lanes: false, open: true };
};
export const policyFor = owner => alwaysBypass(owner) ? openPolicy(workflowPolicy(owner.manifest)) : workflowPolicy(owner.manifest);

// update_plan: the agent's checklist, kept as a session entry so it survives
// compaction and "continue", and shown to the member beside the conversation.
export const PLAN_ENTRY = 'agent-watch-plan';
// "deferred": left for later at the member's word, or no longer needed: not
// done, not open either.
const STATUS = ['pending', 'in_progress', 'completed', 'deferred'];
export function normalizePlan(args) {
  const plan = Array.isArray(args?.plan) ? args.plan : [];
  if (plan.length < 1 || plan.length > 30 || plan.some(p => typeof p?.step !== 'string' || !p.step.trim() || p.step.length > 200 || !STATUS.includes(p.status)))
    throw Error('managed-plan-invalid: send 1 to 30 steps, each {step, status} with status pending, in_progress, completed or deferred.');
  if (plan.filter(p => p.status === 'in_progress').length > 1) throw Error('managed-plan-invalid: mark at most one step in_progress.');
  return { plan: plan.map(p => ({ step: p.step.trim(), status: p.status, ...(typeof p.source === 'string' && p.source.trim() ? { source: p.source.trim().slice(0, 60) } : {}) })), explanation: typeof args.explanation === 'string' ? args.explanation.slice(0, 300) : '' };
}
export function currentPlan(manager) {
  return manager.getEntries().filter(e => e.type === 'custom' && e.customType === PLAN_ENTRY).at(-1)?.data ?? null;
}
export const unfinished = plan => !!plan?.plan?.some(p => p.status === 'pending' || p.status === 'in_progress');
export function planText(plan) {
  return plan?.plan?.map((p, i) => `${i + 1}. [${p.status === 'completed' ? 'x' : p.status === 'in_progress' ? '>' : p.status === 'deferred' ? '-' : ' '}] ${p.step}`).join('\n') ?? '';
}
export function planTool(run) {
  return { name: 'update_plan', label: 'Plan',
    description: 'Keep a short checklist for work with several steps. Send the whole list each time; mark the step you work on in_progress and finished steps completed. Mark a step deferred when the member asked to leave it for later or it is no longer needed, and say why in your answer; never mark completed a step you did not do. The member sees the checklist next to the conversation.',
    parameters: { type: 'object', properties: { explanation: { type: 'string', maxLength: 300 }, plan: { type: 'array', minItems: 1, maxItems: 30,
      items: { type: 'object', properties: { step: { type: 'string', minLength: 1, maxLength: 200 }, status: { type: 'string', enum: STATUS }, source: { type: 'string', maxLength: 60, description: 'For a step added after the first checklist: where it came from (review o3, advisor, explore, member).' } }, required: ['step', 'status'], additionalProperties: false } } },
      required: ['plan'], additionalProperties: false },
    // Some models send the list as a JSON string; it is read as the list.
    prepareArguments: args => {
      if (typeof args?.plan !== 'string') return args;
      try { const plan = JSON.parse(args.plan); return Array.isArray(plan) ? { ...args, plan } : args; } catch { return args; }
    },
    execute: async (_id, args) => run(normalizePlan(args)) };
}

// Session persistence belongs to the plan tool, not session orchestration.
export function sessionPlanTool(owner) {
  return planTool(async plan => {
    const manager = owner.session.sessionManager, phase = planPhase(owner.run, currentPlan(manager), plan), entry = { ...plan, phase, at: new Date().toISOString() };
    phase.head = phaseHead(entry); // what the Terminal and the dashboard show above the checklist
    manager.appendCustomEntry(PLAN_ENTRY, entry);
    if (owner.run) owner.run.planUpdated = true;
    return { content: [{ type: 'text', text: `Plan updated: ${plan.plan.filter(p => p.status === 'completed').length}/${plan.plan.length} steps completed. ${phaseHead(entry)}.` }], details: { plan: plan.plan, phase } };
  });
}

// The guidance a policy adds to the main agent's system prompt.
export function workflowPrompt(policy, checks) {
  if (policy.open) return openPrompt(policy, checks);
  const lines = [];
  if (policy.plan !== 'off') lines.push(`- Plan: for work with several steps keep a checklist with update_plan and update it as you go. When the member asks for several items (plans, files, tickets), put every item in the checklist and work through all of them; do not end your turn to report between items.${policy.plan === 'require' ? ' For a complex task, file edits are refused until a plan exists. A checklist left with pending steps sends you back to the next one until every step is completed or deferred: if you cannot go on without the member, ask with ask_user. Mark a step deferred only when the member asked to leave it for later, it is no longer needed, or the phase is full; never mark completed a step you did not do.' : ''}${PHASE_PROMPT}`);
  if (policy.verify !== 'off') {
    const list = checks.commands.length ? `${checks.commands.map(c => '`' + c + '`').join(', ')}${checks.source === 'detected' ? ' (detected; the repository declares none in AGENTS.md "## Checks")' : ''}` : 'none declared: choose the tests, type check or build that cover the change';
    lines.push(`- Verify: after changing code, run the tests that cover the change (one file, a filter, one package) and fix failures before you finish; after a failure rerun the part that failed. Do not choose the whole test suite yourself: it can take long, so the harness asks the member before a full run and before a push. Repository checks: ${list}.${policy.verify === 'require' ? ' The turn does not end until a check has passed on the final code.' : ''} Only the member may skip the checks: when they ask to, call waive_checks with their words; never skip them on your own.`);
  }
  // What each severity asks: blocking is fixed or argued, major decided, minor only listed.
  const severities = ' Blocking findings: fix them, or reject one with resolve_objection and the reviewer judges your reason; a disagreement that remains goes to the member. Major findings: fix them or reject them with resolve_objection; no new review follows. Minor findings are listed for the member and need nothing.';
  if (policy.review !== 'off') lines.push(policy.review === 'require' ? `- Review: the harness has the change reviewed by an independent reviewer before your commit or push goes through (or when you finish, without one), and after a fix of blocking findings only what you changed; do not ask for a review yourself. Finish the change and run its checks first, then commit once: a commit or push it holds is repeated after you answered the findings.${severities}`
    : `- Review: when your code change is finished, ask the review helper (delegate role "review") once, before you commit; ask again only after fixing blocking findings.${severities}`);
  if (policy.lanes && (policy.verify !== 'off' || policy.review !== 'off')) {
    const L = LANE_LIMITS;
    lines.push(`- Size: the process follows the size of your change. A small change (at most ${L.tinyFiles} files and ${L.tinyLines} changed lines, no migration, auth, security, CI, dependency or AGENTS.md file) ends after its checks, without a review: do not ask for one. A risky change (a complex request, one of those files, more than ${L.riskyFiles} files or ${L.riskyLines} lines) must pass the checks${policy.review !== 'off' ? ' and the harness review' : ''} even where they are only suggested.`);
  }
  return lines.length ? `\n\nProcess for code changes (company Harness):\n${lines.join('\n')}\n${process.platform === 'darwin' ? 'A bash command stops after 10 minutes unless you pass timeout in seconds, at most 1800: a long suite needs that, not another tool. End-to-end and UI checks run in bash with the project\'s Playwright (@playwright/test; add it with npm when the project lacks it) and the browsers installed on this Mac, against a server the test or start_process starts; while a local proxy listens they need run_with_network. When Playwright\'s browsers are missing, ask with run_on_host to run `npx playwright install chromium`.' : 'End-to-end tests that start a local server and a browser run through run_with_network, which the user approves.'} If a check cannot run because the machine lacks something (a runtime such as a JDK, Docker, a database or another service, the network), do not stop there: request the approval that makes it run (run_with_network, run_with_docker, start_docker, or run_on_host to install what is missing) or ask the member with ask_user; never install or start anything without that approval.\nA command stops after 10 minutes and anything left running in the background stops when the turn ends: run the checks that cover your change first and a long suite in parts, not in the background.${process.platform === 'darwin' ? ' A dev server, watcher or local service you need across turns runs with start_process (read it with process_output, stop it with stop_process).' : ''}` : '';
}

// The same guidance in Always bypass: advice, with nothing refused or sent back.
function openPrompt(policy, checks) {
  const lines = [];
  if (policy.plan !== 'off') lines.push('- For work with several steps keep a short checklist with update_plan and work through all of it; do not end your turn to report between items.');
  if (policy.verify !== 'off') lines.push(`- After changing code, run the tests that cover the change and fix what fails; run the whole suite only when the change or the member calls for it.${checks.commands.length ? ` Repository checks: ${checks.commands.map(c => '`' + c + '`').join(', ')}.` : ''} Say in your answer what you did not check.`);
  if (policy.review !== 'off') lines.push('- For a large or risky change you may ask the review helper (delegate role "review") once, before you commit; a small change needs none.');
  return lines.length ? `\n\nProcess for code changes (advice: in Always bypass nothing here is enforced):\n${lines.join('\n')}\nA bash command stops after 10 minutes unless you pass timeout in seconds, at most 1800. A server or watcher you need across turns runs with start_process. When the machine lacks something a check needs, install or start it.` : '';
}

// Every helper checks the brief it was given: it may object with evidence, it
// never decides and never answers another question instead. The main agent
// decides and answers the objection (objections.mjs).
export const BRIEF_ISSUE_KINDS = ['wrong_premise', 'conflicts_with_request', 'ambiguous', 'out_of_scope'];
export const BRIEF_CHECK = 'The member\'s request is quoted above the brief, and the brief is a reading of it. Check the brief against the request and against what you find. Object only when acting on the brief as written would give a wrong or wasted answer: it states as fact something the code or sources contradict, it conflicts with the request, it is too ambiguous to answer, or it asks for work the request does not need. A guess the brief marks as a guess ("if any", "for example", "maybe") that turns out empty is not an objection: say what you found. When you object, say so first with evidence, then answer what can be answered: the main agent decides. Never answer a different question in silence, and do not object to a brief that is only short or worded differently from the request.';
export const BRIEF_ISSUES_JSON = '"brief_issues":[{"kind":"wrong_premise|conflicts_with_request|ambiguous|out_of_scope","detail":"what is wrong with the brief","evidence":"file:line, the member\'s words or a source URL"}]';
export const REVIEW_PROMPT = `You review a patch for the company coding assistant. The patch snapshot below is immutable; read files to check the code around it. Report only problems that matter: incorrect behaviour, regressions, security issues, parts of the request that are missing, changed behaviour without tests. Do not report style or preferences. Classify each finding: blocking (must be fixed before the work is done), major, or minor. ${BRIEF_CHECK} End your answer with one JSON object in a \`\`\`json block: {"findings":[{"severity":"blocking|major|minor","file":"path","line":1,"issue":"what is wrong","evidence":"why"}],${BRIEF_ISSUES_JSON},"summary":"one sentence"}. Use an empty findings list when the patch is fine and an empty brief_issues list when the brief is sound. You cannot change files or delegate.`;
const clip = (value, n) => typeof value === 'string' ? value.slice(0, n) : '';
// A helper's objections to its brief, from its answer; null when it gave no valid JSON.
export function briefIssues(text) {
  const blocks = [...String(text).matchAll(/```json\s*([\s\S]*?)```/g)].map(m => m[1]);
  for (const raw of blocks.reverse()) {
    try {
      const value = JSON.parse(raw);
      if (!Array.isArray(value?.brief_issues)) continue;
      return value.brief_issues.filter(i => BRIEF_ISSUE_KINDS.includes(i?.kind) && typeof i.detail === 'string' && i.detail.trim()).slice(0, 5)
        .map(i => ({ kind: i.kind, detail: clip(i.detail.trim(), 400), evidence: clip(i.evidence, 300) }));
    } catch { /* not this block */ }
  }
  return null;
}
// The reviewer's findings from its answer; null when it gave no valid JSON.
export function reviewFindings(text) {
  const blocks = [...String(text).matchAll(/```json\s*([\s\S]*?)```/g)].map(m => m[1]);
  for (const raw of blocks.reverse()) {
    try {
      const value = JSON.parse(raw);
      if (!Array.isArray(value?.findings)) continue;
      return value.findings.filter(f => ['blocking', 'major', 'minor'].includes(f?.severity) && typeof f.issue === 'string' && f.issue.trim()).slice(0, 20)
        .map(f => ({ severity: f.severity, file: clip(f.file, 300), line: Number.isSafeInteger(f.line) && f.line > 0 ? f.line : null, issue: clip(f.issue, 500), evidence: clip(f.evidence, 500) }));
    } catch { /* not this block */ }
  }
  return null;
}
const where = f => f.file ? ` ${f.file}${f.line ? ':' + f.line : ''}` : '';
export const findingText = f => `[${f.severity}]${where(f)} — ${f.issue}${f.evidence ? `\n   Evidence: ${f.evidence}` : ''}`;

// A change made by a turn that stopped before its process ran (stopped by the
// member, a failed request, a crash) stays the next turn's to settle: that run
// compares against the code before the change ("continue"). A turn whose
// process ran to its end and reported what is missing is settled as reported;
// later messages are not sent back for it again.
export const BASELINE_ENTRY = 'agent-watch-baseline';
export function pendingBaseline(manager) {
  const last = manager.getEntries().filter(e => e.type === 'custom' && e.customType === BASELINE_ENTRY).at(-1)?.data;
  return last && last.settled === false && typeof last.digest === 'string' ? last.digest : null;
}
// The files that unsettled turn changed: its digest covers only those.
// The commit that unsettled turn started from: its digest is taken against it.
export function pendingHead(manager) {
  const last = manager.getEntries().filter(e => e.type === 'custom' && e.customType === BASELINE_ENTRY).at(-1)?.data;
  return last?.settled === false && typeof last.head === 'string' ? last.head : null;
}
export function pendingPaths(manager) {
  const last = manager.getEntries().filter(e => e.type === 'custom' && e.customType === BASELINE_ENTRY).at(-1)?.data;
  return last?.settled === false && Array.isArray(last.paths) ? last.paths.filter(p => typeof p === 'string' && p).slice(0, 2000) : [];
}

// A model that cannot write a valid plan is not stuck forever: after this many
// refused answers its edits go through and the run reports that.
export const PLAN_REFUSALS = 3;

// What happened in one run (one member message), for the gate and the report.
export class RunProcess {
  constructor(policy, { request, complex, checks }) {
    Object.assign(this, { policy, request: String(request ?? ''), complex, checks, startDigest: null, mutations: 0, lastCheck: null, checksRun: 0, checksFailed: 0,
      reviews: 0, blocking: 0, blockingOpen: 0, fixLoops: 0, planUpdated: false, planRefusals: new Set(), planSkipped: false, unplannedChange: false,
      unknownTools: 0, changed: false, verified: false, docsOnly: false, approvalDeclined: false, reviewed: false, reviewUnavailable: false, outcome: null, legacyOutcome: null,
      // The objection ledger (ledger.mjs), disagreements handed to the
      // member, the reviews the main agent
      // asked for, and where the harness last sent the agent back (to read
      // its answer and see whether the code moved).
      ledger: [], disputes: [], mainReviews: 0, minorFindings: 0,
      sentAt: null, sentDigest: null, rejudged: false, reviewSettled: false,
      // How much of the suite the member wants run (check-questions.mjs).
      scopeChoice: null, scopeWords: null, fullAsked: asksFullChecks(request), pushAllowedOn: undefined,
      // The patch's risk lane (workflow.lanes) and the main agent's own web lookups.
      lane: null, laneStats: null, laneDigest: null, webLookups: 0 });
  }
  // Plan "require" on a complex task that has no plan yet.
  planMissing(plan) {
    return this.policy.plan === 'require' && !this.policy.open && this.complex && !this.planUpdated && !unfinished(plan);
  }
  // Plan "require": the edits of a complex task are refused until a plan
  // exists: write and edit, and any command once a command has changed files
  // without one (models also edit through the shell). `answer` names the
  // model answer the call came from, so calls sent together count once.
  beforeEdit(name, plan, answer) {
    if (!this.planMissing(plan) || !(['write', 'edit'].includes(name) || (name === 'bash' && this.unplannedChange))) return;
    if (!this.planRefusals.has(answer) && this.planRefusals.size >= PLAN_REFUSALS) { this.planSkipped = true; return; }
    this.planRefusals.add(answer);
    throw Error('managed-plan-required: this is a multi-step task. Write a checklist with update_plan first, then repeat this call.');
  }
  // A command changed files while the required plan was missing.
  changedWithoutPlan() {
    this.unplannedChange = true; this.planSkipped = true;
  }
  // `owner`: the conversation the command ran in, for what passed in which repository.
  async afterTool(name, args, ok, digestOf, owner = null) {
    if (['write', 'edit'].includes(name) && ok) this.edited = true;
    if (ok && isTrial(name, args)) this.tried = true;
    if (name === 'bash' && isCheckCommand(args?.command, this.checks.commands)) {
      const scope = checkScope(args.command, this.checks.commands), digest = await digestOf(), last = this.lastCheck;
      this.checksRun += 1; if (!ok) this.checksFailed += 1;
      // A lint after a partial test run does not make it the whole suite.
      this.lastCheck = { ok, digest, mutations: this.mutations, scope: scope ?? (last?.scope === 'partial' && last.digest === digest ? 'partial' : 'other') };
      await recordCheck(this, owner, args.command, scope, ok, suitePart(args.command));
      // The member's "run it all" covers one run in each repository a push needs; after a failure they are asked again.
      if (scope === 'suite' && this.scopeChoice === 'full' && (!ok || !this.fullFor?.size)) { this.scopeChoice = null; this.fullFor = null; }
    // A command may change files, so it counts. Without a git repository to
    // compare the code against, one that only reads does not: counting every
    // command reported code changes in turns that only read and checked.
    } else if (['write', 'edit'].includes(name) && ok || name === 'bash' && (this.startDigest !== null || !isReadOnlyCommand(args?.command))) this.mutations += 1;
  }
  passedOn(digest) {
    const c = this.lastCheck;
    return !!c?.ok && (digest !== null && c.digest !== null ? c.digest === digest : c.mutations === this.mutations);
  }
  partOnlyOn(digest) { return this.passedOn(digest) && this.lastCheck.scope === 'partial'; }
  suitePassedOn(digest) { return this.passedOn(digest) && this.lastCheck.scope === 'suite'; }
  // A partial run counts unless the member wants the whole suite.
  verifiedOn(digest) { return this.passedOn(digest) && !(this.partOnlyOn(digest) && (this.fullAsked || this.scopeChoice === 'full')); }
  // Version 2 (a broker advertising "process-v2") adds whether code was
  // changed without the required plan and how many calls named no tool.
  // Version 3 adds helper objections, those the agent answered and the
  // disagreements handed to the member ("disputed"); older versions get the
  // outcome the run would have had without that.
  report(plan, version = 1) {
    // Steps left for later are not this run's work: Studio reads done/steps.
    const steps = (this.planUpdated || unfinished(plan) ? plan?.plan ?? [] : []).filter(p => p.status !== 'deferred');
    const fallback = this.changed ? 'interrupted' : 'no_change', count = n => Math.min(n, 1000);
    return { version, policy: { plan: this.policy.plan, verify: this.policy.verify, review: this.policy.review }, changed: this.changed,
      plan_steps: steps.length, plan_done: steps.filter(p => p.status === 'completed').length, checks: count(this.checksRun), checks_failed: count(this.checksFailed),
      verified: this.verified, reviews: count(this.reviews), reviewed: this.reviewed, blocking: count(this.blocking), blocking_open: Math.min(this.blockingOpen, this.blocking, 1000),
      fix_loops: this.fixLoops, outcome: (version === 3 ? this.outcome : this.legacyOutcome) ?? fallback,
      ...(version >= 2 ? { plan_skipped: this.planSkipped, unknown_tools: count(this.unknownTools) } : {}),
      ...(version === 3 ? { objections: count(briefCounts(this).objections), objections_answered: count(briefCounts(this).answered), disputes: count(this.disputes.length) } : {}) };
  }
}

// Before a turn ends: decide whether code changed, whether a check passed on
// the final code and whether the final patch was reviewed. With "require" the
// harness acts (asks for checks, runs the review, sends blocking findings back)
// within max_fix_loops; every turn that changed code ends with a status note.
// A finding, a failed claim or an objection to a brief is the agent's to fix
// or answer; the same disagreement a second time goes to the member.
export async function completionGate(managed, run, signal) {
  // Always bypass chosen while the turn ran opens its end too.
  if (alwaysBypass(managed) && !run.policy.open) run.policy = openPolicy(run.policy);
  const session = managed.session, configured = run.policy;
  let policy = configured;
  // The lane of the patch as it is now, read again only when it changed.
  const laneOf = async digest => {
    if (!configured.lanes) return configured;
    if (run.laneDigest === null || run.laneDigest !== digest) {
      let stats = null;
      try { stats = patchStats(await managed.patchSnapshot?.()); } catch { /* unreadable: standard */ }
      run.lane = changeLane(stats, run); run.laneStats = stats ? { files: stats.files, lines: stats.lines } : null; run.laneDigest = digest;
    }
    return lanePolicy(configured, run.lane);
  };
  const digestOf = async () => { try { return await (managed.changeDigest ?? managed.patchDigest).call(managed); } catch { return null; } };
  const reviewDigestOf = async () => { try { return await managed.patchDigest(); } catch { return null; } };
  const stopped = () => signal?.aborted || ['aborted', 'error'].includes(session.messages.findLast(m => m.role === 'assistant')?.stopReason);
  // A turn the harness starts is logged in Studio as the harness's (X-Agent-Purpose).
  const message = triggerTurn => (content, details) => { if (triggerTurn) managed.nextPurpose = 'harness'; return session.sendCustomMessage({ customType: 'agent-watch-process', content, display: true, details }, { triggerTurn }); };
  const send = message(true), note = message(false);
  // What the agent said after the harness sent it back: its answer.
  const answerSince = at => session.messages.slice(at ?? session.messages.length).filter(m => m.role === 'assistant')
    .map(m => (m.content ?? []).filter(p => p.type === 'text').map(p => p.text).join('\n')).join('\n').trim().slice(-3000);
  let digest = null, interrupted = false, verifyGaveUp = false;
  for (let step = 0; step < 16; step += 1) {
    digest = await digestOf();
    run.changed = run.startDigest !== null && digest !== null ? digest !== run.startDigest : run.startDigest !== null ? run.edited === true : run.mutations > 0; // code that cannot be read now: only a real edit says it changed
    // A check that passed still counts when the turn was cut off after it.
    if (run.changed) run.verified = run.verifiedOn(digest);
    run.docsOnly = run.changed && onlyNonCode(managed.ownPaths);
    policy = run.changed ? await laneOf(digest) : configured;
    if (stopped()) { interrupted = run.changed; break; }
    if (run.changed) {
      const reviewDigest = managed.review ? await reviewDigestOf() : null;
      const review = managed.review, fresh = reviewFresh(managed, reviewDigest) || await reviewCovers(managed, run, reviewDigest);
      run.reviewed = fresh; run.fixedAfterReview = fresh && !reviewFresh(managed, reviewDigest);
      run.blockingOpen = fresh ? review.blocking ?? 0 : run.blockingOpen;
      // Out of fix rounds the check stays unmet, but a required review still runs.
      if (policy.verify === 'require' && !run.verified && !verifyGaveUp && run.fixLoops >= policy.maxFixLoops) verifyGaveUp = true;
      // The member declined the approval a check needed (a JDK, Docker, the
      // network): asking again would only repeat the same answer.
      if (policy.verify === 'require' && !run.verified && run.approvalDeclined && run.fixLoops > 0) verifyGaveUp = true;
      // "Do not run" covered the code it was given for; new code is asked about again.
      if (run.scopeChoice === 'skip' && run.waivedDigest !== digest) run.scopeChoice = null;
      // How much to test is the member's call; asked once, not while a check is failing.
      if (policy.verify === 'require' && !run.docsOnly && !verifyGaveUp && run.waivedDigest !== digest && !run.scopeChoice && !run.fullAsked && run.lastCheck?.ok !== false && (!run.verified || run.partOnlyOn(digest))) {
        const answer = await askCheckScope(managed, { partPassed: run.partOnlyOn(digest), signal });
        if (stopped()) { interrupted = true; break; }
        if (answer) {
          run.scopeChoice = answer.choice; run.scopeWords = answer.words ?? null;
          if (answer.choice === 'skip') run.waivedDigest = digest; // the same record as waive_checks: this exact code, reported unverified
          run.verified = run.verifiedOn(digest);
        }
      }
      if (policy.verify === 'require' && (!run.verified || run.scopeWords) && !run.docsOnly && !verifyGaveUp && run.waivedDigest !== digest) {
        run.fixLoops += 1;
        const list = run.checks.commands.length ? relevantChecks(managed, run.checks.commands).map(c => '`' + c + '`').join(', ') : 'the tests, type check or build that cover the change';
        const words = run.scopeWords; run.scopeWords = null;
        const ask = words ? `The member answered about testing: "${String(words).slice(0, 500)}". Follow that and fix what fails.`
          : run.scopeChoice === 'partial' ? 'Run only the tests that cover your change (one file, a filter, one package), not the whole suite, and fix what fails.'
            : `Run the checks that cover your change (${list}) and fix what fails.${run.fullAsked || run.scopeChoice === 'full' ? ' The member wants the whole suite: a partial run does not count.' : ''}`;
        await send(`Harness process check: code changed in this turn, but no check has passed on the current code. ${ask} If a check cannot run because the machine lacks something (a runtime such as a JDK, Docker, a database or another service, the network), request the approval that makes it run (run_with_network, run_with_docker, start_docker, run_on_host) or ask the member with ask_user, then run it; install or start nothing without that approval. If it fails for a reason unrelated to your change, say so plainly.${orderText(managed, run)}`,
          { phase: 'verify', loop: run.fixLoops, maxLoops: policy.maxFixLoops, lastCheckFailed: run.lastCheck?.ok === false });
        continue;
      }
      if (policy.review === 'require' && !fresh && !run.reviewSettled) {
        await writeExpectations(managed, run, signal);
        if (stopped()) { interrupted = true; break; }
        const trial = await trialAsk(managed, run);
        if (trial) { await send(trial, { phase: 'trial' }); continue; }
        // After a round of findings the reviewer also reads the agent's answer to them.
        const answer = run.sentAt !== null ? answerSince(run.sentAt) + decisionsText(run, 'review') : '';
        // After a fix the reviewer checks its blocking findings and the files changed since.
        const focus = run.sentAt !== null ? await reviewFocus(managed) : null, previous = (review?.findings ?? []).filter(f => f.severity === 'blocking').map((f, i) => `${i + 1}. ${findingText(f)}`).join('\n');
        const brief = `Review the current patch against the member's request.\n\nChecks: ${run.partOnlyOn(digest) ? 'only part of the test suite passed on this code' : run.verified ? 'a repository check passed on this code' : 'no check has passed on this code'}.${focus ? '' : expectationsText(run)}${answer ? `\n\nThe main agent's answer to your previous blocking findings (the code changed after it):\n${answer}` : ''}${focus ? `\n\nSince your last review only these files changed: ${focus.files.join(', ')}. Judge whether each previous blocking finding is fixed (repeat it when it is not) and review the changes in these files; the rest of the patch was reviewed and has not changed.${previous ? `\nYour previous blocking findings:\n${previous}` : ''}` : ''}`;
        managed.reviewFocus = focus;
        // The answer so far is not the result yet: the dashboard marks it so.
        // An entry, not a message: the model has nothing to do with it.
        session.sessionManager.appendCustomEntry('agent-watch-review-start', {});
        const filesBefore = await managed.changedFiles?.();
        try { await managed.delegate({ role: 'review', task: brief, title: 'Review patch cuối của lượt' }, signal, { harness: true }); if (await reviewOvertaken(managed, run, filesBefore, note)) break; }
        catch (error) {
          run.reviewUnavailable = !stopped(); run.reviewUnavailableReason = reviewUnavailableReason(error?.message); interrupted = stopped();
          // Why the review could not run: its code, and the redacted words of a
          // failure no code names (the report says only "failed").
          if (run.reviewUnavailable) try { session.sessionManager.appendCustomEntry('agent-watch-failure-detail', { role: 'review', code: failureCode(error?.message), ...(unnamedFailureText(error?.message) ? { detail: unnamedFailureText(error?.message) } : {}) }); } catch { /* the report still says it */ }
          break;
        } finally { managed.reviewFocus = null; }
        continue;
      }
      if (policy.review === 'require' && fresh && (review.blocking ?? 0) > 0 && !run.reviewSettled) {
        const blocking = (review.findings ?? []).filter(f => f.severity === 'blocking'), list = blocking.map((f, i) => `${i + 1}. ${findingText(f)}`).join('\n');
        if (run.sentDigest === digest && !run.rejudged) {
          // The agent answered the findings without changing the code: the
          // reviewer reads that answer once and judges its findings again.
          run.rejudged = true;
          await note('Harness: the main agent answered the review instead of changing the code; the reviewer judges its answer.', { phase: 'rejudge', role: 'review' });
          const brief = `Judge your previous blocking findings on this patch again. The main agent answered them without changing the code:\n${answerSince(run.sentAt) || '(no answer)'}${decisionsText(run, 'review')}\n\nYour previous blocking findings:\n${list}\n\nKeep a finding as blocking when the answer does not hold against the code; leave it out when the answer is right.`;
          try { await managed.delegate({ role: 'review', task: brief }, signal, { harness: true }); }
          catch { if (stopped()) { interrupted = true; break; } run.reviewSettled = true; }
          continue;
        }
        if (run.sentDigest === digest) {
          // It heard the answer and kept its findings: the member decides.
          run.reviewSettled = true; run.disputes.push({ source: 'review' });
          for (const item of ledgerOf(run)) if (item.source === 'review' && item.kind === 'blocking' && ['open', 'rejected'].includes(item.status)) setStatus(item, 'disputed');
          await note(`Harness: the main agent and the review subagent still disagree after two rounds; the member decides.\n${list}`, { phase: 'dispute', role: 'review', findings: blocking.slice(0, 10) });
        } else if (run.fixLoops >= policy.maxFixLoops) run.reviewSettled = true;
        else {
          run.fixLoops += 1; run.sentDigest = digest; run.sentAt = session.messages.length;
          await send(`Harness review of the current patch found ${blocking.length} blocking issue(s):\n${list}\nFix them, or reject one with resolve_objection (what you checked and why): a rejection without a code change goes back to the reviewer, who judges it. After your fix the reviewer checks these findings and the files you changed, not the whole patch again.${orderText(managed, run)}`,
            { phase: 'review', loop: run.fixLoops, maxLoops: policy.maxFixLoops, findings: blocking.slice(0, 10) });
          continue;
        }
      }
    }
    // Plan "require": a checklist left with open steps is the next round's
    // (continuation.mjs), after this run's checks and review.
    // A rejected premise objection goes back to its helper; then what the
    // main agent never decided is asked once (ledger.mjs).
    if (!policy.open && await settleLedger(managed, run, { note, send, signal })) continue;
    break;
  }
  // However the code was changed, a complex task under plan "require" that
  // never had a plan is reported as changed without it.
  if (run.changed && run.planMissing(currentPlan(session.sessionManager))) run.planSkipped = true;
  run.legacyOutcome = !run.changed ? 'no_change' : interrupted ? 'interrupted' : run.blockingOpen > 0 ? 'blocking_open'
    : policy.verify !== 'off' && !run.verified && !run.docsOnly ? 'unverified' : run.reviewUnavailable ? 'review_unavailable' : policy.review !== 'off' && !run.reviewed ? 'unreviewed' : 'clean';
  run.outcome = run.legacyOutcome !== 'interrupted' && run.disputes.length ? 'disputed' : run.legacyOutcome;
  if (policy.open) for (const item of ledgerOf(run)) if (item.status === 'open') setStatus(item, 'noted'); // listed for the member, asked of nobody
  const settled = run.outcome !== 'interrupted';
  session.sessionManager.appendCustomEntry(BASELINE_ENTRY, { digest: settled ? digest : run.startDigest, settled, outcome: run.outcome, ...(managed.base ? { head: managed.base } : {}),
    ...(settled ? {} : { paths: [...(managed.ownPaths ?? [])].slice(0, 2000) }) });
  if (run.checkpoint) await checkpointsOf(managed).finish(run);
  saveLedger(managed);
  if (!run.changed && !run.disputes.length && !ledgerOf(run).length) return;
  const finalPlan = currentPlan(session.sessionManager), planOpen = run.planUpdated ? finalPlan?.plan?.filter(p => p.status === 'pending' || p.status === 'in_progress').length ?? 0 : 0;
  const status = { verified: run.verified, reviewed: run.reviewed, blockingOpen: run.blockingOpen, checks: run.checksRun, fixLoops: run.fixLoops,
    ...(planOpen ? { planOpen } : {}), ...(run.planSkipped ? { planSkipped: true } : {}), ...(!run.verified && run.waivedDigest === digest ? { checksWaived: true } : {}), ...(run.verified && run.partOnlyOn(digest) ? { partOnly: true } : {}), ...(run.disputes.length ? { disputes: run.disputes.length } : {}), ...(run.changed ? {} : { unchanged: true }) };
  run.uncheckedEnd = run.changed && !run.verified && policy.verify !== 'off' && !run.docsOnly && run.waivedDigest !== digest; // the turn's end says it (continuation.mjs)
  const words = [...(run.changed ? [run.partOnlyOn(digest) && run.verified ? 'only part of the test suite passed on the final code' : run.verified ? 'a check passed on the final code' : policy.verify === 'off' ? null : run.docsOnly ? 'only documentation changed: no check needed' : run.waivedDigest === digest ? 'no check passed on the final code: the member waived the checks' : 'no check passed on the final code',
    run.reviewOvertaken ? `not reviewed: files changed during each review by something other than this conversation (${run.reviewOvertaken.slice(0, 5).join(', ')})` : run.reviewed ? (run.blockingOpen ? `review: ${run.blockingOpen} blocking issue(s) still open` : `review: no blocking issue${run.fixedAfterReview ? '; what it found was answered after it, not reviewed again' : ''}`) : policy.review === 'off' ? null : run.reviewUnavailable ? `review could not run (${run.reviewUnavailableReason})` : 'not reviewed',
    run.planSkipped ? 'code was changed before the required plan existed' : null, planOpen ? `plan: ${planOpen} step(s) not completed` : null] : []),
    run.disputes.length ? `${run.disputes.length} disagreement(s) between the main agent and a subagent go to the member` : null, ledgerWords(run)].filter(Boolean);
  await session.sendCustomMessage({ customType: 'agent-watch-process', content: `Process status for this turn: ${run.changed ? 'code changed' : 'no code changed'}; ${words.join('; ') || 'no process step configured'}.`, display: true,
    details: { phase: 'final', outcome: run.outcome, ...status, ...(run.reviewUnavailable ? { reviewUnavailable: run.reviewUnavailableReason } : {}), policy: { verify: policy.verify, review: policy.review },
      ...(configured.lanes && run.lane ? { lane: run.lane, ...(run.laneStats ? { size: run.laneStats } : {}) } : {}) } }, { triggerTurn: false });
}

// The run's process sees each edit and command: plan guard before, check
// results and changes after. `session` is the ManagedSession (its run, latest
// main answer count, code digest and review refresh).
export function processEditTools(session, tools) {
  return tools.map(tool => {
    if (!['write', 'edit', 'bash'].includes(tool.name)) return tool;
    const execute = tool.execute;
    return { ...tool, execute: async (...args) => {
      const plan = currentPlan(session.session.sessionManager);
      if (!alwaysBypass(session)) session.run?.beforeEdit(tool.name, plan, session.mainAnswers);
      // An open premise objection is resolved before files change (ledger.mjs).
      if (!alwaysBypass(session) && (tool.name !== 'bash' || !isReadOnlyCommand(args[1]?.command))) ledgerGuard(session.run, session.mainAnswers);
      if (tool.name === 'bash') await beforeCheckOrPush(session, args[1]?.command, args[4], args[2]);
      // While a required plan is missing, a command that changes files
      // counts as an edit: the code is compared after each command.
      const watch = tool.name === 'bash' && !alwaysBypass(session) && !!session.run?.planMissing(plan) && !session.run.unplannedChange && session.run.startDigest !== null;
      // Which files this conversation changes: a write or edit names its
      // file; a command that may write is compared before and after.
      const before = tool.name === 'bash' && !isReadOnlyCommand(args[1]?.command) ? await session.changedFiles?.() : null;
      // The turn's checkpoint, before its first change (/undo; checkpoints.mjs).
      if (session.run && session.boundary?.invoke && (tool.name !== 'bash' || !isReadOnlyCommand(args[1]?.command))) await checkpointsOf(session).take();
      let ok = false;
      try {
        // A command that ran and failed may come back as an error result
        // rather than a thrown error: either way the check did not pass.
        let result;
        try { result = await execute(...args); ok = !result?.isError; }
        catch (error) { if (session.run && /managed-operation-denied/.test(String(error?.message))) session.run.approvalDeclined = true; throw error; }
        finally { if (tool.name === 'bash') await session.claimChanges?.(before, args[1]?.command); else if (ok) session.claimPath?.(args[1]?.path); }
        // The file's TypeScript errors right after the change (ts-diagnostics.mjs).
        const note = ok && tool.name !== 'bash' && session.boundary?.spawnSandboxed ? await (session.tsDiagnostics ??= new TsDiagnostics(session.boundary)).check(args[1]?.path) : '';
        if (note) result = { ...result, content: [...(result.content ?? []), { type: 'text', text: note }] };
        if (watch && session.run) {
          const digest = await session.digest();
          if (digest !== null && digest !== session.run.startDigest) {
            session.run.changedWithoutPlan();
            return { ...result, content: [...(result.content ?? []), { type: 'text', text: '\n[Harness] This command changed files before the required plan existed. Write the checklist with update_plan now; further edits and commands are refused until it exists.' }] };
          }
        }
        return result;
      }
      finally { await session.run?.afterTool(tool.name, args[1], ok, () => session.digest(), session); await session.refreshReview(); }
    } };
  });
}
