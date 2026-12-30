import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { failureCode } from '../runtime/managed-failure.mjs';
import { currentPlan, unfinished, planText } from './workflow.mjs';

// One message longer than a summary part (a pasted log) keeps its start and
// end for the summary; the transcript itself is unchanged.
function clip(message, tokens) {
  const keep = tokens * 2, cut = text => text.length <= 2 * keep ? text : `${text.slice(0, keep)}\n[… ${text.length - 2 * keep} characters left out of this summary …]\n${text.slice(-keep)}`;
  if (typeof message.content === 'string') return { ...message, content: cut(message.content) };
  if (!Array.isArray(message.content)) return message;
  return { ...message, content: message.content.map(part => part.type === 'text' ? { ...part, text: cut(part.text) } : part.type === 'thinking' ? { ...part, thinking: cut(part.thinking ?? '') } : part) };
}
function addUsage(a, b) {
  const sum = (x, y) => (x ?? 0) + (y ?? 0);
  return { ...a, input: sum(a.input, b.input), output: sum(a.output, b.output), cacheRead: sum(a.cacheRead, b.cacheRead), cacheWrite: sum(a.cacheWrite, b.cacheWrite),
    totalTokens: sum(a.totalTokens, b.totalTokens), cost: Object.fromEntries(Object.keys(a.cost ?? {}).map(k => [k, sum(a.cost[k], b.cost?.[k])])) };
}

// When a long conversation is summarised, per model and its context (owner,
// 2026-11-15). Pi waits until the window is full but for its 16k reserve. A
// turn re-reads the whole context, so a full 1M-token window bills about 1M
// input tokens per step and answers worse: never later than 300k tokens, or
// 400k on Claude (owner, 2026-12-30: fewer summaries, more of the work kept).
// GPT through Codex reports a 272k window but takes about 252k of input (the
// rest is its own room), and a 300k or a 90% trigger let a GPT conversation
// overflow before it was summarised; a Claude 1M window is far from it. So
// the trigger is 85% of what the model really takes, with room left for one
// large step (a tool result read in the same step lands before Pi checks
// again): Claude 1M → 400k, GPT 272k → 212k, a 128k vendor model → 88k.
export const COMPACT_SHARE = 0.85, COMPACT_CEILING_TOKENS = 300_000, CLAUDE_CEILING_TOKENS = 400_000, CODEX_INPUT_TOKENS = 252_000, STEP_HEADROOM_TOKENS = 40_000;
// Pi's own reserve: the trigger keeps it free below the window.
export const SUMMARY_RESERVE_TOKENS = 16_384;
// Room kept free in the window for what a summary writes, its thinking
// included (Pi 1.4 and later let it write up to the model's own limit). Pi's 16k reserve gave
// 13k: a 300k-token conversation on Claude at xhigh spent it all thinking and
// stopped at the cap ("generation hit the token cap"), six times in a row on
// 2026-11-12. The summary thinks at the run's own level (Studio's run grant
// fixes it: a summary at another level is refused as invalid_run_grant), so
// it gets room instead.
export const SUMMARY_OUTPUT_RESERVE_TOKENS = 65_536;
const CODEX_APIS = new Set(['openai-responses', 'openai-codex-responses']);
// What the model really takes as input: its window, or Codex's input limit for GPT.
export function usableWindow(model) {
  const window = model?.contextWindow;
  if (!(window > 0)) return 0;
  return CODEX_APIS.has(model.api) ? Math.min(window, CODEX_INPUT_TOKENS) : window;
}
export function compactionTrigger(model) {
  const usable = typeof model === 'number' ? model : usableWindow(model);
  const ceiling = model?.api === 'anthropic-messages' ? CLAUDE_CEILING_TOKENS : COMPACT_CEILING_TOKENS;
  return Math.max(8192, Math.min(Math.floor(usable * COMPACT_SHARE), usable - STEP_HEADROOM_TOKENS, usable - SUMMARY_RESERVE_TOKENS, ceiling));
}
// Pi compacts once context > window - reserveTokens: the trigger is set
// through the reserve, per model (Auto may move a conversation to another
// window). The summary keeps Pi's reserve (see stageCompaction). Subagents
// get the same trigger (helper-run.mjs): a general or explore helper reading a
// large codebase fills a GPT window as the main agent does.
export function compactEarly(settingsManager) {
  const settings = settingsManager.getCompactionSettings.bind(settingsManager);
  settingsManager.getCompactionSettings = model => {
    const own = settings(model), window = model?.contextWindow;
    return window > 0 ? { ...own, reserveTokens: Math.max(own.reserveTokens, window - compactionTrigger(model)) } : own;
  };
  return settingsManager;
}
// A summary that failed is not asked again at every step: each attempt can
// cost a full read of the conversation. Threshold attempts wait 1, 2, 4 …
// minutes (at most 30) after a failure; a success or an overflow (Pi retries
// that once on its own) is not held back.
export const COMPACT_BACKOFF_MS = 60_000, COMPACT_BACKOFF_MAX_MS = 30 * 60_000;
export function backOffFailedCompaction(session, now = Date.now) {
  const run = session._runAutoCompaction?.bind(session);
  if (!run) throw Error('managed-sdk-version-unqualified');
  let failures = 0, failedAt = 0;
  session.subscribe(event => {
    if (event?.type !== 'compaction_end' || event.reason !== 'threshold') return;
    if (event.result) failures = 0;
    else if (!event.aborted) { failures += 1; failedAt = now(); }
  });
  session._runAutoCompaction = (reason, willRetry) => {
    const wait = failures ? Math.min(COMPACT_BACKOFF_MS * 2 ** (failures - 1), COMPACT_BACKOFF_MAX_MS) : 0;
    if (reason === 'threshold' && now() - failedAt < wait) return Promise.resolve(false);
    return run(reason, willRetry);
  };
}

