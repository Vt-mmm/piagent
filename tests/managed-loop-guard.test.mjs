import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolFailureCode } from '../packages/piagent-core/managed/tool-failures.mjs';
import { guardLoops, LoopGuard, REFUSE_AFTER, REMIND_AFTER, RETRY_MS } from '../packages/piagent-core/managed/loop-guard.mjs';

const text = result => result.content.map(part => part.text).join('');
const failing = (words = 'Error: connect ECONNREFUSED') => async () => { throw Error(words); };
const tool = (name, execute) => ({ name, execute });
const attempt = async (tools, name, args, signal) => {
  try { return text(await tools.find(t => t.name === name).execute('id', args, signal)); } catch (error) { return error.message; }
};

test('the same failure is remarked on the third time and refused after the fifth', async () => {
  let ran = 0;
  const owner = { permission: 'workspace-write', run: {} };
  const tools = guardLoops(owner, [tool('bash', async () => { ran += 1; throw Error(`tests failed in ${ran * 13} ms`); }), tool('edit', async () => ({ content: [{ type: 'text', text: 'Edited.' }] }))]);
  for (let i = 1; i <= REFUSE_AFTER; i += 1) {
    const said = await attempt(tools, 'bash', { command: 'npm test', timeout: i });
    assert.equal(/failed the same way/.test(said), i >= REMIND_AFTER, `failure ${i}: ${said}`);
  }
  assert.match(await attempt(tools, 'bash', { command: 'npm test' }), /^managed-repeated-failure/);
  assert.equal(ran, REFUSE_AFTER, 'the refused call did not run');
  // Another command is not held back, and an edit gives the first one a new start.
  assert.doesNotMatch(await attempt(tools, 'bash', { command: 'npm run lint' }), /managed-repeated-failure/);
  await attempt(tools, 'edit', { path: 'a.js' });
  assert.equal(/failed the same way|managed-repeated/.test(await attempt(tools, 'bash', { command: 'npm test' })), false);
});

test('a different error, a new round and a wait each start the count again', async () => {
  let now = 0, words = 'first';
  const guard = new LoopGuard(() => now);
  for (let i = 0; i < REFUSE_AFTER; i += 1) guard.failed('bash', { command: 'x' }, words);
  assert.match(guard.refusal('bash', { command: 'x' }), /5 times/);
  now = RETRY_MS;
  assert.equal(guard.refusal('bash', { command: 'x' }), null, 'one more try after a while');
  assert.equal(guard.failed('bash', { command: 'x' }, 'another error'), '');
  assert.equal(guard.refusal('bash', { command: 'x' }), null);
  // A read-only command that works says nothing about the failing one.
  for (let i = 0; i < REFUSE_AFTER; i += 1) guard.failed('bash', { command: 'npm test' }, words);
  guard.worked('bash', { command: 'git status' }); guard.worked('read', { path: 'a' });
  assert.match(guard.refusal('bash', { command: 'npm test' }), /5 times/);
  guard.worked('start_docker', {});
  assert.equal(guard.refusal('bash', { command: 'npm test' }), null);
  const owner = { permission: 'workspace-write', run: {} }, tools = guardLoops(owner, [tool('bash', failing())]);
  for (let i = 0; i < REFUSE_AFTER; i += 1) await attempt(tools, 'bash', { command: 'x' });
  owner.run = {};
  assert.equal(await attempt(tools, 'bash', { command: 'x' }), 'Error: connect ECONNREFUSED');
});

test('Always bypass is only reminded; a stopped call and an error result are handled', async () => {
  const open = guardLoops({ permission: 'always-bypass', run: {} }, [tool('bash', failing())]);
  let said;
  for (let i = 0; i < REFUSE_AFTER + 3; i += 1) said = await attempt(open, 'bash', { command: 'x' });
  assert.match(said, /ECONNREFUSED\n\[Harness\] This exact bash call has now failed the same way 8 times/);
  const stopped = guardLoops({ run: {} }, [tool('bash', failing('managed-tool-cancelled'))]);
  for (let i = 0; i < REFUSE_AFTER + 1; i += 1) said = await attempt(stopped, 'bash', { command: 'x' });
  assert.equal(said, 'managed-tool-cancelled');
  const denied = guardLoops({ run: {} }, [tool('run_on_host', failing('managed-operation-denied: the member refused'))]);
  for (let i = 0; i < REFUSE_AFTER + 1; i += 1) said = await attempt(denied, 'run_on_host', { command: 'x' });
  assert.equal(said, 'managed-operation-denied: the member refused', 'the member\'s answer is not a failing call');
  const results = guardLoops({ run: {} }, [tool('web_fetch', async () => ({ isError: true, content: [{ type: 'text', text: 'HTTP 403' }] }))]);
  for (let i = 0; i < REMIND_AFTER; i += 1) said = await attempt(results, 'web_fetch', { url: 'https://x' });
  assert.match(said, /^HTTP 403\n\[Harness\]/);
  // Asking the member and delegating are never held back; without a run nothing is counted.
  const ask = tool('ask_user', failing()), idle = guardLoops({ run: null }, [tool('bash', failing())]);
  assert.equal(guardLoops({ run: {} }, [ask])[0], ask);
  for (let i = 0; i < REFUSE_AFTER + 1; i += 1) said = await attempt(idle, 'bash', { command: 'x' });
  assert.equal(said, 'Error: connect ECONNREFUSED');
});

test('the note leaves a failed command its exit code', async () => {
  const plain = toolFailureCode('Error: x\n\nCommand exited with code 2');
  const guard = new LoopGuard(); let note = '';
  for (let i = 0; i < REMIND_AFTER; i += 1) note = guard.failed('bash', { command: 'x' }, 'x');
  assert.ok(note); assert.equal(toolFailureCode(`Error: x\n\nCommand exited with code 2${note}`), plain);
});
