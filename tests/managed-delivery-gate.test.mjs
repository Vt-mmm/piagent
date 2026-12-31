import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { beforeCheckOrPush } from '../packages/piagent-core/managed/check-questions.mjs';
import { deliveryKind, midPlan, orderText } from '../packages/piagent-core/managed/delivery-gate.mjs';
import { readChangedFiles, readHead, readPatchDigest, readPatchSnapshot } from '../packages/piagent-core/managed/patch-snapshot.mjs';
import { recordFindings } from '../packages/piagent-core/managed/ledger.mjs';
import { ManagedToolBoundary } from '../packages/piagent-core/managed/tool-boundary.mjs';
import { RunProcess, completionGate, PLAN_ENTRY } from '../packages/piagent-core/managed/workflow.mjs';

// Owner, 2026-12-31: the agent committed, then a review ran, then the code was
// fixed and committed again; and after that review the member's order to
// commit, push and merge was taken as spent. The checks and the review come
// before the commit, a commit does not undo them, and the order holds.
const sdk = process.env.PI_MANAGED_TEST_SDK;
const base = fs.realpathSync(fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'pa-deliver-')));
const opened = [];
after(async () => { for (const boundary of opened) await boundary.dispose(); fs.rmSync(base, { recursive: true, force: true }); });
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
const REQUIRE = { plan: 'off', verify: 'require', review: 'require', maxFixLoops: 2, lanes: false };
const finding = (severity, issue, file = 'cart.js') => ({ severity, file, line: 1, issue, evidence: 'read' });

// A conversation on a real repository; `answers`: the findings of each review.
async function conversation(name, answers, { request = 'sửa giỏ hàng rồi commit, push giúp anh', policy = REQUIRE, plan = null } = {}) {
  const cwd = path.join(base, name); fs.mkdirSync(cwd);
  git(cwd, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(cwd, 'cart.js'), 'export const n = 0;\n'); git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', 'start');
  const boundary = new ManagedToolBoundary({ cwd, sdkRoot: sdk, searchTools: false }), head = await readHead(boundary), sent = [], reviews = [], entries = plan ? [{ type: 'custom', customType: PLAN_ENTRY, data: { plan } }] : [];
  opened.push(boundary);
  const self = { cwd, boundary, base: head, permission: 'trusted-full-access', manifest: {}, review: null, ownPaths: new Set(), memberRequest: request, sent, reviews,
    changeDigest: () => readPatchDigest(boundary, self.ownPaths, head), digest: () => self.changeDigest(), patchDigest: () => readPatchDigest(boundary, self.ownPaths, head),
    patchSnapshot: () => readPatchSnapshot(boundary, self.ownPaths, head), changedFiles: () => readChangedFiles(boundary, head),
    async refreshReview() { if (self.review && !self.review.stale && await self.patchDigest() !== self.review.patchDigest) self.review = { ...self.review, stale: true }; },
    async delegate({ role, task }) {
      assert.equal(role, 'review'); reviews.push(task);
      const findings = answers.shift() ?? [], { digest } = await self.patchSnapshot();
      self.review = { patchDigest: digest, stale: false, findings, blocking: findings.filter(f => f.severity === 'blocking').length };
      recordFindings(self, findings); self.reviewFiles = await self.changedFiles(); self.run.reviews += 1;
      return { content: [] };
    },
    session: { messages: [], sessionManager: { getSessionId: () => name, getBranch: () => [], getEntries: () => entries, appendCustomEntry() {} }, extensionRunner: { hasUI: () => false },
      sendCustomMessage: async (message, options) => { sent.push({ ...message, turn: options?.triggerTurn }); if (options?.triggerTurn) await self.onSend?.(message); } } };
  self.run = new RunProcess(policy, { request, complex: false, checks: { commands: ['npm test'], source: 'agents' } });
  self.run.startDigest = await self.digest();
  self.write = async (file, text) => { fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true }); fs.writeFileSync(path.join(cwd, file), text); self.ownPaths.add(file); await self.run.afterTool('write', { path: file }, true, self.digest, self); await self.refreshReview(); };
  self.check = async (ok = true) => { await self.run.afterTool('bash', { command: 'npm test -- cart' }, ok, self.digest, self); };
  // The commit as a tool call: held by the harness, or really made.
  self.commit = async (message = 'x') => {
    const command = `git add -A && git commit -qm ${message}`;
    await beforeCheckOrPush(self, command);
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', message); await self.run.afterTool('bash', { command }, true, self.digest, self); await self.refreshReview();
  };
  self.decide = decision => { for (const item of self.run.ledger) if (item.status === 'open') Object.assign(item, { status: decision, resolution: { decision, checked: 'x' } }); };
  self.commits = () => git(cwd, 'log', '--format=%s').trim().split('\n').length - 1;
  self.status = () => sent.find(m => m.details?.phase === 'final');
  self.sentBack = () => sent.filter(m => m.turn).map(m => m.details.phase);
  return self;
}

