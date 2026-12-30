import { useEffect, useMemo, useRef, useState } from "react";
import Skeleton from "@mui/material/Skeleton";

import type { ApprovalRequest } from "../../contracts/generated/approval-v1.ts";
import type { PiagentWebUICanonicalSnapshotV1 } from "../../contracts/generated/snapshot-v1.ts";
import { decideApproval, readApproval, readSessionApproval } from "./api.ts";
import { approvalConsequenceText, approvalKindText, approvalReasonText, approvalScopeText } from "./approval-text.ts";
import { inTerminal } from "./dashboard-shortcuts.ts";
import { modifierKey } from "./StatusBar.tsx";
import { label } from "./view-model.ts";
import { createApprovalDecision, sessionGrantable, type ApprovalAnswer } from "./approval-command.ts";
import { localize, useUiPreferences, type UiLocale } from "./ui-preferences.tsx";

type Props = { snapshot: PiagentWebUICanonicalSnapshotV1; refreshSnapshot?: () => Promise<PiagentWebUICanonicalSnapshotV1 | undefined> };
type ListProps = { approvalRefs: string[]; sessionRef?: string; refreshSnapshot?: () => Promise<unknown> };
export type LoadState = { request?: ApprovalRequest; error?: string; deciding?: ApprovalAnswer };

export function ApprovalCard({ state, setState, refreshSnapshot, locale, asker, shortcuts = false }: { state: LoadState; setState(value: LoadState): void;
  refreshSnapshot?: () => Promise<unknown>; locale: UiLocale; asker?: string; shortcuts?: boolean }) {
  const request = state.request, card = useRef<HTMLElement | null>(null);
  const answer = useRef<(value: ApprovalAnswer) => void>(() => undefined);
  useApprovalKeys(card, shortcuts && Boolean(request) && !state.deciding, request?.action.riskClass, (value) => answer.current(value));
  if (!request) return state.error ? <article className="approval-card"><p>{state.error}</p></article>
    : <article className="approval-card load-late" role="status" aria-label={localize(locale, "Đang tải yêu cầu phê duyệt", "Loading approval request")}>
      <Skeleton width="34%" /><Skeleton width="72%" /><Skeleton variant="rounded" height={64} sx={{ mt: 1 }} /></article>;
  const action = request.action, remaining = Math.max(0, Math.ceil((Date.parse(request.expiresAt) - Date.now()) / 1000));
  const submit = async (answer: ApprovalAnswer) => {
    setState({ request, deciding: answer });
    try { await decideApproval(createApprovalDecision(request, answer)); await refreshSnapshot?.(); }
    catch { setState({ request, error: localize(locale, "Yêu cầu đã hết hạn, thay đổi hoặc được trả lời ở terminal. Hãy tải trạng thái mới.", "The request expired, changed, or was answered in the terminal. Refresh status.") }); }
  };
  answer.current = (value) => void submit(value);
  const keys = (label: string) => shortcuts && <kbd aria-hidden="true">{label}</kbd>, mod = modifierKey();
  return <article ref={card} className={`approval-card risk-${action.riskClass}`} aria-labelledby={`approval-${request.approvalRef}`}>
    <header><h2 id={`approval-${request.approvalRef}`}>{action.toolName}</h2>
      <span className="approval-asker">{asker ? localize(locale, `${asker} cần bạn duyệt`, `${asker} needs your approval`) : localize(locale, "Cần phê duyệt", "Approval required")}</span>
      <span className="approval-risk">{localize(locale, "Rủi ro", "Risk:")} {label(action.riskClass, locale).toLowerCase()}</span></header>
    {action.commandPreview && <pre className="approval-preview"><code>{action.commandPreview}</code></pre>}
    {!action.commandPreview && action.parameterPreview && action.parameterPreview !== "No additional parameters" && <p className="approval-preview">{action.parameterPreview}</p>}
    <p className="approval-reason">{approvalReasonText(action.reason, locale)}</p>
    {action.targetPaths.length > 0 && <p className="approval-targets"><span>{localize(locale, "Đích tác động", "Targets")}</span> {action.targetPaths.map((item) => <code key={item}>{item === "." ? localize(locale, "Cả thư mục project", "The whole project folder") : item}</code>)}</p>}
    <details className="approval-more"><summary>{localize(locale, "Chi tiết", "Details")}<span> · {localize(locale, `hết hạn sau ${remaining}s`, `expires in ${remaining}s`)}</span></summary><dl className="approval-facts">
      <div><dt>{localize(locale, "Hành động", "Action")}</dt><dd>{approvalKindText(action, locale)}</dd></div><div><dt>{localize(locale, "Phạm vi", "Scope")}</dt><dd>{approvalScopeText(action, locale)}</dd></div>
      <div><dt>{localize(locale, "Thư mục", "Directory")}</dt><dd>{action.cwdDisplay ?? localize(locale, "Đã ẩn", "Hidden")}</dd></div>
      <div><dt>{localize(locale, "Nếu cho phép:", "If allowed:")}</dt><dd>{approvalConsequenceText(action.consequences.allow, locale)}</dd></div><div><dt>{localize(locale, "Nếu từ chối:", "If denied:")}</dt><dd>{approvalConsequenceText(action.consequences.deny, locale)}</dd></div>
    </dl></details>
    {state.error && <p className="form-error" role="alert">{state.error}</p>}
    <footer><button type="button" className="secondary-action" disabled={Boolean(state.deciding)} title={localize(locale, "Từ chối và kết thúc lượt này, agent không thử lại", "Deny and end this turn so the agent does not retry")} onClick={() => void submit("stop")}>{localize(locale, "Từ chối và dừng", "Deny and stop")}</button>
      <button type="button" className="secondary-action" disabled={Boolean(state.deciding)} onClick={() => void submit("deny")}>{localize(locale, "Từ chối", "Deny")}{keys(`${mod} ⌫`)}</button>
      {sessionGrantable(request) && <button type="button" className="secondary-action grant-session" disabled={Boolean(state.deciding)} title={localize(locale, "Lệnh giống hệt sẽ chạy không hỏi lại cho tới hết session", "The same exact command runs without asking until the session ends")} onClick={() => void submit("session")}>{localize(locale, "Cho cả session", "Allow for session")}</button>}
      <button type="button" className="approve-action" data-approve disabled={Boolean(state.deciding)} onClick={() => void submit("allow")}>
        {state.deciding === "allow" || state.deciding === "session" ? localize(locale, "Đang kiểm tra lại…", "Rechecking…") : localize(locale, "Cho phép đúng 1 lần", "Allow once")}{allowedByKey(action.riskClass) && keys(`${mod} ↵`)}</button></footer>
  </article>;
}

