// Reviewed gaps in Pi's bundled catalog (written for 0.87.1). Never infer context/output
// limits for an unknown future model.
// Claude Sonnet 5.5, checked 2026-09-30:
// https://platform.claude.com/docs/en/models/overview
// https://platform.claude.com/docs/en/build-with-claude/effort
const sonnet55 = {
  id: 'claude-sonnet-5-5', provider: 'anthropic', api: 'anthropic-messages',
  name: 'Claude Sonnet 5.5', reasoning: true, input: ['text', 'image'],
  contextWindow: 1000000, maxTokens: 128000,
  cost: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
  compat: { forceAdaptiveThinking: true, supportsTemperature: false, supportsStrictTools: true, supportsMidConvoEffort: true },
  promptCache: { short: 300, long: 3600 },
};
// Claude Haiku 5.5, released 2026-10-07, checked 2026-10-08: 1M context,
// 128k output, adaptive thinking with effort; $0.10/$0.50 per 1M, cache read
// $0.01, 5m cache write $0.125, all five times above 100k input tokens.
// https://platform.claude.com/docs/en/models/haiku-5-5/overview
const haiku55 = {
  id: 'claude-haiku-5-5', provider: 'anthropic', api: 'anthropic-messages',
  name: 'Claude Haiku 5.5', reasoning: true, input: ['text', 'image'],
  contextWindow: 1000000, maxTokens: 128000,
  cost: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, tiers: [{ inputTokensAbove: 100000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }] },
  thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
  compat: { forceAdaptiveThinking: true, supportsTemperature: false, supportsStrictTools: true, supportsMidConvoEffort: true },
  promptCache: { short: 300, long: 3600 },
};
// Claude Opus 5.6 and Sonnet 5.6, released 2026-12-21, checked 2026-12-22 (Pi
// 1.3.0 has neither): 1M context, 128k output, thinking always on, effort low
// to max, no long-context price tier. Opus $4/$20 per 1M, cache read $0.20,
// 5m cache write $5; Sonnet $2/$10, cache read $0.10, cache write $2.50.
// https://platform.claude.com/docs/en/models/opus-5-6/overview
// https://platform.claude.com/docs/en/models/sonnet-5-6/overview
const opus56 = { ...sonnet55, id: 'claude-opus-5-6', name: 'Claude Opus 5.6', cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } };
const sonnet56 = { ...sonnet55, id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6', cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } };
// GPT-6.1 Sol through Codex, checked 2026-10-01: Codex keeps the 272k window
// of its pricing tier (the API model has 1.05M); 128k output; efforts low to
// max, no none/minimal; $2/$10 per 1M, cached $0.10, doubled above 272k.
// https://developers.openai.com/api/docs/models/gpt-6.1-sol
// https://learn.chatgpt.com/docs/models
// https://pi.dev/models/openai-codex/gpt-6-1-sol
const sol61 = {
  id: 'gpt-6.1-sol', provider: 'openai-codex', api: 'openai-codex-responses', baseUrl: 'https://chatgpt.com/backend-api',
  name: 'GPT-6.1 Sol', reasoning: true, input: ['text', 'image'],
  contextWindow: 272000, maxTokens: 128000,
  cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, tiers: [{ inputTokensAbove: 272000, input: 4, output: 15, cacheRead: 0.2, cacheWrite: 5 }] },
  thinkingLevelMap: { off: null, minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
  compat: { supportsOpenAIGrammarTools: true, supportsAdditionalTools: true, supportsToolSearch: true, supportsMidConvoSystemMessages: true },
  inputLimits: { images: { resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4718592, jpegQuality: 80 } } },
};
// GPT-6.2 Astra and Sol through Codex, released 2026-11-17, checked
// 2026-11-18 (Pi 1.3.0 has neither): same shape as GPT-6.1 Sol. Astra keeps
// Codex's 272k window; Sol is offered 500k but company sessions keep 272k,
// the window of its base price, as 6.1 Sol. Astra $8/$40 per 1M, cached
// $0.40, cache write $10; Sol $2/$10, cached $0.10, cache write $2.50. Above
// 272k input and cache cost 2x and output 1.5x.
// https://developers.openai.com/api/docs/models/gpt-6.2-astra
// https://developers.openai.com/api/docs/models/gpt-6.2-sol
const astra62 = {
  ...sol61, id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra',
  cost: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10, tiers: [{ inputTokensAbove: 272000, input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 }] },
};
const sol62 = { ...sol61, id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' };
// GPT-6.3 Astra through Codex, released 2026-12-11, checked 2026-12-12: the
// same window, output cap and prices as GPT-6.2 Astra (Codex keeps 272k; the
// API's 922k maximum input stays out of company sessions). Its "persistent"
// effort is not offered: Studio sends a fixed effort.
// https://developers.openai.com/api/docs/models/gpt-6.3-astra
const astra63 = { ...astra62, id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' };
const GAPS = { anthropic: [sonnet55, haiku55, opus56, sonnet56], 'openai-codex': [sol61, sol62, astra62, astra63] };
// Studio's providers: the Claude and Codex subscriptions, or an API-key
// vendor (DeepSeek, Kimi, GLM, MiMo, Qwen, OpenCode, Grok) whose id is Pi's
// own provider id; Studio runs vendors as OpenAI Chat Completions.
const VENDOR = /^[a-z][a-z0-9-]{1,39}$/;
export const isVendor = provider => typeof provider === 'string' && provider !== 'claude' && provider !== 'codex' && VENDOR.test(provider);
export function piProvider(provider) { return provider === 'claude' ? 'anthropic' : provider === 'codex' ? 'openai-codex' : provider; }
export function studioAPI(provider) { return provider === 'claude' ? 'anthropic-messages' : provider === 'codex' ? 'openai-responses' : 'openai-completions'; }
export function studioPath(provider) { return provider === 'claude' ? '/claude' : provider === 'codex' ? '/v1' : '/openai/v1'; }
// Reviewed limits that win over a newer host catalog. Pi 1.3.0 gives Sol the
// 500k window Codex now allows; company sessions keep 272k, the window of
// Codex's base price (doubled above it), so a host update changes no cost.
const CAPS = { 'openai-codex': { 'gpt-6.1-sol': 272000, 'gpt-6.2-sol': 272000, 'gpt-6.2-astra': 272000, 'gpt-6.3-astra': 272000 } };
export function nativeManagedModel(runtime, provider, id) {
  const gap = GAPS[provider]?.find(model => model.id === id);
  const model = runtime.getModel(provider, id);
  if (!model) return gap ? structuredClone(gap) : undefined;
  const cap = CAPS[provider]?.[id];
  return cap && model.contextWindow > cap ? { ...model, contextWindow: cap } : model;
}
