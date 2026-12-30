import test from 'node:test';
import assert from 'node:assert/strict';
import '../scripts/register-typescript-loader.mjs';
import { closedTail, nextPosition, streamingBlocks, wordCut } from '../packages/piagent-webui/client/src/smooth-text.ts';
import { sameJson } from '../packages/piagent-webui/client/src/frame-batched-state.ts';
import { GatewayEventStore } from '../packages/piagent-webui/gateway/gateway-events.ts';

test('a streaming answer is split into blocks that no longer change and the one being written', () => {
  assert.deepEqual(streamingBlocks('one'), ['one']);
  assert.deepEqual(streamingBlocks('one\n\ntwo\n\nthr'), ['one', 'two', 'thr']);
  assert.deepEqual(streamingBlocks('intro\n\n```js\nconst a = 1;\n\nconst b'), ['intro', '```js\nconst a = 1;\n\nconst b'], 'never inside an open code fence');
  assert.deepEqual(streamingBlocks('a\n\n```js\nx\n```\n\nb'), ['a', '```js\nx\n```', 'b'], 'after a closed fence');
  assert.deepEqual(streamingBlocks('1. one\n\n   more\n\n2. two\n\nend'), ['1. one\n\n   more\n\n2. two', 'end'], 'a list stays one block');
  // Finished blocks never change as text is added.
  const text = 'Intro **bold**\n\n- a\n- b\n\n```js\nx\n\ny\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nEnd.';
  let before = [];
  for (let end = 1; end <= text.length; end += 1) {
    const blocks = streamingBlocks(text.slice(0, end)), done = blocks.slice(0, -1);
    assert.deepEqual(done.slice(0, before.length), before, text.slice(0, end)); before = done;
  }
});

test('the block being written shows no half-typed marks', () => {
  for (const [text, shown] of [['a **bo', 'a **bo**'], ['a **', 'a '], ['a **bold*', 'a **bold**'], ['a **bold** b', 'a **bold** b'], ['run `npm te', 'run `npm te`'], ['run `', 'run '], ['`a ** b` c', '`a ** b` c'],
    ['see [the do', 'see the do'], ['see [the doc](https://exa', 'see the doc'], ['see [the doc](https://example.com)', 'see [the doc](https://example.com)'], ['- [ ] task', '- [ ] task'],
    ['text\n``', 'text'], ['```js\nx\n``', '```js\nx'], ['```js\nx **y', '```js\nx **y'], ['a\n| x | y |', 'a'], ['| x | y |\n|--', ''], ['| x | y |\n|---|---|', '| x | y |\n|---|---|'], ['| x | y |\n|---|---|\n| 1', '| x | y |\n|---|---|\n| 1']])
    assert.equal(closedTail(text), shown, text);
});

test('the shown text catches up steadily, by whole words, and never stops short', () => {
  let position = 0, longest = 0, frames = 0;
  while (position < 400) { const next = nextPosition(position, 400, 16); longest = Math.max(longest, next - position); position = next; frames += 1; }
  assert.ok(longest <= 33 && frames < 120, `${longest} characters at most, ${frames} frames`);
  assert.equal(nextPosition(10, 400, 1_000), 400, 'a hidden tab replays nothing');
  assert.equal('Xin chào bạn'.slice(0, wordCut('Xin chào bạn', 6)), 'Xin ');
  assert.equal(wordCut('Xin chào', 8), 8);
  const family = '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}', text = family.repeat(20);
  for (let at = 0; at < text.length; at += 1) assert.equal(wordCut(text, at) <= 33 || wordCut(text, at) % family.length === 0, true, `cut ${at}`);
});

test('a refresh that brings nothing new keeps the same object', () => {
  const value = { rows: [{ id: 1 }] };
  assert.equal(sameJson(value, { rows: [{ id: 1 }] }), true);
  assert.equal(sameJson(value, { rows: [{ id: 2 }] }), false);
  assert.equal(sameJson(undefined, value), false);
});

test('a client far behind reloads the snapshot instead of replaying hundreds of events', () => {
  const store = new GatewayEventStore();
  for (let index = 0; index < 300; index += 1) store.publish('catalog.changed', { reason: `change ${index}` });
  assert.equal(store.replay(290).state, 'current');
  assert.equal(store.replay(290).events.length, 10, 'a short gap replays');
  assert.equal(store.replay(10).state, 'resync-required', 'a long gap reloads the snapshot');
});
