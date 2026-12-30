import { patchStats } from './risk-lanes.mjs';

// What the member's request asks for, written down by a helper that has not
// seen the patch: a reviewer who reads the code first tends to judge what the
// code does, not what was asked. Only a risky change (risk-lanes.mjs) that a
// review is required for pays for it: one short helper call without tools.
// The agent tries a change of the interface against the list, and the
// reviewer checks each line of it.
export const MAX_EXPECTATIONS = 8;
export const EXPECT_PROMPT = `You write down what a change must do before anyone reviews it. You see only the member's request; you have not seen the code and cannot read it, on purpose. List what a user or a caller could observe when the work is right: each asked-for behaviour, what must keep working, and the edge cases the request itself implies (empty, wrong or repeated input, no permission, the network failing). One observable fact per line, in the member's language, each checkable by running the product or a test. Never invent a requirement, a name, a number or a technology the request does not give; leave out style, internals and generic advice. At most ${MAX_EXPECTATIONS} lines, the most important first; an empty list when the request says too little. Answer with one JSON object in a \`\`\`json block and nothing else: {"expectations":["..."],"summary":"one sentence"}.`;
const BRIEF = 'List what must be observably true when this request is done. The work is finished and waits for review; you have not seen it.';

export function readExpectations(reply) {
  for (const [, raw] of [...String(reply).matchAll(/```json\s*([\s\S]*?)```/g)].reverse()) {
    try {
      const list = JSON.parse(raw)?.expectations;
      if (Array.isArray(list)) return list.filter(item => typeof item === 'string' && item.trim()).map(item => item.replace(/\s+/g, ' ').trim().slice(0, 300)).slice(0, MAX_EXPECTATIONS);
    } catch { /* not this block */ }
  }
  return [];
}
const numbered = list => list.map((item, i) => `${i + 1}. ${item}`).join('\n');

// Asked once per run; a helper that cannot run leaves the review as it was.
export async function writeExpectations(managed, run, signal) {
  if (run.expectations || run.lane !== 'risky' || run.docsOnly) return;
  run.expectations = [];
  try {
    const result = await managed.delegate({ role: 'review', task: BRIEF, title: 'Ghi điều cần đạt từ yêu cầu gốc' }, signal, { harness: true, blind: true });
    run.expectations = readExpectations((result?.content ?? []).map(part => part.text ?? '').join('\n'));
  } catch { /* the review still runs */ }
}
export const expectationsText = run => run.expectations?.length
  ? `\n\nWhat the request asks for, written by someone who has not seen this patch. Check each against the code: report one that is not met as a finding, and ignore one the request does not support.\n${numbered(run.expectations)}` : '';

// A change of the interface is tried in the running product before the review,
// once: tests seldom show a button that does nothing.
const INTERFACE = /\.(?:tsx|jsx|vue|svelte|astro|html|css|scss|less|swift|kt|dart|xib|storyboard)$/i;
const NOT_SHIPPED = /(?:^|\/)(?:tests?|__tests__|e2e|spec|stories|docs?)\/|\.(?:test|spec|stories)\.[a-z]+$/i;
const TRIAL = /\b(?:playwright|cypress|puppeteer|maestro|detox|xcuitest|chromedriver|selenium)\b|\bsimctl\b|\baxe\s|\badb\s|\be2e\b|test:ui\b/i;
export const interfaceFiles = snapshot => (patchStats(snapshot)?.paths ?? []).filter(file => INTERFACE.test(file) && !NOT_SHIPPED.test(file));
export const isTrial = (name, args) => name === 'run_on_simulator' || ['bash', 'run_with_network', 'run_with_docker', 'run_on_host'].includes(name) && TRIAL.test(String(args?.command ?? ''));
export async function trialAsk(managed, run) {
  if (run.trialAsked || run.tried || run.lane !== 'risky' || run.docsOnly || run.approvalDeclined) return null;
  let files = [];
  try { files = interfaceFiles(await managed.patchSnapshot?.()); } catch { /* unreadable: nothing to ask */ }
  if (!files.length) return null;
  run.trialAsked = true;
  return `Harness: this change touches the interface (${files.slice(0, 6).join(', ')}${files.length > 6 ? `, and ${files.length - 6} more` : ''}) and nothing in this turn used it as a person would. Start the product with test data, walk through the changed flow (a browser with the project's Playwright, or the simulator for an app), look at a screenshot, and fix what is wrong.${run.expectations?.length ? ` The request asks for:\n${numbered(run.expectations)}\n` : ' '}Do not sign in to a real account or change real data. If it cannot run here, say in one line what is missing and go on.`;
}