test('a commit, a push and a pull request are seen in what runs, not in what it quotes', () => {
  for (const [command, kind] of [['git commit -m x', 'commit'], ['cd api && git -C . commit -am "git push later"', 'commit'], ['git add -A && git commit -qm x && git push', 'push'], ['gh pr merge 3 --squash', 'pull request'],
    ['gh pr create --fill', 'pull request'], ['git commit-graph write', null], ['git log --oneline', null], ['echo "git commit"', null], ['gh pr view 3', null]]) assert.equal(deliveryKind(command), kind, command);
});

test('a commit between two steps is not the end of the work; steps that hand over do not count', () => {
  const plan = (...steps) => ({ plan: steps.map(([step, status]) => ({ step, status })) });
  assert.equal(midPlan(plan(['Sửa giỏ', 'in_progress'], ['Sửa thanh toán', 'pending'])), true);
  assert.equal(midPlan(plan(['Sửa giỏ', 'in_progress'], ['Commit và push', 'pending'], ['Viết báo cáo', 'pending'])), false);
  assert.equal(midPlan(plan(['Sửa giỏ', 'completed'], ['Gộp vào main', 'in_progress'])), false);
  assert.equal(midPlan(null), false);
});

test('the member\'s order holds for the fix a review asks for, in rounds the harness adds too', () => {
  const text = orderText({ memberRequest: 'sửa xong thì commit, push, merge luôn' }, { request: 'Harness: your checklist still has 1 open step' });
  assert.match(text, /still stands[\s\S]*their words: "sửa xong thì commit, push, merge luôn"[\s\S]*do not ask them again/);
  assert.doesNotMatch(orderText({ memberRequest: 'sửa giỏ hàng' }, {}), /their words/);
});

