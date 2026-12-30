import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expectationsText, interfaceFiles, isTrial, MAX_EXPECTATIONS, readExpectations, trialAsk, writeExpectations } from '../packages/piagent-core/managed/expectations.mjs';

const patch = (...paths) => ({ patch: JSON.stringify({ patch: '', untracked: paths.map(path => ({ path, encoding: 'utf8', contents: 'x\n' })) }) });

test('expectations are read from the helper, bounded, and asked once for a risky change only', async () => {
  assert.deepEqual(readExpectations('```json\n{"expectations":[" a\\n b ", 3, ""]}\n```'), ['a b']);
  assert.equal(readExpectations('```json\n' + JSON.stringify({ expectations: Array(20).fill('x') }) + '\n```').length, MAX_EXPECTATIONS);
  assert.deepEqual(readExpectations('no list'), []);
  let calls = 0;
  const managed = { delegate: async (_brief, _signal, options) => { calls += 1; assert.deepEqual(options, { harness: true, blind: true }); return { content: [{ text: '```json\n{"expectations":["works"]}\n```' }] }; } };
  for (const run of [{ lane: 'standard' }, { lane: 'tiny' }, { lane: 'risky', docsOnly: true }]) await writeExpectations(managed, run);
  assert.equal(calls, 0);
  const run = { lane: 'risky' };
  await writeExpectations(managed, run); await writeExpectations(managed, run);
  assert.equal(calls, 1); assert.match(expectationsText(run), /1\. works/);
  // A helper that cannot run changes nothing about the review.
  const failed = { lane: 'risky' };
  await writeExpectations({ delegate: async () => { throw Error('managed-helper-failed'); } }, failed);
  assert.equal(expectationsText(failed), '');
});

test('only shipped interface files ask for a trial, once, and not after one', async () => {
  assert.deepEqual(interfaceFiles(patch('src/A.tsx', 'src/A.test.tsx', 'e2e/a.tsx', 'docs/a.html', 'src/a.ts')), ['src/A.tsx']);
  assert.equal(isTrial('run_with_network', { command: 'npx playwright test login' }), true);
  assert.equal(isTrial('run_on_simulator', { command: 'xcodebuild test' }), true);
  assert.equal(isTrial('bash', { command: 'npm test' }), false);
  const managed = { patchSnapshot: async () => patch('src/A.tsx') };
  const run = { lane: 'risky' };
  assert.match(await trialAsk(managed, run), /src\/A\.tsx/); assert.equal(await trialAsk(managed, run), null);
  for (const other of [{ lane: 'standard' }, { lane: 'risky', tried: true }, { lane: 'risky', approvalDeclined: true }]) assert.equal(await trialAsk(managed, other), null);
  assert.equal(await trialAsk({ patchSnapshot: async () => patch('src/a.ts') }, { lane: 'risky' }), null);
});