// Pi summarises everything older than the kept tail in one request. A
// conversation can be longer than the window of the model a run uses now
// (the harness moved from a 1M-token model to a 272k one, or Auto fell
// back), and that request is then refused, so the conversation could never
// shrink again. Such a history is summarised in parts that fit, each part
// updating the summary of the parts before.
export async function stageCompaction(session, api, sdk, running = () => []) {
  const whole = session._runDefaultCompaction?.bind(session);
  if (!whole || !session._getSummarizationRequestAuth || !session._summarizationRetryCallbacks) throw Error('managed-sdk-version-unqualified');
  const { computeFileLists, formatFileOperations } = await import(pathToFileURL(path.join(sdk, 'dist/core/compaction/utils.js')));
  // An unfinished plan is kept word for word: the summary would lose its steps.
  // So are the background processes: without them the agent starts a second
  // dev server, or never stops the first.
  const withPlan = result => {
    const plan = currentPlan(session.sessionManager), processes = running();
    const kept = [unfinished(plan) ? `Current plan (kept verbatim; keep it up to date with update_plan):\n${planText(plan)}` : '',
      processes.length ? `Background processes still running (read one with process_output, end it with stop_process; do not start it again):\n${processes.map(p => `- ${p.id}: ${p.command.slice(0, 200)}`).join('\n')}` : ''].filter(Boolean);
    return kept.length ? { ...result, summary: [result.summary, ...kept].join('\n\n') } : result;
  };
  // Pi 1.3.0 resolves the request (key, headers, env) inside the call.
  session._runDefaultCompaction = async (preparation, model, instructions, signal, reason) => {
    // The reserve that set the trigger is not the summary's budget.
    const settings = { ...preparation.settings, reserveTokens: SUMMARY_OUTPUT_RESERVE_TOKENS };
    preparation = { ...preparation, settings };
    const { previousSummary } = preparation, room = model.contextWindow - settings.reserveTokens;
    const history = [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages];
    const size = history.reduce((n, m) => n + api.estimateTokens(m), 0) + Math.ceil((previousSummary?.length ?? 0) / 4);
    if (size + 4096 <= room) {
      try { return withPlan(await whole(preparation, model, instructions, signal, reason)); }
      // Token estimates are rough, and Studio takes at most 4 MiB per body:
      // a single request refused as too large is retried in parts.
      catch (error) { if (signal?.aborted || !['upstream_request_rejected', 'request_too_large'].includes(failureCode(error?.message))) throw error; }
    }
    // Half the window per part leaves room for dense text (Vietnamese, code),
    // the previous summary and the answer.
    const budget = Math.max(8192, Math.floor(room / 2) - SUMMARY_RESERVE_TOKENS), parts = [];
    for (const message of history) {
      const fitted = clip(message, budget), tokens = api.estimateTokens(fitted), part = parts.at(-1);
      if (part && part.tokens + tokens <= budget) { part.messages.push(fitted); part.tokens += tokens; }
      else parts.push({ messages: [fitted], tokens });
    }
    let summary = previousSummary, usage;
    const request = await session._getSummarizationRequestAuth(model, signal);
    for (const part of parts) {
      const result = await api.generateSummaryWithUsage(part.messages, request.model, settings.reserveTokens, request.apiKey, request.headers, signal, instructions, summary,
        request.thinkingLevel, session.agent.streamFunction, request.env, session.settingsManager.getRetrySettings(), session._summarizationRetryCallbacks({ source: 'compaction', reason }), undefined);
      summary = result.text; usage = usage ? addUsage(usage, result.usage) : result.usage;
    }
    const { readFiles, modifiedFiles } = computeFileLists(preparation.fileOps);
    return withPlan({ summary: summary + formatFileOperations(readFiles, modifiedFiles), firstKeptEntryId: preparation.firstKeptEntryId,
      tokensBefore: preparation.tokensBefore, usage, details: { readFiles, modifiedFiles } });
  };
}