// A risky command is allowed with the button only.
const allowedByKey = (risk: ApprovalRequest["action"]["riskClass"] | undefined) => risk === "low" || risk === "medium";
const KEYS_AFTER_MS = 800;

// ⌘Enter allows once and ⌘Backspace denies. The keys work only on a card the
// member can see (nothing drawn over its button), a moment after it came up,
// and never while there is text in the field being typed in.
function useApprovalKeys(card: { current: HTMLElement | null }, active: boolean, risk: ApprovalRequest["action"]["riskClass"] | undefined, answer: (value: ApprovalAnswer) => void) {
  const latest = useRef(answer); latest.current = answer;
  useEffect(() => {
    if (!active) return;
    const since = Date.now();
    const listener = (event: KeyboardEvent) => {
      if (!event.isTrusted || event.repeat || event.isComposing || event.shiftKey || event.altKey || !(event.metaKey || event.ctrlKey)) return;
      const value = event.key === "Enter" && allowedByKey(risk) ? "allow" : event.key === "Backspace" ? "deny" : null;
      if (!value || Date.now() - since < KEYS_AFTER_MS || typing(event.target)) return;
      const button = card.current?.querySelector("[data-approve]")?.getBoundingClientRect();
      const top = button && document.elementFromPoint(button.left + button.width / 2, button.top + button.height / 2);
      if (!top || !card.current?.contains(top)) return;
      event.preventDefault(); latest.current(value);
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [active, risk, card]);
}

function typing(target: EventTarget | null): boolean {
  if (inTerminal(target)) return true;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return target.value.trim() !== "";
  return target instanceof HTMLElement && target.isContentEditable;
}

// The approval requests behind `refs`, each read once and kept with what the
// member is doing with it.
export function useApprovalRequests(refs: string[], sessionRef: string | undefined, locale: UiLocale) {
  const stableRefs = useMemo(() => refs, [refs.join("\0")]);
  const [states, setStates] = useState<Record<string, LoadState>>({});
  useEffect(() => {
    const controller = new AbortController();
    for (const approvalRef of stableRefs) void (sessionRef
      ? readSessionApproval(sessionRef, approvalRef, controller.signal)
      : readApproval(approvalRef, controller.signal)).then(
      (request) => setStates((current) => ({ ...current, [approvalRef]: { request } })),
      () => setStates((current) => ({ ...current, [approvalRef]: { error: localize(locale, "Không thể tải yêu cầu phê duyệt hiện tại.", "Unable to load the current approval request.") } }))
    );
    return () => controller.abort();
  }, [locale, sessionRef, stableRefs]);
  const set = (approvalRef: string, value: LoadState) => setStates((current) => ({ ...current, [approvalRef]: value }));
  return { refs: stableRefs, states, set };
}

export function ApprovalRequestList({ approvalRefs: refs, sessionRef, refreshSnapshot }: ListProps) {
  const { locale } = useUiPreferences();
  const { refs: stableRefs, states, set } = useApprovalRequests(refs, sessionRef, locale);
  if (stableRefs.length === 0) return null;
  return <section className="approval-stack" aria-label={localize(locale, "Yêu cầu phê duyệt đang chờ", "Pending approval requests")} aria-live="polite">
    {stableRefs.map((approvalRef) => <ApprovalCard key={approvalRef} state={states[approvalRef] ?? {}}
      setState={(value) => set(approvalRef, value)} refreshSnapshot={refreshSnapshot} locale={locale} />)}
  </section>;
}

export function ApprovalPanel({ snapshot, refreshSnapshot }: Props) {
  const refs = useMemo(() => snapshot.approvals.pending.map((item) => item.approvalRef), [snapshot.approvals.pending]);
  return <ApprovalRequestList approvalRefs={refs} refreshSnapshot={refreshSnapshot} />;
}
