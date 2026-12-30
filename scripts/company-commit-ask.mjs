// /commit-ask: in Always bypass, a member who wants to be asked before a
// commit, a push and a merge turns that on for this conversation; it is off by
// default (owner, 2026-12-30). The other modes never read the switch
// (managed/permission.mjs).
import { effectivePermission } from '../packages/piagent-core/managed/permission.mjs';

export const COMMIT_ASK_TEXT = {
  on: 'Always bypass hỏi trước mỗi commit, push và merge trong cuộc trò chuyện này. Tắt: /commit-ask off.',
  off: 'Always bypass commit, push và merge không hỏi (mặc định). Muốn được hỏi trước: /commit-ask on.',
  other: 'Chỉ áp dụng khi cuộc trò chuyện ở Always bypass (/bypass always). Các quyền khác vẫn hỏi như cũ.',
};

// What the member reads after the command: the switch, and whether it applies now.
export function commitAskNotice(owner) {
  const text = owner?.commitAsk === true ? COMMIT_ASK_TEXT.on : COMMIT_ASK_TEXT.off;
  return effectivePermission(owner) === 'always-bypass' ? text : `${text} ${COMMIT_ASK_TEXT.other}`;
}

export function registerCommitAskCommand(pi, { managed, completions, refresh }) {
  pi.registerCommand('commit-ask', {
    description: 'Always bypass: on để được hỏi trước mỗi commit, push và merge trong cuộc trò chuyện này, off để không hỏi (mặc định), status để xem',
    getArgumentCompletions: completions(['on', 'off', 'status']),
    handler: async (args, ctx) => {
      const owner = managed();
      if (typeof owner?.session?.managedSetCommitAsk !== 'function') { ctx.ui.notify('Cuộc trò chuyện này chưa sẵn sàng.', 'error'); return; }
      const arg = args.trim().toLowerCase();
      if (!['', 'on', 'off', 'status'].includes(arg)) { ctx.ui.notify('Cách dùng: /commit-ask on|off|status', 'warning'); return; }
      if (arg === 'on' || arg === 'off') owner.session.managedSetCommitAsk(arg === 'on');
      else if (arg === '') owner.session.managedSetCommitAsk(owner.commitAsk !== true);
      refresh(ctx);
      ctx.ui.notify(commitAskNotice(owner), 'info');
    } });
}