// Studio takes at most 4 MiB per request body, and a summary is triggered by
// tokens: an image costs ~1.6k tokens but its base64 can weigh half a megabyte,
// so a run of screenshots overflows the body long before the window
// (request_too_large at 130k tokens). Each request therefore carries only the
// newest images within a byte and count budget; older ones become a line saying
// so. The session keeps every image; only what is sent shrinks.
export const REQUEST_IMAGE_BYTES = 2 * 1024 * 1024, REQUEST_IMAGE_COUNT = 20;
export function boundRequestImages(messages, budget = REQUEST_IMAGE_BYTES, count = REQUEST_IMAGE_COUNT) {
  let bytes = 0, kept = 0;
  const out = [...messages];
  for (let index = out.length - 1; index >= 0; index -= 1) {
    const message = out[index];
    if (!Array.isArray(message?.content) || !message.content.some(part => part?.type === 'image')) continue;
    const content = [...message.content];
    for (let at = content.length - 1; at >= 0; at -= 1) {
      const part = content[at];
      if (part?.type !== 'image') continue;
      const size = typeof part.data === 'string' ? part.data.length : 0;
      if (kept < count && bytes + size <= budget) { bytes += size; kept += 1; continue; }
      content[at] = { type: 'text', text: `[Image left out of this request (${part.mimeType ?? 'image'}, ${Math.ceil(size * 3 / 4 / 1024)} KB): Studio takes at most 4 MiB per request, so only the newest images are sent again. Take a new screenshot or read the file again if you need to see it.]` };
    }
    out[index] = { ...message, content };
  }
  return out;
}

// What a compaction did, for Studio's logs (Logs → "Lượt agent"): its summary
// calls name it (X-Agent-Compaction) and the main agent's next call says how
// it ended (X-Agent-Compacted, see compactionHeaders). Pi's own token counts
// only; no summary text leaves.
export function trackCompaction(owner, session, now = Date.now) {
  const run = session._runDefaultCompaction?.bind(session);
  if (!run) throw Error('managed-sdk-version-unqualified');
  session._runDefaultCompaction = (preparation, ...rest) => {
    if (owner.compaction) owner.compaction.before ??= preparation?.tokensBefore;
    return run(preparation, ...rest);
  };
  session.subscribe(event => {
    if (event?.type === 'compaction_start') owner.compaction = { id: randomUUID(), reason: event.reason, part: 0, at: now() };
    else if (event?.type === 'compaction_end' && owner.compaction) {
      const c = owner.compaction;
      owner.compaction = null;
      owner.compacted = { id: c.id, reason: c.reason, outcome: event.result ? 'done' : event.aborted ? 'aborted' : 'failed',
        before: event.result?.tokensBefore ?? c.before, after: event.result?.estimatedTokensAfter, ms: now() - c.at };
    }
  });
}
