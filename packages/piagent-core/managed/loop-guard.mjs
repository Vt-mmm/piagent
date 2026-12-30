import { isReadOnlyCommand } from './repository-checks.mjs';
import { alwaysBypass } from './permission.mjs';

// The same call failing the same way over and over: an agent that lost the
// thread repeats a command, an edit or a fetch and spends the turn on it. The
// third identical failure in a row carries a note asking for another way; the
// sixth is refused before it runs, until something changed. Always bypass only
// gets the note: nothing there is refused.
export const REMIND_AFTER = 3, REFUSE_AFTER = 5;
// A service that is starting or a network that is back is worth one more try.
export const RETRY_MS = 5 * 60_000;
const SKIPPED = new Set(['delegate', 'ask_user', 'update_plan', 'resolve_objection', 'waive_checks', 'workflow_context']);
const STOPPED = /^managed-(?:tool|helper|operation)-(?:cancelled|expired|denied)|Command aborted\s*$/;

const stable = value => Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
const textOf = result => (result?.content ?? []).filter(part => part?.type === 'text').map(part => part.text ?? '').join('\n');
// Durations, ports and process ids differ between two runs of one failure.
const sameWords = text => String(text).replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(-4000);
// timeout and a description change how a call runs or reads, not what it does.
const callKey = (name, { timeout: _t, description: _d, ...args } = {}) => `${name} ${JSON.stringify(stable(args))}`;

export class LoopGuard {
  constructor(now = Date.now) { this.now = now; this.failures = new Map(); }
  // Why this call is not run again, or null.
  refusal(name, args) {
    const seen = this.failures.get(callKey(name, args));
    if (!seen || seen.count < REFUSE_AFTER || this.now() - seen.at >= RETRY_MS) return null;
    return `managed-repeated-failure: this exact ${name} call failed the same way ${seen.count} times and nothing changed in between, so it was not run again. Read the last error, then change the code, the command or its setup first. If you need something only the member has, ask with ask_user.`;
  }
  // A note for the agent when a call failed as it did before, else ''.
  failed(name, args, text) {
    const key = callKey(name, args), words = sameWords(text), seen = this.failures.get(key);
    const count = seen?.words === words ? seen.count + 1 : 1;
    this.failures.set(key, { words, count, at: this.now() });
    return count >= REMIND_AFTER ? `\n[Harness] This exact ${name} call has now failed the same way ${count} times. Do not repeat it: find the cause in the error above and try a different way.` : '';
  }
  // Something that can change the outcome worked: earlier failures may pass now.
  worked(name, args) {
    if (['write', 'edit'].includes(name) || /^(?:run_|start_|stop_)/.test(name) || name === 'bash' && !isReadOnlyCommand(args?.command)) this.failures.clear();
    else this.failures.delete(callKey(name, args));
  }
}

// `holder` keeps the guard: the main agent's run (a new round starts afresh),
// or a helper's own session.
export function guardLoops(owner, tools, holder = () => owner.run) {
  return tools.map(tool => SKIPPED.has(tool.name) ? tool : { ...tool, execute: async (...call) => {
    const at = holder(), guard = at ? (at.loopGuard ??= new LoopGuard()) : null, args = call[1] ?? {};
    if (!guard) return tool.execute(...call);
    const refusal = alwaysBypass(owner) ? null : guard.refusal(tool.name, args);
    if (refusal) throw Error(refusal);
    let result;
    try { result = await tool.execute(...call); }
    catch (error) {
      const text = String(error?.message ?? error);
      if (STOPPED.test(text) || call[2]?.aborted) throw error;
      const note = guard.failed(tool.name, args, text);
      if (note && error instanceof Error) error.message += note;
      throw error;
    }
    if (!result?.isError) { guard.worked(tool.name, args); return result; }
    const note = guard.failed(tool.name, args, textOf(result));
    return note ? { ...result, content: [...(result.content ?? []), { type: 'text', text: note }] } : result;
  } });
}