// Each reads its repository through the sandbox many times: side by side.
describe('on a real repository', { concurrency: 4 }, () => {

test('a commit does not change what was checked and reviewed, new files included', { skip: !sdk }, async () => {
  const self = await conversation('same', []);
  await self.write('cart.js', 'export const n = 1;\n'); await self.write('src/new.js', 'export const m = 1;\n');
  const before = [await self.digest(), await self.patchDigest(), (await self.patchSnapshot()).digest];
  assert.equal(new Set(before).size, 1); assert.notEqual(before[0], self.run.startDigest);
  git(self.cwd, 'add', '-A'); assert.equal(await self.digest(), before[0], 'staged');
  git(self.cwd, 'commit', '-qm', 'x'); assert.deepEqual([await self.digest(), await self.patchDigest(), (await self.patchSnapshot()).digest], before, 'committed');
  assert.match((await self.patchSnapshot()).patch, /new\.js/, 'the reviewer still reads the change');
  fs.appendFileSync(path.join(self.cwd, 'src/new.js'), '// more\n'); const more = await self.digest(); assert.notEqual(more, before[0], 'an edit counts');
  fs.chmodSync(path.join(self.cwd, 'src/new.js'), 0o755); assert.notEqual(await self.digest(), more, 'a mode counts');
  fs.rmSync(path.join(self.cwd, 'cart.js')); const gone = await self.digest(); git(self.cwd, 'commit', '-qam', 'y'); assert.equal(await self.digest(), gone, 'a deletion committed is the same code');
});

test('checks and review come first, findings are fixed, then one commit; the turn ends without another review', { skip: !sdk }, async () => {
  const self = await conversation('once', [[finding('major', 'no test'), finding('minor', 'name')], [finding('major', 'never asked for')]]);
  await self.write('cart.js', 'export const n = 1;\n');
  await assert.rejects(self.commit(), /managed-check-before-commit/); assert.equal(self.reviews.length, 0);
  await self.check();
  await assert.rejects(self.commit(), /managed-review-before-commit[\s\S]*o1[\s\S]*no test[\s\S]*still stands[\s\S]*commit, push giúp anh/);
  assert.equal(self.commits(), 0);
  await assert.rejects(self.commit(), /o1/, 'held until decided'); assert.equal(self.reviews.length, 1);
  await self.write('cart.js', 'export const n = 2;\n'); await self.write('tests/cart.test.js', 'ok\n'); self.decide('accepted'); await self.check();
  await self.commit();
  await completionGate(self, self.run);
  assert.equal(self.commits(), 1); assert.equal(self.reviews.length, 1); assert.deepEqual(self.sentBack(), []);
  assert.equal(self.status().details.outcome, 'clean'); assert.match(self.status().content, /answered after it, not reviewed again/);
});

test('a blocking finding is reviewed again after its fix, only that; then the commit goes through', { skip: !sdk }, async () => {
  const self = await conversation('blocking', [[finding('blocking', 'wrong total')], []]);
  await self.write('cart.js', 'export const n = 1;\n'); await self.check();
  await assert.rejects(self.commit(), /wrong total/);
  await self.write('cart.js', 'export const n = 2;\n'); self.decide('accepted'); await self.check();
  await self.commit(); await completionGate(self, self.run);
  assert.equal(self.reviews.length, 2); assert.match(self.reviews[1], /only these files changed: cart\.js[\s\S]*wrong total/);
  assert.equal(self.commits(), 1); assert.deepEqual(self.sentBack(), []); assert.equal(self.status().details.reviewed, true);
});

test('work the review never saw is reviewed; its fixes are not', { skip: !sdk }, async () => {
  const self = await conversation('more', [[finding('major', 'a')], []]);
  await self.write('cart.js', 'export const n = 1;\n'); await self.check(); await assert.rejects(self.commit(), /o1/);
  self.decide('accepted'); await self.write('cart.js', 'export const n = 2;\n'); await self.write('pay.js', 'export const p = 1;\n'); await self.check();
  await self.commit(); assert.equal(self.reviews.length, 2);
});

test('without a commit the review at the turn\'s end runs once, and its fixes end it', { skip: !sdk }, async () => {
  const self = await conversation('end', [[finding('major', 'a')], [finding('major', 'b')], [finding('major', 'c')]]);
  await self.write('cart.js', 'export const n = 1;\n'); await self.check(); let n = 2;
  self.onSend = async message => { assert.equal(message.details.phase, 'answer'); assert.match(message.content, /still stands/); await self.write('cart.js', `export const n = ${n++};\n`); self.decide('accepted'); await self.check(); };
  await completionGate(self, self.run);
  assert.equal(self.reviews.length, 1); assert.deepEqual(self.sentBack(), ['answer']); assert.equal(self.status().details.outcome, 'clean');
});

test('commits between steps, no required review and Always bypass are not held', { skip: !sdk }, async () => {
  const steps = await conversation('steps', [[finding('major', 'a')]], { plan: [{ step: 'A', status: 'in_progress' }, { step: 'B', status: 'pending' }] });
  await steps.write('cart.js', 'export const n = 1;\n'); await steps.commit(); assert.equal(steps.reviews.length, 0);
  const free = await conversation('free', [], { policy: { ...REQUIRE, verify: 'suggest', review: 'suggest' } });
  await free.write('cart.js', 'export const n = 1;\n'); await free.commit(); assert.equal(free.reviews.length, 0);
  const bypass = await conversation('bypass', []); bypass.permission = 'always-bypass';
  await bypass.write('cart.js', 'export const n = 1;\n'); await bypass.commit(); assert.equal(bypass.reviews.length, 0); assert.equal(bypass.commits(), 1);
});

test('a project with nothing to run, or a review that cannot run, does not hold the commit for good', { skip: !sdk }, async () => {
  const self = await conversation('stuck', []); self.delegate = async () => { throw Error('managed-helper-unavailable'); };
  await self.write('cart.js', 'export const n = 1;\n');
  await assert.rejects(self.commit(), /managed-check-before-commit/); await self.commit(); assert.equal(self.commits(), 1);
});

});
