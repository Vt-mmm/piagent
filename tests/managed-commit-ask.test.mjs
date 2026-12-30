import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { commandTools } from '../packages/piagent-core/managed/command-tools.mjs';
import { asksCommit, commitAskSetter, networkConfirmation, restoreCommitAsk } from '../packages/piagent-core/managed/permission.mjs';
import { codeHandoffReason } from '../packages/piagent-core/runtime/policy/handoff-policy.mjs';
import { commitAskNotice, registerCommitAskCommand } from '../scripts/company-commit-ask.mjs';

// In Always bypass commits, pushes and merges run unasked (owner, 2026-12-30); a
// member who wants the question back turns it on for their own conversation.
const base = fs.realpathSync(fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'pa-commit-ask-')));
after(() => fs.rmSync(base, { recursive: true, force: true }));
const manager = () => { const entries = []; return { entries, getEntries: () => entries, appendCustomEntry: (customType, data) => entries.push({ type: 'custom', customType, data }) }; };
const member = (permission = 'always-bypass', commitAsk = false) => ({ permission, commitAsk, manifest: {}, cwd: base, grant: {}, session: { sessionManager: { getSessionId: () => 'session' } },
  boundary: { engine: null, dockerCli: null, userHome: os.homedir(), refreshEnvironment: () => false, invoke: async () => { throw Error('the sandbox was used'); } },
  changedFiles: async () => [], claimChanges: async () => {}, refreshReview: async () => {} });

test('the switch is kept with the conversation and is off by default', () => {
  const log = manager(), owner = member();
  assert.equal(restoreCommitAsk(log), false); assert.equal(asksCommit(owner), false);
  assert.equal(commitAskSetter(owner, log)(true), true);
  assert.equal(owner.commitAsk, true); assert.equal(restoreCommitAsk(log), true);
  assert.equal(commitAskSetter(owner, log)(true), false, 'no entry when nothing changes');
  commitAskSetter(owner, log)(false);
  assert.equal(restoreCommitAsk(log), false); assert.equal(log.entries.length, 2);
});

test('with the switch on, a commit, a push, a merge and an alias are asked; an rm on a critical path always is', async () => {
  const asking = member('always-bypass', true), code = ['git commit -m x', 'cd api && git add -A && git commit -q -m "a\nb"', 'if true; then git commit; fi', 'git push origin main', 'git -C api push', 'env X=1 git push', 'gh pr merge 3', 'git -c alias.ci=commit ci'];
  for (const command of code) {
    assert.ok(await networkConfirmation(asking, command), command);
    assert.equal(await networkConfirmation(member(), command), null, command);
  }
  for (const owner of [asking, member()]) assert.ok(await networkConfirmation(owner, 'rm -rf ~'));
  assert.equal(codeHandoffReason('git commit -m x'), 'git commit records code');
});

test('the other modes never read the switch', async () => {
  const bypass = { ...member('bypass', false), manifest: { harness: { configuration: { bypass_mode: true } } } };
  assert.ok(await networkConfirmation(bypass, 'git push origin main'));
  assert.equal(await networkConfirmation(member('workspace-write', false), 'git commit -m x'), 'ask');
});

test('run_on_host commits and pushes without a question, in the middle of a checklist too, and asks when the switch is on', async () => {
  const owner = member(), host = commandTools(owner).find(tool => tool.name === 'run_on_host'), file = path.join(base, 'ran.txt'), asked = [];
  owner.session = { sessionManager: { getSessionId: () => 'session', getEntries: () => [{ type: 'custom', customType: 'agent-watch-plan', data: { plan: [{ step: 'a', status: 'in_progress' }, { step: 'b', status: 'pending' }] } }] } };
  owner.run = { planUpdated: true, afterTool: () => {} };
  const ctx = { ui: { confirm: async (title) => { asked.push(title); return false; } } };
  // A shell function named git that only writes a file (no repository needed): the question is what is tested.
  const command = `git() { echo "$@" >> ${JSON.stringify(file)}; }; git commit -m x; git push origin main; cat ${JSON.stringify(file)}`;
  const result = await host.execute('id', { command, reason: 'test' }, undefined, undefined, ctx);
  assert.match(result.content[0].text, /commit -m x\npush origin main/); assert.deepEqual(asked, []);
  owner.commitAsk = true;
  await assert.rejects(host.execute('id', { command: `touch ${JSON.stringify(path.join(base, 'pushed'))}; git push`, reason: 'test' }, undefined, undefined, ctx));
  assert.equal(fs.existsSync(path.join(base, 'pushed')), false, 'a no stops the push');
  assert.equal(asked.length, 1);
});

test('/commit-ask turns it on and off, and says when it does not apply', async () => {
  const commands = {}, notes = [], refreshed = [];
  const owner = member(), log = manager();
  owner.session = { ...owner.session, managedSetCommitAsk: commitAskSetter(owner, log) };
  registerCommitAskCommand({ registerCommand: (name, spec) => { commands[name] = spec; } }, { managed: () => owner, completions: () => () => null, refresh: (ctx) => refreshed.push(ctx) });
  const ctx = { ui: { notify: (text, tone) => notes.push([text, tone]) } };
  await commands['commit-ask'].handler('on', ctx);
  assert.equal(owner.commitAsk, true); assert.match(notes.at(-1)[0], /hỏi trước mỗi commit, push và merge/); assert.equal(refreshed.length, 1);
  await commands['commit-ask'].handler('', ctx);
  assert.equal(owner.commitAsk, false, 'empty toggles');
  await commands['commit-ask'].handler('maybe', ctx);
  assert.equal(notes.at(-1)[1], 'warning');
  owner.permission = 'workspace-write';
  assert.match(commitAskNotice(owner), /Chỉ áp dụng khi cuộc trò chuyện ở Always bypass/);
});
