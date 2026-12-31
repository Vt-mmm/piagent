import { isCheckCommand, onlyNonCode } from './repository-checks.mjs';
import { changeLane, lanePolicy, patchStats } from './risk-lanes.mjs';
import { expectationsText, trialAsk, writeExpectations } from './expectations.mjs';
import { itemText, reviewFocus, undecided } from './ledger.mjs';
import { currentPlan, findingText } from './workflow.mjs';
import { unquoted } from './test-scope.mjs';

// The checks and the review come before the commit, not after it (owner,
// 2026-12-31). The process used to run only when the agent ended its turn: by
// then it had committed, so every finding cost another commit, and often
// another review of that one. A required check and a required review now hold
// the commit, the push and the pull request; the turn's end finds them done.

const GIT = String.raw`(^|[\s;&|(])git\s+(?:(?:-C|-c)\s+\S+\s+|--\S+\s+)*`;
const COMMIT = new RegExp(`${GIT}commit(?![\\w-])`), PUSH = new RegExp(`${GIT}push\\b`);
const REQUEST = /(^|[\s;&|(])(?:gh\s+pr|glab\s+mr)\s+(?:create|merge)\b/;
// What a command hands over, as the harness reads it; a push outranks its commit.
export function deliveryKind(command) {
  const text = unquoted(String(command ?? ''));
  return PUSH.test(text) ? 'push' : REQUEST.test(text) ? 'pull request' : COMMIT.test(text) ? 'commit' : null;
}

// A commit between two steps of a checklist is not the end of the work: the
// review waits for the last one. Steps that only hand the work over do not count.
const HANDOVER = /\b(?:commit|push|merge|pull request|pr|deploy|release|publish|report|review)\b|gộp|đẩy|phát hành|triển khai|báo cáo|bàn giao/i;
export const midPlan = plan => !!plan?.plan?.some(p => p.status === 'pending' && !HANDOVER.test(p.step));

const TESTS = /(?:^|\/)(?:tests?|__tests__|e2e|spec)\/|[._-](?:test|spec)s?\.[a-z]+$/i;
// Findings without a blocking one are fixed or rejected and end there: the fix
// is not reviewed again. Work in files that review never saw is.
async function onlyFixes(self) {
  const focus = await reviewFocus(self);
  return !!focus && focus.files.every(file => self.reviewFiles.has(file) || TESTS.test(file));
}
export const reviewFresh = (self, patch) => !!self.review && !self.review.stale && patch !== null && self.review.patchDigest === patch;
// Whether the review covers this patch: it read exactly this one, or what came
// after it only answers its findings.
export async function reviewCovers(self, run, patch) {
  if (reviewFresh(self, patch)) return true;
  if (patch === null || !self.review) return false;
  if (run.reviewCover === patch) return true;
  if (!run.answeringReview || (self.review.blocking ?? 0) > 0 || undecided(run).some(item => item.source === 'review') || !await onlyFixes(self)) return false;
  run.reviewCover = patch;
  return true;
}
export const answeringReview = (self, run, items) => { if (items.some(item => item.source === 'review') && !(self.review?.blocking > 0)) run.answeringReview = true; };

// A turn the harness sends back is still the member's request: what they said
// about committing, pushing or merging holds for the fix too.
const ORDER = /\b(?:commit|push|merge|deploy|release|publish|pr)\b|gộp|đẩy|phát hành|triển khai/i;
export function orderText(self, run) {
  const words = String(self.memberRequest ?? run?.request ?? '').replace(/\s+/g, ' ').trim();
  return ` The member's request still stands, for this fix too${ORDER.test(words) ? ` (their words: "${words.slice(0, 300)}")` : ''}: when they asked for a commit, a push or a merge, now or earlier for this work, finish it in this turn once this is done, and do not ask them again in words; a step that needs their approval shows them its own card.`;
}

const HOLDS = 2; // reviews a turn runs before a hand-over; the turn's end has its own
const before = kind => kind === 'push' ? 'push' : 'commit';

// Before a commit, a push or a pull request: returns to let it run, throws to
// send the agent back with what is missing.
export async function beforeDelivery(self, digestOf, run, kind, command, signal) {
  if (!self.delegate || !self.patchDigest) return;
  const code = await digestOf('.');
  if (run.startDigest === null || code === null || code === run.startDigest) return;
  if (kind === 'commit' && midPlan(currentPlan(self.session.sessionManager))) return;
  let policy = run.policy;
  if (policy.lanes) {
    let stats = null; try { stats = patchStats(await self.patchSnapshot?.()); } catch { /* unreadable: standard */ }
    run.lane = changeLane(stats, run); policy = lanePolicy(policy, run.lane);
  }
  const docsOnly = onlyNonCode(self.ownPaths ?? []);
  // Said once: a project without a check to run is not held for good.
  if (kind === 'commit' && policy.verify === 'require' && !docsOnly && !run.commitChecksAsked && !run.approvalDeclined && run.scopeChoice !== 'skip'
    && run.waivedDigest !== code && !run.verifiedOn(code) && !isCheckCommand(command, run.checks.commands)) {
    run.commitChecksAsked = true;
    throw Error(`managed-check-before-commit: this command did not run. No check has passed on the code you are committing. Run the tests that cover the change, fix what fails, then commit: one commit with the fixes in it. If no check can run here, say why and repeat the command.`);
  }
  if (policy.review !== 'require' || run.reviewSettled) return;
  let patch = null; try { patch = await self.patchDigest(); } catch { return; }
  if (!await reviewCovers(self, run, patch)) {
    if ((run.pushReviews ?? 0) >= HOLDS) return;
    run.docsOnly = docsOnly;
    await writeExpectations(self, run, signal);
    const trial = await trialAsk(self, run);
    if (trial) throw Error(`managed-trial-before-${before(kind)}: this command did not run. ${trial} Then repeat the command.`);
    run.pushReviews = (run.pushReviews ?? 0) + 1;
    self.session?.sessionManager?.appendCustomEntry?.('agent-watch-review-start', {});
    // After a fix of blocking findings the reviewer reads what changed since.
    const blocking = (self.review?.findings ?? []).filter(f => f.severity === 'blocking'), focus = run.pushReviews > 1 && blocking.length ? await reviewFocus(self) : null;
    const brief = `Review the current patch against the member's request. The main agent is about to ${kind === 'pull request' ? 'open or merge a pull request with' : kind} it: report what must change before that.${focus ? '' : expectationsText(run)}${focus ? `\n\nSince your last review only these files changed: ${focus.files.join(', ')}. Judge whether each previous blocking finding is fixed (repeat it when it is not) and review the changes in these files; the rest of the patch was reviewed and has not changed.\nYour previous blocking findings:\n${blocking.map((f, i) => `${i + 1}. ${findingText(f)}`).join('\n')}` : ''}`;
    self.reviewFocus = focus;
    // A review that cannot run holds nothing: the turn's status says so.
    try { await self.delegate({ role: 'review', task: brief.slice(0, 12000), title: `Review trước khi ${before(kind)}` }, signal, { harness: true }); }
    catch (error) { if (signal?.aborted) throw error; return; }
    finally { self.reviewFocus = null; }
  }
  const pending = undecided(run).filter(item => item.source === 'review');
  if (!pending.length) return;
  answeringReview(self, run, pending);
  throw Error(`managed-review-before-${before(kind)}: this command did not run. The review of this code has ${pending.length} finding(s) with no decision:\n${pending.map(item => '- ' + itemText(item)).join('\n')}\nFix each, or reject it with resolve_objection (what you checked and why), run the checks that cover the fix, then repeat the command.${orderText(self, run)}`);
}
