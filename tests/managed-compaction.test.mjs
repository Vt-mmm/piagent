import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ManagedSession } from '../packages/piagent-core/managed/session.mjs';
import { boundRequestImages, backOffFailedCompaction, compactEarly, compactionTrigger, SUMMARY_OUTPUT_RESERVE_TOKENS } from '../packages/piagent-core/managed/compaction.mjs';
import { piSdkRoot } from './helpers/pi-sdk.mjs';

// Long tasks: a company conversation shrinks by summary before it outgrows the
// model it runs on, including after the harness moved it to a model with a
// smaller window, and after the model refused a request as too long.
const sdkRoot = piSdkRoot();
// The window arithmetic below counts every byte the model is sent: the
// member's own skills and plugins (read from the home folder) stay out of it.
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-compaction-home-'));
const supported = process.platform === 'darwin' && fs.existsSync(sdkRoot);
const WINDOW = { 'gpt-6-sol': 272000, 'claude-sonnet-5-5': 1000000 };
const SUMMARY = /context summarization assistant/;

// A Studio whose models count `perToken` characters as one token (Pi
// estimates four; Vietnamese and code are denser), report that as usage, and
// refuse (as the connector does) a request larger than their window. Studio
// itself refuses a body over 4 MiB.
async function studio(perToken = 4, granted) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8'), body = JSON.parse(raw), tokens = Math.ceil(raw.length / perToken);
    const summary = SUMMARY.test(raw), n = requests.push({ model: body.model, tokens, summary, cap: body.max_tokens ?? body.max_output_tokens, xhigh: raw.includes('"xhigh"'), previous: raw.includes('<previous-summary>'), raw: summary ? raw : null,
      compaction: req.headers['x-agent-compaction'], compacted: req.headers['x-agent-compacted'] });
    // Studio's run grant fixes the thinking level: another one is refused.
    if (granted && !raw.includes(`"effort":"${granted}"`)) {
      requests[n - 1].refused = 'grant';
      res.writeHead(401, { 'Content-Type': 'application/json', 'X-Should-Retry': 'false' });
      res.end(JSON.stringify({ error: { code: 'invalid_run_grant', message: 'invalid_run_grant', request_id: randomUUID() } })); return;
    }
    if (raw.length > 4 << 20) {
      requests[n - 1].refused = 'studio';
      res.writeHead(413, { 'Content-Type': 'application/json', 'X-Should-Retry': 'false' });
      res.end(JSON.stringify({ error: { code: 'request_too_large', message: 'request_too_large', request_id: randomUUID() } })); return;
    }
    if (tokens > WINDOW[body.model]) {
      // Studio's own error body, the same on both routes.
      requests[n - 1].refused = true;
      res.writeHead(400, { 'Content-Type': 'application/json', 'X-Should-Retry': 'false' });
      res.end(JSON.stringify({ error: { code: 'upstream_request_rejected', message: 'upstream_request_rejected', request_id: randomUUID() } })); return;
    }
    const text = summary ? `SUMMARY_${n}` : `ANSWER_${n}`;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = event => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    if (req.url.endsWith('/responses')) {
      const response = { id: `resp_${n}`, object: 'response', status: 'in_progress', model: body.model, output: [] }, item = { id: `msg_${n}`, type: 'message', role: 'assistant', status: 'in_progress', content: [] };
      emit({ type: 'response.created', response }); emit({ type: 'response.output_item.added', output_index: 0, item });
      emit({ type: 'response.content_part.added', item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
      emit({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: text });
      emit({ type: 'response.output_item.done', output_index: 0, item: { ...item, status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] } });
      emit({ type: 'response.completed', response: { ...response, status: 'completed', usage: { input_tokens: tokens, output_tokens: 20, total_tokens: tokens + 20 } } });
    } else {
      emit({ type: 'message_start', message: { id: `msg_${n}`, type: 'message', role: 'assistant', content: [], model: body.model, stop_reason: null, stop_sequence: null, usage: { input_tokens: tokens, output_tokens: 0 } } });
      emit({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      emit({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
      emit({ type: 'content_block_stop', index: 0 });
      emit({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } });
      emit({ type: 'message_stop' });
    }
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { requests, origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) };
}

const MODELS = { sonnet: { id: 'claude-sonnet-5-5', provider_model_id: 'claude-sonnet-5-5', owned_by: 'claude' }, sol: { id: 'gpt-6-sol', provider_model_id: 'gpt-6-sol', owned_by: 'codex' } };
function broker(authority, main, revision = 'r1', effort = 'medium') {
  const calls = [], role = randomUUID(); let fence = 0;
  return { calls, async request(action) {
    calls.push(action);
    if (action === 'config') return { schema_version: 2, credential_mode: 'managed', authority, key_id: 'key-a', user: { id: 'member-1' }, revision,
      models: Object.values(MODELS), harness: { configuration: { main: { model_ids: [MODELS[main].id] } } } };
    if (action === 'close') return true;
    const model = MODELS[main];
    return { ...authority, run_id: randomUUID(), role_id: role, role: 'main', fence: ++fence, provider: model.owned_by, model_id: model.id, provider_model_id: model.provider_model_id,
      effort, token: `as_run_${role}_${'x'.repeat(43)}` };
  }, async dispose() {} };
}
const authorityOf = () => ({ studio_instance_id: randomUUID(), dataset_epoch: randomUUID(), auth_generation: 1 });
const words = (label, tokens) => `${label} ` + 'lorem ipsum dolor sit amet '.repeat(Math.ceil(tokens * 4 / 27));
const compactions = managed => managed.session.sessionManager.getEntries().filter(entry => entry.type === 'compaction');
const answers = managed => managed.session.messages.filter(message => message.role === 'assistant');

test('a conversation near the window is summarised inside its run and goes on', { skip: !supported, timeout: 120000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-compaction-')), server = await studio(), agent = broker(authorityOf(), 'sol');
  const managed = await ManagedSession.create({ sdkRoot, cwd: root, origin: server.origin, broker: agent });
  try {
    await managed.session.prompt(words('first', 150000));
    assert.equal(compactions(managed).length, 0);
    await managed.session.prompt(words('second', 110000));
    // 260k of 272k: summarised before the run closed, with that run's grant.
    assert.equal(compactions(managed).length, 1);
    assert.deepEqual(server.requests.map(request => request.summary), [false, false, true]);
    assert.deepEqual(agent.calls, ['config', 'start', 'renew', 'close', 'start', 'renew', 'renew', 'close']);
    await managed.session.prompt('third');
    assert.equal(answers(managed).at(-1).stopReason, 'stop');
    // Studio's logs: the summary call names the compaction, the next call says how it ended.
    const [, , summarised, next] = server.requests;
    const [id, reason, part] = summarised.compaction.split(';');
    assert.match(id, /^[0-9a-f-]{36}$/); assert.equal(reason, 'threshold'); assert.equal(part, '1');
    const [endId, endReason, outcome, before, after, took] = next.compacted.split(';');
    assert.deepEqual([endId, endReason, outcome], [id, 'threshold', 'done']);
    assert.ok(Number(before) > 250000 && Number(after) > 0 && Number(after) < Number(before) && Number(took) >= 0, next.compacted);
    assert.ok(server.requests.filter(request => request.compacted).length === 1 && server.requests.slice(0, 2).every(request => !request.compaction));
    assert.ok(server.requests.at(-1).tokens < 150000, 'the older part is now a summary');
    assert.ok(!server.requests.some(request => request.refused));
  } finally { await managed.dispose(); await server.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('a history longer than the new harness model\'s window is summarised in parts', { skip: !supported, timeout: 180000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-compaction-')), server = await studio(), authority = authorityOf();
  let revision = 'r1', current = broker(authority, 'sonnet');
  const managed = await ManagedSession.create({ sdkRoot, cwd: root, origin: server.origin, broker: current, renewBroker: () => current, bindingRevision: () => revision });
  try {
    // About 295k tokens on a 1M-token model: under the 400k trigger, nothing to
    // summarise yet. The system prompt and tools take about 8k of it; 26.5k a
    // turn is what the 272k model below can no longer take.
    for (let turn = 1; turn <= 11; turn++) await managed.session.prompt(words(`turn ${turn}`, 26000));
    assert.equal(compactions(managed).length, 0);
    assert.ok(server.requests.at(-1).tokens > 272000);
    // The harness moves to a 272k model. One summary request of the older
    // 265k would not fit; parts that fit are summarised one after another.
    revision = 'r2'; current = broker(authority, 'sol', revision);
    await managed.session.prompt('continue on the new model');
    assert.equal(compactions(managed).length, 1);
    const summaries = server.requests.filter(request => request.summary);
    assert.ok(summaries.length >= 3, `summarised in ${summaries.length} parts`);
    assert.ok(summaries.every(request => request.model === 'gpt-6-sol' && request.tokens < 272000 && !request.refused));
    assert.deepEqual(summaries.map(request => request.previous), summaries.map((_, index) => index > 0), 'each part updates the summary of the parts before');
    assert.deepEqual(summaries.map(request => request.compaction.split(';').slice(1).join(';')), summaries.map((_, index) => `threshold;${index + 1}`), 'every part names the one compaction');
    assert.equal(new Set(summaries.map(request => request.compaction.split(';')[0])).size, 1);
    assert.match(summaries[1].raw, /SUMMARY_\d+/);
    assert.match(summaries[0].raw, /turn 1 /); assert.match(summaries.at(-1).raw, /turn 10 /);
    assert.match(compactions(managed)[0].summary, /^SUMMARY_\d+/);
    assert.equal(answers(managed).at(-1).stopReason, 'stop', answers(managed).at(-1).errorMessage);
    assert.equal(server.requests.at(-1).model, 'gpt-6-sol');
    assert.ok(!server.requests.some(request => request.refused));
  } finally { await managed.dispose(); await server.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('a request refused as too long is followed by a summary; continuing goes on', { skip: !supported, timeout: 120000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-compaction-')), server = await studio(), agent = broker(authorityOf(), 'sol');
  const managed = await ManagedSession.create({ sdkRoot, cwd: root, origin: server.origin, broker: agent });
  try {
    await managed.session.prompt(words('first', 150000));
    // One more large message inside a turn: 300k tokens do not fit the 272k window.
    await managed.session.prompt(words('second', 150000));
    assert.equal(server.requests[1].refused, true);
    assert.match(answers(managed).at(-1).errorMessage, /\[upstream_request_rejected\]/);
    // Pi's estimate is past the threshold: the older part is summarised in the same run.
    assert.equal(compactions(managed).length, 1);
    await managed.session.prompt('continue');
    assert.equal(compactions(managed).length, 1, 'no second summary');
    assert.equal(answers(managed).at(-1).stopReason, 'stop', answers(managed).at(-1).errorMessage);
    assert.deepEqual(server.requests.map(request => [request.summary, Boolean(request.refused)]), [[false, false], [false, true], [true, false], [false, false]]);
    assert.match(JSON.stringify(managed.session.messages.filter(message => message.role === 'user').map(message => message.content)), /second[\s\S]*continue/, 'the refused message is kept');
  } finally { await managed.dispose(); await server.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('dense text the estimate undercounts: continuing after the refusal summarises first', { skip: !supported, timeout: 120000 }, async () => {
  // Two characters per token: Pi's estimate stays under its threshold (212k
  // for GPT): the first answer reports about 60k, the next message adds 110k by estimate.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-compaction-')), server = await studio(2), agent = broker(authorityOf(), 'sol');
  const managed = await ManagedSession.create({ sdkRoot, cwd: root, origin: server.origin, broker: agent });
  try {
    await managed.session.prompt(words('first', 30000));
    await managed.session.prompt(words('second', 110000));
    assert.equal(server.requests[1].refused, true);
    assert.equal(compactions(managed).length, 0, 'Pi did not see it coming');
    await managed.session.prompt('continue');
    assert.equal(compactions(managed).length, 1);
    assert.equal(answers(managed).at(-1).stopReason, 'stop', answers(managed).at(-1).errorMessage);
    assert.deepEqual(server.requests.map(request => [request.summary, Boolean(request.refused)]), [[false, false], [false, true], [true, false], [false, false]]);
    assert.deepEqual(agent.calls, ['config', 'start', 'renew', 'close', 'start', 'renew', 'close', 'start', 'renew', 'renew', 'close'], 'the summary is part of the continuing run');
  } finally { await managed.dispose(); await server.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('a body over Studio\'s 4 MiB before a 1M-token window is full: the older part is summarised and continuing goes on', { skip: !supported, timeout: 120000 }, async () => {
  // JSON-heavy history (escaped code, tool calls): five bytes per token. One
  // pasted message takes the body past 4 MiB at about 850k tokens, under the
  // 1M window.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-compaction-')), server = await studio(5), agent = broker(authorityOf(), 'sonnet');
  const managed = await ManagedSession.create({ sdkRoot, cwd: root, origin: server.origin, broker: agent });
  try {
    await managed.session.prompt(words('first', 250000));
    assert.equal(compactions(managed).length, 0, 'under the 400k trigger');
    await managed.session.prompt(words('second', 850000));
    assert.equal(server.requests[1].refused, 'studio');
    assert.match(answers(managed).at(-1).errorMessage, /\[request_too_large\]/);
    await managed.session.prompt('continue');
    assert.ok(compactions(managed).length >= 1);
    assert.equal(answers(managed).at(-1).stopReason, 'stop', answers(managed).at(-1).errorMessage);
    assert.deepEqual(server.requests.slice(0, 4).map(request => [request.summary, request.refused ?? false]), [[false, false], [false, 'studio'], [true, false], [false, false]]);
    assert.ok(server.requests.slice(2).every(request => !request.refused));
  } finally { await managed.dispose(); await server.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('an unfinished plan is kept word for word through a summary', { skip: !supported, timeout: 120000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-compaction-')), server = await studio(), agent = broker(authorityOf(), 'sol');
  const managed = await ManagedSession.create({ sdkRoot, cwd: root, origin: server.origin, broker: agent });
  try {
    await managed.session.prompt(words('first', 150000));
    managed.background = { running: () => [{ id: 'p1', command: 'npm run dev' }], dispose: async () => {} };
    managed.session.sessionManager.appendCustomEntry('agent-watch-plan', { plan: [{ step: 'Migrate the cart schema', status: 'completed' }, { step: 'Backfill old orders', status: 'in_progress' }], explanation: '' });
    await managed.session.prompt(words('second', 110000));
    const [compaction] = compactions(managed);
    assert.match(compaction.summary, /Current plan \(kept verbatim[^\n]*\n1\. \[x\] Migrate the cart schema\n2\. \[>\] Backfill old orders\n\nBackground processes still running[^\n]*\n- p1: npm run dev$/);
    managed.background = null;
    // A finished plan is not added again (an earlier summary may still mention it).
    managed.session.sessionManager.appendCustomEntry('agent-watch-plan', { plan: [{ step: 'Backfill old orders', status: 'completed' }], explanation: '' });
    await managed.session.prompt(words('third', 150000)); await managed.session.prompt(words('fourth', 110000));
    assert.ok(compactions(managed).length >= 2);
    assert.doesNotMatch(compactions(managed).at(-1).summary, /Current plan \(kept verbatim[^\n]*\n1\. \[x\] Backfill old orders/);
    assert.doesNotMatch(compactions(managed).at(-1).summary, /Backfill old orders\s*$/);
  } finally { await managed.dispose(); await server.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('a 1M-token window is summarised at 400k on Claude, not when nearly full', { skip: !supported, timeout: 120000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-compaction-')), server = await studio(), agent = broker(authorityOf(), 'sonnet');
  const managed = await ManagedSession.create({ sdkRoot, cwd: root, origin: server.origin, broker: agent });
  try {
    await managed.session.prompt(words('first', 300000));
    assert.equal(compactions(managed).length, 0, 'past 300k and still whole');
    await managed.session.prompt(words('second', 120000));
    assert.equal(compactions(managed).length, 1, '420k of 1M is past the trigger');
    await managed.session.prompt('third');
    assert.ok(server.requests.at(-1).tokens < 150000, 'the older part is now a summary');
    assert.equal(answers(managed).at(-1).stopReason, 'stop');
  } finally { await managed.dispose(); await server.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('a summary of a conversation at xhigh keeps its run\'s level and may write as much as the model can', { skip: !supported, timeout: 120000 }, async () => {
  // 2026-11-12: Claude at xhigh spent the 13k summary budget thinking and
  // stopped at the cap, six summaries in a row; a summary at medium was then
  // refused by Studio, whose run grant fixes the level.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-compaction-')), server = await studio(4, 'xhigh'), agent = broker(authorityOf(), 'sonnet', 'r1', 'xhigh');
  const managed = await ManagedSession.create({ sdkRoot, cwd: root, origin: server.origin, broker: agent });
  try {
    await managed.session.prompt(words('first', 200000));
    await managed.session.prompt(words('second', 230000));
    assert.equal(compactions(managed).length, 1);
    assert.ok(server.requests.every(request => !request.refused), 'Studio admits every request');
    const [summary] = server.requests.filter(request => request.summary);
    assert.ok(server.requests.every(request => request.xhigh), 'the summary thinks at the grant\'s level');
    // Pi 1.4 and later write a summary within the model's own output limit
    // (Sonnet 5.5: 128k); before, it was a share of a 16k reserve.
    assert.equal(summary.cap, 128000);
    assert.ok(summary.cap >= SUMMARY_OUTPUT_RESERVE_TOKENS);
    assert.equal(managed.session.thinkingLevel, 'xhigh');
  } finally { await managed.dispose(); await server.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('/compact between turns opens a run of its own and closes it', { skip: !supported, timeout: 120000 }, async () => {
  // 2026-11-13: a conversation too long to continue could not be summarised
  // by hand either: "no company run is active".
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-compaction-')), server = await studio(4, 'xhigh'), agent = broker(authorityOf(), 'sonnet', 'r1', 'xhigh');
  const managed = await ManagedSession.create({ sdkRoot, cwd: root, origin: server.origin, broker: agent });
  try {
    await managed.session.prompt(words('first', 60000));
    await managed.session.prompt(words('second', 40000));
    assert.equal(compactions(managed).length, 0, 'under the trigger');
    const starts = agent.calls.filter(call => call === 'start').length, closes = agent.calls.filter(call => call === 'close').length;
    await managed.session.compact();
    assert.equal(compactions(managed).length, 1);
    assert.ok(server.requests.at(-1).summary && !server.requests.at(-1).refused);
    assert.equal(agent.calls.filter(call => call === 'start').length, starts + 1, 'one run for the summary');
    assert.equal(agent.calls.filter(call => call === 'close').length, closes + 1, 'and it is closed');
    await managed.session.prompt('third');
    assert.equal(answers(managed).at(-1).stopReason, 'stop', answers(managed).at(-1).errorMessage);
  } finally { await managed.dispose(); await server.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('the trigger follows the model: 85% of what it really takes, room for one large step, never past 300k, or 400k on Claude', () => {
  assert.equal(compactionTrigger({ contextWindow: 272000, api: 'openai-responses' }), 212000, 'GPT through Codex takes about 252k');
  assert.equal(compactionTrigger({ contextWindow: 500000, api: 'openai-codex-responses' }), 212000, 'a larger reported GPT window changes nothing');
  assert.equal(compactionTrigger({ contextWindow: 1000000, api: 'anthropic-messages' }), 400000);
  assert.equal(compactionTrigger({ contextWindow: 1000000, api: 'openai-completions' }), 300000, 'another vendor\'s long window keeps 300k');
  assert.equal(compactionTrigger({ contextWindow: 200000, api: 'anthropic-messages' }), 160000);
  assert.equal(compactionTrigger(128000), 88000);
  const settings = { getCompactionSettings: () => ({ enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 }) };
  assert.equal(compactEarly(settings), settings);
  assert.deepEqual(settings.getCompactionSettings({ contextWindow: 1000000 }), { enabled: true, reserveTokens: 700000, keepRecentTokens: 20000 });
  assert.equal(settings.getCompactionSettings({ contextWindow: 272000, api: 'openai-responses' }).reserveTokens, 60000);
  assert.equal(settings.getCompactionSettings(undefined).reserveTokens, 16384);
});

test('a failed summary is not asked again at every step: 1, 2, 4 … minutes, at most 30', async () => {
  let clock = 0, runs = 0; const listeners = [];
  const session = { subscribe: listener => listeners.push(listener), _runAutoCompaction: async () => { runs += 1; return true; } };
  backOffFailedCompaction(session, () => clock);
  const end = event => listeners.forEach(listener => listener({ type: 'compaction_end', reason: 'threshold', ...event }));
  assert.equal(await session._runAutoCompaction('threshold', false), true);
  end({ result: undefined, aborted: false, errorMessage: 'refused' });
  clock += 59_000; assert.equal(await session._runAutoCompaction('threshold', false), false);
  assert.equal(await session._runAutoCompaction('overflow', true), true, 'an overflow is not held back');
  clock += 1_000; assert.equal(await session._runAutoCompaction('threshold', false), true);
  end({ result: undefined, aborted: false });
  clock += 119_000; assert.equal(await session._runAutoCompaction('threshold', false), false);
  clock += 1_000; assert.equal(await session._runAutoCompaction('threshold', false), true);
  for (let i = 0; i < 10; i++) end({ result: undefined, aborted: false });
  clock += 30 * 60_000 - 1; assert.equal(await session._runAutoCompaction('threshold', false), false);
  clock += 1; assert.equal(await session._runAutoCompaction('threshold', false), true);
  end({ result: { summary: 'ok' } });
  assert.equal(await session._runAutoCompaction('threshold', false), true, 'a success clears the wait');
  end({ result: undefined, aborted: true });
  assert.equal(await session._runAutoCompaction('threshold', false), true, 'a stopped summary is not a failure');
  assert.equal(runs, 7);
});

test('a request carries only the newest images within the body budget; the session keeps them all', () => {
  const image = (data) => ({ type: 'image', mimeType: 'image/png', data });
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'look' }, image('a'.repeat(400))] },
    { role: 'toolResult', toolCallId: 't1', content: [{ type: 'text', text: 'shot 1' }, image('b'.repeat(400))] },
    { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
    { role: 'toolResult', toolCallId: 't2', content: [image('c'.repeat(300)), image('d'.repeat(300))] }
  ];
  const before = JSON.stringify(messages);
  const sent = boundRequestImages(messages, 1000, 20);
  assert.equal(JSON.stringify(messages), before, 'the session messages are not changed');
  const kinds = sent.map((message) => message.content.map((part) => part.type === 'image' ? part.data[0] : 'text'));
  assert.deepEqual(kinds, [['text', 'text'], ['text', 'b'], ['text'], ['c', 'd']]);
  assert.match(sent[0].content[1].text, /^\[Image left out of this request \(image\/png, 1 KB\)/);
  assert.equal(sent[2], messages[2]);
  // The count cap applies even when bytes would fit.
  assert.equal(boundRequestImages(messages, 10_000, 2).flatMap((message) => message.content).filter((part) => part.type === 'image').length, 2);
});
