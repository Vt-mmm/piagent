import { WorkspaceSidebarTabs, type WorkspaceSidebarMode } from "./WorkspaceSidebarTabs.tsx";
import { BrandMark } from "./BrandMark.tsx";
import { WorkspaceNavigationProvider } from "./workspace-navigation.tsx";
import { SessionEditorLayout } from "./SessionEditorLayout.tsx";
import { ProjectWarning } from "./ProjectWarning.tsx";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import AddRounded from "@mui/icons-material/AddRounded";
import AttachFileRounded from "@mui/icons-material/AttachFileRounded";
import CancelRounded from "@mui/icons-material/CancelRounded";
import DifferenceRounded from "@mui/icons-material/DifferenceRounded";
import MenuRounded from "@mui/icons-material/MenuRounded";
import RefreshRounded from "@mui/icons-material/RefreshRounded";
import ArrowUpwardRounded from "@mui/icons-material/ArrowUpwardRounded";
import ViewSidebarOutlined from "@mui/icons-material/ViewSidebarOutlined";
import StopCircleRounded from "@mui/icons-material/StopCircleRounded";
import AppBar from "@mui/material/AppBar";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Avatar from "@mui/material/Avatar";
import Chip from "@mui/material/Chip";
import Dialog from "@mui/material/Dialog";
import Drawer from "@mui/material/Drawer";
import IconButton from "@mui/material/IconButton";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Toolbar from "@mui/material/Toolbar";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import useMediaQuery from "@mui/material/useMediaQuery";
import { useTheme } from "@mui/material/styles";

import type { PiagentWebUICanonicalSnapshotV1 } from "../../contracts/generated/snapshot-v1.ts";
import type { Catalog, SessionRow } from "../../contracts/generated/session-catalog-v1.ts";
import type { PermissionMode, Receipt, Workflow } from "../../contracts/generated/session-command-v1.ts";
import type { PiagentGatewayCapabilityHandshakeV1 } from "../../contracts/generated/gateway-capabilities-v1.ts";
import { readSessionConnections, readSessionCreationOptions, type SessionCreationOptions, readSessionInspectionSnapshot, stageSessionAttachment,
  type SessionConnections } from "./api.ts";
import type { Attachment } from "../../contracts/generated/attachment-v1.ts";
import { ImageThumb } from "./AttachmentImage.tsx";
import { acceptAttribute, attachmentDetail, attachmentHint, discardAttachment, dragCarriesFiles, MAX_ATTACHMENTS,
  stageFiles } from "./attachment-intake.ts";
import { stagedPreviewUrl } from "./image-preview-cache.ts";
import { CompanyReconnect, createFailureText } from "./CompanyReconnect.tsx";
import { NewSessionPage } from "./NewSessionPage.tsx";
import { useComposerSuggestions } from "./ComposerSuggestions.tsx";
import { appendToComposer, COMPOSER_APPENDED, NEW_CHAT_DRAFT, readComposerMemory, readDraft, writeComposerMemory, writeDraft } from "./composer-drafts.ts";
import { SessionComposerControls } from "./SessionComposerControls.tsx";
import { ActionConfirmationDialog } from "./ActionConfirmationDialog.tsx";
import { conversationCommands, matchConversationCommand, type CommandNotice, type CommandResult, type ConversationCommandContext } from "./conversation-commands.ts";
import { SessionExpired, useSessionLost } from "./SessionExpired.tsx";
import { UpdatePrompt } from "./UpdatePrompt.tsx";
import { SessionTranscript } from "./SessionTranscript.tsx";
import { SessionSidebar, type SessionMenuAction, type ProjectGroup } from "./SessionSidebar.tsx";
import { useAttention } from "./AttentionToasts.tsx";
import { sessionNeed } from "./attention-view-model.ts";
import { ChangesPanel } from "./ChangesPanel.tsx";
import type { SessionWorkspaceId } from "./SessionAgentWorkspace.tsx";
import type { SettingsSection } from "./SettingsNavigation.tsx";
import { LoadingBlock } from "./LoadingBlock.tsx";
import { RunClock } from "./RunClock.tsx";
import { neighbourSession, nextWaiting, sessionActivity, sessionSections } from "./session-order.ts";
import { AsyncSurface } from "./AsyncSurface.tsx";
// Settings and the Agent Inspector (source review, documents) load when first
// opened, so the first paint of a conversation carries neither.
const DashboardPalette = lazy(() => import("./DashboardPalette.tsx"));
const SettingsPage = lazy(() => import("./SettingsPage.tsx").then((module) => ({ default: module.SettingsPage })));
const SessionInspectorDrawer = lazy(() => import("./SessionInspectorDrawer.tsx").then((module) => ({ default: module.SessionInspectorDrawer })));
import { StatusBar, STATUS_BAR_HEIGHT } from "./StatusBar.tsx";
import { BranchSwitcher } from "./BranchSwitcher.tsx";
import { useDashboardShortcuts } from "./dashboard-shortcuts.ts";
import { updateInProgress, useUpdates } from "./update-state.tsx";
import type { ConnectionState } from "./use-inspection.ts";
import { helperActivities, type LiveConversation, type TerminalOperationActivity } from "./live-state-view-model.ts";
import { companyFailureCopy } from "./company-failure.tsx";
import type { SessionSendResult } from "./use-session-hub.ts";
import { launchProjectRef } from "./bootstrap.ts";
import { localize, useUiPreferences, type UiLocale } from "./ui-preferences.tsx";
import { LatestRequestWins } from "./latest-request.ts";
import { SEND_ADMISSION_WINDOW_MS } from "./session-hub-contract.ts";
import { sendsOnEnter } from "./enter-key.ts";

const SIDEBAR_WIDTH = 272, HEADER_HEIGHT = 52;
const PANEL_WIDTH = 320;
const INSPECTOR_WIDTH = "min(44vw, 860px)";
const PANEL_KEY = "piagent-webui-workspace-panel";
type HubView = "chat" | "new";

// What the agent is doing now, from live Gateway state first: the catalog row
// can lag a finished turn by a refresh.
function WorkStatus({ session, live, locale, inline = false }: { session: SessionRow; live?: LiveConversation; locale: UiLocale; inline?: boolean }) {
  const activity = sessionActivity(session, live);
  const [text, color] = activity === "running" ? [localize(locale, "Đang chạy", "Running"), "primary"] as const
    : activity === "elsewhere" ? [localize(locale, "Đang chạy ở nơi khác", "Running elsewhere"), "info"] as const
    : activity === "attention" ? (sessionNeed(session, live) === "question" ? [localize(locale, "Cần bạn trả lời", "Needs your answer"), "warning"] as const
      : [localize(locale, "Cần duyệt", "Needs approval"), "warning"] as const)
      : activity === "recovery" ? [localize(locale, "Cần khôi phục", "Recovery needed"), "error"] as const
        : activity === "failed" ? [localize(locale, "Lượt cuối lỗi", "Last turn failed"), "error"] as const
          : [localize(locale, "Sẵn sàng", "Ready"), "default"] as const;
  const dot = color === "default" ? "text.disabled" : color === "info" ? "info.main" : `${color}.main`;
  const clock = activity === "running" && <RunClock startedAt={live?.startedAt} />;
  // On a phone the line under the title says it, and only when there is something to say.
  if (inline) return activity === "idle" ? null : <Box component="span" sx={{ display: { xs: "inline-flex", sm: "none" }, alignItems: "center", gap: .6, flexShrink: 0, color: dot, fontWeight: 600 }}>
    <Box component="span" aria-hidden="true" sx={{ width: 6, height: 6, borderRadius: "50%", bgcolor: dot }} />{text}{clock}</Box>;
  return <Box role="status" sx={{ display: "inline-flex", alignItems: "center", gap: .75, height: 28, px: 1.1, borderRadius: 999, whiteSpace: "nowrap",
    fontSize: 12.5, fontWeight: 550, color: color === "default" ? "text.secondary" : dot, bgcolor: "action.hover" }}>
    <Box component="span" aria-hidden="true" sx={{ width: 7, height: 7, borderRadius: "50%", bgcolor: dot,
      }} />{text}{clock}</Box>;
}

type KeptComposer = { attachments: Attachment[]; messageRequestId: string; sendUnconfirmed: boolean };

function Conversation({ session, snapshot, options, locale, live, canSend, canCompose, canRestart, canSetModel, canSetThinking, send, abort, restart, onInspector, commandActions }: { session: SessionRow;
  snapshot?: PiagentWebUICanonicalSnapshotV1; options?: SessionCreationOptions; locale: UiLocale; live?: LiveConversation; canSend: boolean; canCompose: boolean; canSetModel?: boolean; canSetThinking?: boolean;
  commandActions: Omit<ConversationCommandContext["actions"], "stop">;
  send(message: string, attachment?: { messageRequestId: string; attachmentRefs: string[]; attachments?: Attachment[]; workflow?: Workflow }): Promise<SessionSendResult>;
  abort(): Promise<unknown>; restart(): Promise<unknown>; canRestart: boolean; onInspector(value: SessionWorkspaceId): void }) {
  // One composer per conversation (the hub keys it by session): what was typed,
  // staged files and a send still being confirmed come back with it.
  const sessionRef = session.sessionRef, kept = readComposerMemory<KeptComposer>(sessionRef);
  const [draft, setDraftText] = useState(() => readDraft(sessionRef)), [submitting, setSubmitting] = useState(false), [connections, setConnections] = useState<SessionConnections>();
  const setDraft = (value: string) => { setDraftText(value); writeDraft(sessionRef, value); };
  // The Terminal's / commands, run here through the buttons' session commands (conversation-commands.ts).
  const company = session.modelLabel === "agent-watch-auto", running = Boolean(live && !live.complete);
  const commands = conversationCommands({ locale, company, running, pinned: session.pinned, bypass: session.managedBypass === true, fast: session.managedFast === "on" || session.managedFast === "off" ? session.managedFast : null,
    thinkingLevels: session.managedThinkingLevels ?? (company ? [] : ["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
    loadModels: () => readSessionCreationOptions().then((options) => options.models.map((model) => ({ modelRef: model.modelRef, label: model.displayName }))),
    actions: { ...commandActions, stop: abort } });
  const builtIns = commands.map((command) => ({ kind: "command" as const, name: command.name, argumentHint: command.argumentHint, origin: "piagent" as const,
    scope: "project" as const, description: command.description }));
  const [commandNotice, setCommandNotice] = useState<CommandNotice | null>(null);
  const [pendingCommand, setPendingCommand] = useState<Extract<CommandResult, { confirm: unknown }>["confirm"] | null>(null);
  // Esc stops a running turn (the composer is locked meanwhile); ⌘/ opens the / commands.
  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || pendingCommand) return;
      if (event.key === "Escape" && running && !event.metaKey && !event.ctrlKey) { event.preventDefault(); void abort(); }
      else if (event.key === "/" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && canSend) {
        event.preventDefault(); setDraft("/"); requestAnimationFrame(() => { const input = mentions.inputRef.current; input?.focus(); input?.setSelectionRange(1, 1); });
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  });
  const mentions = useComposerSuggestions({ projectRef: session.projectRef, value: draft, locale, builtIns, onChange: (value) => { setDraft(value); setSendNotice(null); } });
  // Line comments from the Source review land in this draft (appendToComposer).
  useEffect(() => {
    const appended = (event: Event) => { if ((event as CustomEvent<string>).detail !== sessionRef) return; setDraftText(readDraft(sessionRef));
      requestAnimationFrame(() => mentions.inputRef.current?.focus()); };
    window.addEventListener(COMPOSER_APPENDED, appended); return () => window.removeEventListener(COMPOSER_APPENDED, appended);
  }, [sessionRef]);
  const [attachments, setAttachments] = useState<Attachment[]>(() => kept?.attachments ?? []);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [messageRequestId, setMessageRequestId] = useState(() => kept?.messageRequestId ?? `message-request.${crypto.randomUUID()}`);
  const [uploading, setUploading] = useState(false), [attachError, setAttachError] = useState<string | null>(null);
  const [sendNotice, setSendNotice] = useState<{ tone: "warning" | "error"; text: string } | null>(null);
  const [sendUnconfirmed, setSendUnconfirmed] = useState(() => kept?.sendUnconfirmed ?? false);
  useEffect(() => { writeComposerMemory<KeptComposer>(sessionRef, attachments.length || sendUnconfirmed
    ? { attachments, messageRequestId, sendUnconfirmed } : null); }, [sessionRef, attachments, messageRequestId, sendUnconfirmed]);
  // An unconfirmed send that no Gateway took within its window has expired and
  // can no longer run: the draft stays and the member may send it again.
  useEffect(() => {
    if (!sendUnconfirmed) return;
    const timer = window.setTimeout(() => {
      setSendUnconfirmed(false);
      setSendNotice({ tone: "error", text: localize(locale,
        "Tin nhắn chưa được gửi: phiên chưa nhận nó trong 2 phút nên nó sẽ không chạy nữa. Nội dung vẫn còn; bấm Gửi để thử lại.",
        "The message was not sent: the session did not take it within 2 minutes, so it will not run. Your message is kept; send it again.") });
    }, SEND_ADMISSION_WINDOW_MS + 15_000);
    return () => window.clearTimeout(timer);
  }, [sendUnconfirmed, locale]);
  const [restartingRuntime, setRestartingRuntime] = useState(false), [restartError, setRestartError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false), [transcriptLoad, setTranscriptLoad] = useState(0);
  // dragenter and dragleave fire again for every child the pointer crosses, so a
  // boolean set on leave clears the highlight while the file is still over the
  // composer. Counting entries against leaves tracks the region as a whole.
  const dragDepth = useRef(0);

  // A file dropped anywhere the composer does not cover is navigated to by the
  // browser, which replaces the running session with the file.
  useEffect(() => {
    const block = (event: DragEvent) => { if (dragCarriesFiles(event.dataTransfer)) event.preventDefault(); };
    window.addEventListener("dragover", block); window.addEventListener("drop", block);
    return () => { window.removeEventListener("dragover", block); window.removeEventListener("drop", block); };
  }, []);

  const attachmentsCapability = snapshot?.capabilities.capabilities.attachments;
  const allowedMimeTypes = useMemo(() => new Set<string>(attachmentsCapability?.status === "available" ? attachmentsCapability.mimeTypes : []),
    [attachmentsCapability]);
  const acceptTypes = useMemo(() => acceptAttribute(allowedMimeTypes), [allowedMimeTypes]);
  const canAttach = Boolean(snapshot) && attachmentsCapability?.status === "available" && canSend && !submitting && !sendUnconfirmed && !uploading
    && attachments.length < MAX_ATTACHMENTS;

  const takeFiles = async (files: FileList | null) => {
    if (!files?.length || !snapshot || attachmentsCapability?.status !== "available" || uploading) return;
    setUploading(true); setAttachError(null);
    try {
      const outcome = await stageFiles({ files, snapshot, messageRequestId, existing: attachments, allowed: allowedMimeTypes, locale,
        stage: (command) => stageSessionAttachment(session.sessionRef, command) });
      setAttachments(outcome.attachments); setAttachError(outcome.status);
    } catch { setAttachError(localize(locale, "Không thể đính kèm; file không được gửi vào Pi.", "Unable to attach the file; it was not sent to Pi.")); }
    finally { setUploading(false); }
  };
  const removeAttachment = async (attachmentRef: string) => {
    if (!snapshot || submitting || uploading) return;
    setUploading(true); setAttachError(null);
    try {
      const outcome = await discardAttachment({ snapshot, messageRequestId, attachmentRef, locale,
        stage: (command) => stageSessionAttachment(session.sessionRef, command) });
      if (outcome.discarded) setAttachments((current) => current.filter((entry) => entry.attachmentRef !== attachmentRef));
      else setAttachError(outcome.status);
    } catch { setAttachError(localize(locale, "Không thể bỏ file; trạng thái session có thể đã thay đổi.", "Unable to remove the file; session state may have changed.")); }
    finally { setUploading(false); }
  };
  useEffect(() => {
    const controller = new AbortController(); setConnections(undefined);
    void readSessionConnections(session.sessionRef, controller.signal).then(setConnections).catch(() => undefined);
    return () => controller.abort();
  }, [session.sessionRef, session.sessionRevision]);
  // `submitting` reaches the next render only: a second Enter in between is
  // held off by this ref, so one message is never sent twice.
  const sendingNow = useRef(false);
  const submit = async () => {
    const message = draft; if (!message.trim() || submitting || sendUnconfirmed || sendingNow.current) return;
    const matched = attachments.length === 0 ? matchConversationCommand(message, commands) : null;
    if (matched) {
      setSendNotice(null); setCommandNotice(null);
      const result = await matched.command.run(matched.argument);
      if ("confirm" in result) { setPendingCommand(result.confirm); setDraft(""); return; }
      if (!("send" in result)) { setCommandNotice(result); if (result.tone !== "warning") setDraft(""); return; }
    }
    sendingNow.current = true; setSubmitting(true); setSendNotice(null);
    const staged = attachments.map((item) => item.attachmentRef);
    try {
      const result = await send(message, staged.length > 0
        ? { messageRequestId, attachmentRefs: staged, attachments } : undefined);
      if (result.state === "unconfirmed") {
        // Also when the member has opened another conversation meanwhile.
        writeComposerMemory<KeptComposer>(sessionRef, { attachments, messageRequestId, sendUnconfirmed: true });
        setSendUnconfirmed(true);
        setSendNotice({ tone: "warning", text: localize(locale,
          "Piagent đang xác nhận lần gửi này. Nội dung và file vẫn được giữ; đừng gửi lại để tránh chạy trùng.",
          "Piagent is confirming this send. Your message and files remain preserved; do not resend, to avoid a duplicate run.") });
        return;
      }
      // Refs are one-shot: the dispatch consumed them, so the next message starts
      // from a fresh request id rather than reusing refs that no longer exist.
      setDraft(""); setAttachments([]); setAttachError(null); setMessageRequestId(`message-request.${crypto.randomUUID()}`);
      writeComposerMemory(sessionRef, null);
    } catch {
      // A thrown send is a deterministic pre-admission rejection. Transport or
      // effect uncertainty resolves through the non-error branch above so the
      // UI never describes an already-running operation as failed.
      setSendNotice({ tone: "error", text: localize(locale,
        "Tin nhắn chưa được gửi. Nội dung và file vẫn được giữ; có thể thử lại khi session sẵn sàng.",
        "The message was not sent. Your message and files are preserved; retry when the session is ready.") });
    }
    finally { sendingNow.current = false; setSubmitting(false); }
  };
  // A message written while the turn runs waits for its end. A turn that failed
  // or was stopped changes what the member would say: the draft stays for them.
  const [queued, setQueued] = useState(false);
  useEffect(() => {
    if (!queued || !canSend) return;
    setQueued(false);
    if (live?.error || (live?.settlement && live.settlement !== "completed")) setSendNotice({ tone: "warning", text: localize(locale,
      "Lượt vừa rồi không xong nên tin chưa gửi. Nội dung vẫn còn; Enter để gửi.", "The last turn did not finish, so your message was not sent. It is kept; press Enter to send.") });
    else void submit();
  }, [queued, canSend]);
  useEffect(() => {
    if (!sendUnconfirmed || live?.messageRequestId !== messageRequestId || live.delivery !== "admitted") return;
    setDraft(""); setAttachments([]); setAttachError(null); setSendNotice(null); setSendUnconfirmed(false);
    setMessageRequestId(`message-request.${crypto.randomUUID()}`);
  }, [live?.delivery, live?.messageRequestId, messageRequestId, sendUnconfirmed]);
  // One click to pick a stopped task up again, in the same conversation.
  const continueTask = async () => {
    if (submitting || sendUnconfirmed) return;
    setSubmitting(true); setSendNotice(null);
    try { await send(localize(locale, "tiếp tục", "continue")); }
    catch { setSendNotice({ tone: "error", text: localize(locale, "Chưa gửi được. Thử lại khi session sẵn sàng.", "Not sent. Retry when the session is ready.") }); }
    finally { setSubmitting(false); }
  };
  const refreshConnections = async (value?: SessionConnections) => {
    if (value) { setConnections(value); return; }
    setConnections(await readSessionConnections(session.sessionRef).catch(() => connections));
  };
  const restartRuntime = async () => {
    if (restartingRuntime) return;
    setRestartingRuntime(true); setRestartError(null);
    try { await restart(); }
    // The recovery alert remains actionable; a company runtime that did not
    // open says why (its kind), the catalog refresh carries the rest.
    catch (error) { setRestartError(error instanceof Error ? error.message : null); }
    finally { setRestartingRuntime(false); }
  };
  // "stale": another process still appears to hold this conversation.
  const recovery = live?.runtimeRecovery ?? (session.state === "recovery-required" ? "stale" as const : null);
  return <Box sx={{ minHeight: `calc(100vh - ${HEADER_HEIGHT + 36}px - var(--piagent-status-bar, 0px))`, display: "flex", flexDirection: "column" }}>
    <Box sx={{ flex: 1, width: "100%", maxWidth: 860, mx: "auto", px: { xs: 2, sm: 4 }, py: { xs: 3, md: 4 },
      display: "flex", flexDirection: "column", justifyContent: "flex-end" }}>
      {!canSend && session.modelLabel === "agent-watch-auto" && <CompanyReconnect key={session.sessionRef} locale={locale} onConnected={() => setTranscriptLoad((value) => value + 1)} />}
      <Box sx={{ width: "100%" }}><SessionTranscript key={session.sessionRef} reload={transcriptLoad} sessionRef={session.sessionRef} sessionRevision={session.sessionRevision}
        live={live} helpers={session.managedHelpers ?? undefined} approvals={snapshot?.approvals} plan={session.managedPlan} locale={locale} onOpenActivity={() => onInspector("activity")}
        onContinue={canSend && !submitting && !sendUnconfirmed && session.liveState !== "running" && (!live || live.complete) ? () => void continueTask() : undefined} /></Box>
    </Box>
    <Box sx={{ position: "sticky", bottom: "var(--piagent-status-bar, 0px)", px: { xs: 1.5, sm: 2.5 }, pb: 2.5,
      bgcolor: "background.default" }}>
      <ProjectWarning session={session} locale={locale} />
      {session.state === "terminal-owned" && <Alert severity="info" role="status" sx={{ maxWidth: 820, mx: "auto", mb: 1 }}>
        {localize(locale, "Cuộc trò chuyện này đang chạy trong Terminal hoặc một tiến trình Piagent khác. Trang này tự cập nhật để bạn theo dõi; gửi tin nhắn khi nó chạy xong.",
          "This conversation is running in Terminal or another Piagent process. This page follows it; send a message when it has finished.")}</Alert>}
      {recovery && <Alert severity={recovery === "recovered" ? "success" : recovery === "failed" ? "error" : "warning"}
        action={(recovery === "failed" || recovery === "required" || recovery === "stale") && canRestart && session.liveState !== "running"
          ? <Button color="inherit" size="small" disabled={restartingRuntime} onClick={() => void restartRuntime()}>
            {restartingRuntime ? localize(locale, "Đang khởi động…", "Restarting…") : localize(locale, "Khởi động lại phiên", "Restart session")}
          </Button> : undefined}
        sx={{ maxWidth: 860, mx: "auto", mb: 1 }}>
        {recovery === "recovered"
          ? localize(locale, "Runtime mới đã được xác minh; lịch sử và context của session được giữ nguyên.", "The new runtime is verified; session history and context were preserved.")
          : recovery === "failed"
            ? restartError?.startsWith("company-") && companyFailureCopy(restartError, null, locale)
              ? `${companyFailureCopy(restartError, null, locale)!.title}: ${companyFailureCopy(restartError, null, locale)!.text}`
              : localize(locale, "Runtime đã đổi nhưng chưa khởi động lại được. Hãy dùng nút bên cạnh hoặc restart Dashboard.", "The runtime changed but could not restart. Use the action here or restart the Dashboard.")
            : recovery === "stale" && ["session-runtime-open-failed", "session-runtime-dispose-failed"].includes(session.reasonCode ?? "")
              ? localize(locale, "Runtime của phiên này chưa mở được (thường do key, Harness hoặc Agent Watch lúc đó). Bấm Khởi động lại phiên để thử lại, hoặc lưu trữ phiên; lịch sử được giữ nguyên.",
                "This session's runtime did not open (usually the key, the Harness or Agent Watch at the time). Restart the session to try again, or archive it; its history is kept.")
            : recovery === "stale"
              ? localize(locale, "Phiên này chưa được đóng đúng cách và có thể đang mở ở cửa sổ Terminal khác. Đóng cửa sổ đó (nếu có) rồi bấm Khởi động lại phiên để làm tiếp; lịch sử được giữ nguyên.",
                "This session was not closed cleanly and may still be open in a Terminal window. Close it (if any), then restart the session to go on; its history is kept.")
            : recovery === "restarting"
              ? localize(locale, "Runtime vừa được cập nhật. Piagent đang khởi động lại session an toàn sau lượt hiện tại.", "The runtime was updated. Piagent is safely restarting the session after the current turn.")
              : localize(locale, "Phát hiện runtime mới. Piagent sẽ giữ câu trả lời hiện tại rồi tự khởi động lại session.", "A new runtime was detected. Piagent will preserve the current response and restart the session automatically.")}
      </Alert>}
      <Box className="prompt-input" sx={{ position: "relative", maxWidth: 860, mx: "auto", px: 1.5, pt: 1.25, pb: 1,
        borderStyle: dragging ? "dashed" : undefined, borderColor: dragging ? "primary.main" : undefined }}
      onDragEnter={(event) => { if (dragCarriesFiles(event.dataTransfer)) { dragDepth.current += 1; setDragging(true); } }}
      onDragOver={(event) => { if (dragCarriesFiles(event.dataTransfer)) { event.preventDefault(); event.dataTransfer.dropEffect = canAttach ? "copy" : "none"; } }}
      onDragLeave={(event) => { if (dragCarriesFiles(event.dataTransfer)) { dragDepth.current -= 1; if (dragDepth.current <= 0) { dragDepth.current = 0; setDragging(false); } } }}
      onDrop={(event) => {
        if (!dragCarriesFiles(event.dataTransfer)) return;
        event.preventDefault(); dragDepth.current = 0; setDragging(false);
        if (canAttach) void takeFiles(event.dataTransfer.files);
      }}>
        {dragging && <Box role="status" sx={{ position: "absolute", inset: 0, zIndex: 3, display: "grid", alignContent: "center", justifyItems: "center",
          gap: .5, borderRadius: 1, bgcolor: "background.paper", opacity: .96, pointerEvents: "none", textAlign: "center" }}>
          <Typography sx={{ fontWeight: 650 }}>{canAttach ? localize(locale, "Thả tài liệu vào đây", "Drop documents here")
            : attachments.length >= MAX_ATTACHMENTS ? localize(locale, `Đã đủ ${MAX_ATTACHMENTS} file cho tin nhắn này`, `This message already holds ${MAX_ATTACHMENTS} files`)
              : localize(locale, "Chưa nhận file lúc này", "Files cannot be attached right now")}</Typography>
          {canAttach && <Typography variant="caption" color="text.secondary">
            {attachmentHint(locale)}</Typography>}
        </Box>}
        {attachments.length > 0 && <Stack direction="row" sx={{ flexWrap: "wrap", gap: .75, px: .5, pb: .75 }}
          aria-label={localize(locale, "File sẽ gửi cùng tin nhắn", "Files to send with the message")}>
          {attachments.map((item) => {
            const remove = submitting || sendUnconfirmed || uploading ? undefined : () => void removeAttachment(item.attachmentRef);
            const preview = item.kind === "image" ? stagedPreviewUrl(item.attachmentRef) : null;
            return preview ? <ImageThumb key={item.attachmentRef} url={preview} name={item.displayName} detail={attachmentDetail(item, locale)} locale={locale} onRemove={remove} />
              : <Chip key={item.attachmentRef} size="small" variant="outlined" color={item.kind === "document" ? "success" : "default"}
                label={`${item.displayName} · ${attachmentDetail(item, locale)}`} onDelete={remove}
                deleteIcon={<CancelRounded aria-label={`${localize(locale, "Bỏ", "Remove")} ${item.displayName}`} role="button" />} />;
          })}
        </Stack>}
        {commandNotice && <Alert severity={commandNotice.tone} onClose={() => setCommandNotice(null)} sx={{ mb: .75, whiteSpace: "pre-line" }}>{commandNotice.text}</Alert>}
        <TextField fullWidth multiline minRows={2} disabled={!canCompose || submitting || sendUnconfirmed} value={draft}
          inputRef={mentions.inputRef} {...mentions.inputProps}
          onChange={(event) => { setDraft(event.target.value); setSendNotice(null); setQueued(false); mentions.track(event); }}
          onKeyDown={(event) => { if (mentions.onKeyDown(event)) return; if (sendsOnEnter(event)) { event.preventDefault(); if (canSend) void submit(); else if (canCompose && draft.trim()) setQueued(true); } }}
          onPaste={(event) => {
            // Only a clipboard actually carrying files is intercepted, so pasting
            // text — including text copied out of a document — still types.
            if (!event.clipboardData?.files.length) return;
            event.preventDefault();
            if (canAttach) void takeFiles(event.clipboardData.files);
          }}
          placeholder={localize(locale, "Nhắn cho Piagent… (@ để chọn file, folder)", "Message Piagent… (@ for files and folders)")} variant="standard"
          slotProps={{ input: { disableUnderline: true }, htmlInput: mentions.htmlInput }} />
        {mentions.menu}
        <ActionConfirmationDialog open={pendingCommand !== null} title={pendingCommand?.title ?? ""} description={pendingCommand?.description ?? ""}
          confirmLabel={pendingCommand?.confirmLabel ?? ""} cancelLabel={localize(locale, "Huỷ", "Cancel")} onCancel={() => setPendingCommand(null)}
          onConfirm={() => { const command = pendingCommand; setPendingCommand(null); if (command) void command.run().then(setCommandNotice); }} />
        <Stack direction="row" sx={{ justifyContent: "space-between", alignItems: "flex-end", mt: .75, gap: 1 }}>
          <Stack direction="row" sx={{ minWidth: 0, alignItems: "center", gap: .5, flexWrap: "wrap" }}>
            {attachmentsCapability?.status === "available" && <Tooltip title={localize(locale,
              "Chọn file, hoặc kéo thả / dán thẳng vào khung chat", "Pick a file, or drag and drop / paste straight into the chat")}>
              <IconButton component="label" size="small" disabled={!canAttach}
                aria-label={`${localize(locale, "Đính kèm", "Attach")} (${attachments.length}/${MAX_ATTACHMENTS})`}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
                  event.preventDefault();
                  event.currentTarget.querySelector("input")?.click();
                }}>
                <AttachFileRounded fontSize="small" />
                <input type="file" multiple hidden disabled={!canAttach} accept={acceptTypes || undefined}
                  onChange={(event) => { void takeFiles(event.target.files); event.currentTarget.value = ""; }} />
              </IconButton>
            </Tooltip>}
            <Tooltip title={advancedOpen ? localize(locale, "Ẩn tùy chọn", "Hide options") : localize(locale, "Công cụ", "Tools")}>
              <IconButton size="small" aria-label={advancedOpen ? localize(locale, "Ẩn tùy chọn", "Hide options") : localize(locale, "Thêm tùy chọn", "More options")}
                aria-expanded={advancedOpen} aria-controls="piagent-message-options" onClick={() => setAdvancedOpen((value) => !value)}
                sx={{ bgcolor: advancedOpen ? "action.selected" : "transparent" }}>
                <AddRounded fontSize="small" sx={{ transition: "transform .16s ease", transform: advancedOpen ? "rotate(45deg)" : "none" }} />
              </IconButton>
            </Tooltip>
            <SessionComposerControls session={session} snapshot={snapshot} connections={connections} locale={locale} toolsOpen={advancedOpen}
              options={options} canSetModel={canSetModel} canSetThinking={canSetThinking} onSetModel={commandActions.setModel} onSetThinking={commandActions.setThinking}
              onOpenChanges={() => onInspector("source")} onConnectionsChanged={refreshConnections} />
            <Typography variant="caption" color={attachError || sendNotice?.tone === "error" ? "error"
              : sendNotice ? "warning.main" : "text.disabled"} noWrap={!sendNotice}
              sx={{ display: { xs: attachError || sendNotice || uploading ? "block" : "none", sm: "block" } }}>
              {sendNotice?.text ?? attachError ?? (uploading ? localize(locale, "Đang đọc tài liệu…", "Reading documents…")
                : queued ? localize(locale, "Tin sẽ gửi khi lượt này xong · sửa nội dung để hủy", "Sends when this turn ends · edit it to cancel")
                : live && !live.complete
                  ? localize(locale, "Esc để dừng · Enter để gửi khi lượt này xong", "Esc to stop · Enter to send when this turn ends")
                  : canSend ? localize(locale, "Enter để gửi · Shift+Enter xuống dòng", "Enter to send · Shift+Enter for a new line")
                  : localize(locale, "Session hiện chỉ đọc", "Session is currently read only"))}</Typography>
          </Stack>
          {live?.operationRef && !live.complete && live.abortable !== false
            ? <Button color="error" variant="outlined" size="small" startIcon={<StopCircleRounded />} onClick={() => void abort()} sx={{ borderRadius: 999 }}>{localize(locale, "Dừng", "Stop")}</Button>
            : <IconButton aria-label={localize(locale, "Gửi", "Send")} disabled={!canSend || submitting || sendUnconfirmed || !draft.trim()} color="primary" onClick={() => void submit()}
              sx={{ width: 32, height: 32, flexShrink: 0, borderRadius: 999, bgcolor: "primary.main", color: "primary.contrastText", transition: "transform .12s, background-color .16s",
                "&:hover": { bgcolor: "primary.main", color: "primary.contrastText", transform: "translateY(-1px)" }, "&.Mui-disabled": { bgcolor: "action.disabledBackground" } }}><ArrowUpwardRounded fontSize="small" /></IconButton>}
        </Stack>
      </Box>
    </Box>
  </Box>;
}

function EmptyHub({ locale, canCreate, onNew }: { locale: UiLocale; canCreate: boolean; onNew(): void }) {
  return <Stack sx={{ minHeight: `calc(100vh - ${HEADER_HEIGHT}px - var(--piagent-status-bar, 0px))`, alignItems: "center", justifyContent: "center", px: 3, textAlign: "center" }} spacing={1.5}>
    <BrandMark size={48} />
    <Typography variant="h1">{localize(locale, "Bắt đầu với Piagent", "Start with Piagent")}</Typography>
    <Typography color="text.secondary" sx={{ maxWidth: 520 }}>{localize(locale,
      "Tạo cuộc trò chuyện mới, chọn project và model; session sẽ được lưu để tiếp tục sau khi đóng Gateway.",
      "Create a new chat, choose a project and model, and the session will remain available after the Gateway closes.")}</Typography>
    <Button disabled={!canCreate} variant="contained" startIcon={<AddRounded />} onClick={onNew}>{localize(locale, "Cuộc trò chuyện mới", "New chat")}</Button>
  </Stack>;
}

export function SessionHubApp({ catalog, capabilities, connection, live, terminalActivities, refresh, create, send, abort, restart, setModel, setThinking, setPermission, setFast,
  rename, pin, archive, unarchive, fork }: { catalog?: Catalog;
  capabilities?: PiagentGatewayCapabilityHandshakeV1; connection: ConnectionState; live: Readonly<Record<string, LiveConversation>>;
  terminalActivities: Readonly<Record<string, TerminalOperationActivity[]>>;
  refresh(): Promise<Catalog | undefined>; create(value: { projectRef: string; placeRef: string; modelRef: string | null;
    thinkingLevel: string; workflow?: Workflow; permissionMode: PermissionMode | null; fast?: boolean; message: string; messageRequestId?: string; deferInitialMessage?: boolean }): Promise<Receipt>;
  send(session: SessionRow, message: string, attachment?: { messageRequestId: string; attachmentRefs: string[]; attachments?: Attachment[];
    workflow?: Workflow }): Promise<SessionSendResult>;
  abort(session: SessionRow): Promise<unknown>;
    restart(session: SessionRow): Promise<unknown>;
    setModel(session: SessionRow, modelRef: string): Promise<unknown>; setThinking(session: SessionRow, thinkingLevel: string): Promise<unknown>;
    setPermission(session: SessionRow, permissionMode: "read-only" | "workspace-write" | "trusted-full-access" | "bypass" | "always-bypass"): Promise<unknown>;
    setFast(session: SessionRow, fast: boolean): Promise<unknown>;
    rename(session: SessionRow, title: string): Promise<Receipt>; pin(session: SessionRow, pinned: boolean): Promise<Receipt>;
    archive(session: SessionRow): Promise<Receipt>; unarchive(session: SessionRow): Promise<Receipt>;
    fork(session: SessionRow, title: string | null): Promise<Receipt> }) {
  const { locale, colorMode, themeId, setLocale, setColorMode, setThemeId } = useUiPreferences();
  const sessionLost = useSessionLost();
  const updates = useUpdates(), [paletteOpen, setPaletteOpen] = useState(false);
  const [workspaceSidebarMode, setWorkspaceSidebarMode] = useState<WorkspaceSidebarMode>("sessions");
  const workspaceWide = useMediaQuery(useTheme().breakpoints.up("lg"));
  const [workspaceNavigationHost, setWorkspaceNavigationHost] = useState<HTMLDivElement | null>(null);
  const [query, setQuery] = useState(""), [selectedRef, setSelectedRef] = useState<string>();
  const [mobileOpen, setMobileOpen] = useState(false), [showArchived, setShowArchived] = useState(false);
  const [view, setView] = useState<HubView>("chat"), [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("general");
  const [inspectorOpen, setInspectorOpen] = useState(false), [activeInspector, setActiveInspector] = useState<SessionWorkspaceId>("task");
  // The Workspace panel is part of the layout on wide screens and a drawer
  // on narrow ones; the choice is remembered in this browser.
  const narrow = !workspaceWide;
  const [panelOpen, setPanelOpen] = useState(() => {
    try { const stored = window.localStorage.getItem(PANEL_KEY); if (stored) return stored === "open"; } catch { /* storage may be blocked */ }
    return window.innerWidth >= 1200;
  });
  // Mobile drawers open only by an explicit click, never by a desktop resize.
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const togglePanel = () => narrow ? setMobilePanelOpen(value => !value) : setPanelOpen((value) => {
    try { window.localStorage.setItem(PANEL_KEY, value ? "closed" : "open"); } catch { /* best effort */ }
    return !value;
  });
  // Mounted from its first opening on, so closing it keeps its state.
  const paletteUsed = useRef(false); if (paletteOpen) paletteUsed.current = true;
  const inspectorUsed = useRef(false); if (inspectorOpen) inspectorUsed.current = true;
  const activityInspectorOpenRef = useRef(false);
  activityInspectorOpenRef.current = inspectorOpen && (activeInspector === "activity" || activeInspector === "source");
  const [inspection, setInspection] = useState<PiagentWebUICanonicalSnapshotV1>();
  const inspectionRef = useRef<{ sessionRef: string; snapshot: PiagentWebUICanonicalSnapshotV1 } | null>(null);
  const [inspectionState, setInspectionState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const inspectionStateSessionRef = useRef<string | null>(null);
  const inspectionRequests = useRef<LatestRequestWins<PiagentWebUICanonicalSnapshotV1> | null>(null);
  inspectionRequests.current ??= new LatestRequestWins<PiagentWebUICanonicalSnapshotV1>();
  const [creatingSession, setCreatingSession] = useState(false), [createError, setCreateError] = useState<string | null>(null);
  const [sessionAction, setSessionAction] = useState<{ kind: Exclude<SessionMenuAction, "pin" | "unarchive">; session: SessionRow } | null>(null);
  const [actionTitle, setActionTitle] = useState(""), [actionBusy, setActionBusy] = useState(false), [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ title: string; message: string } | null>(null);
  // Pages start at the top; a conversation restores its own place (SessionTranscript).
  useEffect(() => { if (view === "chat" && selectedRef) return;
    window.scrollTo(0, 0); document.documentElement.scrollTop = 0; document.body.scrollTop = 0; }, [view, selectedRef]);
  const sessions = useMemo(() => (catalog?.sessions ?? []).filter((item) => item.archived === showArchived
    && `${item.title} ${item.projectLabel} ${item.preview}`.toLowerCase().includes(query.trim().toLowerCase())), [catalog, query, showArchived]);
  const projectGroups = useMemo(() => {
    const grouped = new Map<string, { label: string; gitBranch?: SessionRow["gitBranch"]; gitRepositories?: SessionRow["gitRepositories"]; sessions: SessionRow[] }>();
    for (const session of sessions) {
      const group = grouped.get(session.projectRef) ?? { label: session.projectLabel, gitBranch: session.gitBranch, sessions: [] };
      group.gitBranch ??= session.gitBranch; group.gitRepositories ??= session.gitRepositories; group.sessions.push(session); grouped.set(session.projectRef, group);
    }
    return [...grouped.entries()].map(([projectRef, group]) => ({ projectRef, ...group,
      sessions: group.sessions.sort((left, right) => Number(right.pinned) - Number(left.pinned) || Date.parse(right.updatedAt) - Date.parse(left.updatedAt)) }))
      .sort((left, right) => Date.parse(right.sessions[0]?.updatedAt ?? "") - Date.parse(left.sessions[0]?.updatedAt ?? ""));
  }, [sessions]);
  const archivedCount = catalog?.sessions.filter((item) => item.archived).length ?? 0;
  useEffect(() => { if (!selectedRef || !(catalog?.sessions ?? []).some((item) => item.sessionRef === selectedRef)) setSelectedRef((catalog?.sessions ?? []).find((item) => !item.archived)?.sessionRef); }, [selectedRef, catalog]);
  const selected = (catalog?.sessions ?? []).find((item) => item.sessionRef === selectedRef);
  const selectedSessionRef = selected?.sessionRef;
  // Work run outside this Gateway (company Terminal, scripts) is not announced
  // to it: follow it by re-reading the catalog, faster while one is open.
  const followingElsewhere = selected?.state === "terminal-owned", anyElsewhere = (catalog?.sessions ?? []).some((item) => item.state === "terminal-owned");
  useEffect(() => {
    const every = followingElsewhere ? 3_000 : anyElsewhere ? 10_000 : 30_000;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, every);
    return () => window.clearInterval(timer);
  }, [followingElsewhere, anyElsewhere, refresh]);
  const selectedSessionRefRef = useRef<string | undefined>(selectedSessionRef);
  selectedSessionRefRef.current = selectedSessionRef;
  const currentInspection = inspectionRef.current && inspectionRef.current.sessionRef === selectedSessionRef
    && inspectionRef.current.snapshot === inspection ? inspection : undefined;
  const currentInspectionState = inspectionStateSessionRef.current === selectedSessionRef
    ? inspectionState : selectedSessionRef ? "loading" : "idle";
  const selectedLive = selected ? live[selected.sessionRef] : undefined;
  // The member may write while their own turn runs; a turn running in another
  // process leaves the composer closed.
  const ownTurnRuns = Boolean(selectedLive && !selectedLive.complete);
  const canCompose = connection === "connected" && Boolean(selected) && (selected?.composerAvailable || ownTurnRuns)
    && capabilities?.capabilities.sessionActions.send.status === "available"
    && !["required", "restarting", "failed"].includes(String(selectedLive?.runtimeRecovery));
  // Opened for one project (Agent Watch's WebUI button): start a new
  // conversation there; choosing another conversation ends that preference.
  const [launchProject, setLaunchProject] = useState<string | null>(null), launchHandled = useRef(false);
  useEffect(() => {
    if (!catalog || launchHandled.current) return;
    launchHandled.current = true;
    const ref = launchProjectRef();
    if (ref) { setLaunchProject(ref); setView("new"); }
  }, [catalog]);
  const choose = (value: string) => { setLaunchProject(null); setSelectedRef(value); setView("chat"); setMobileOpen(false); };
  const allSessions = useMemo(() => catalog?.sessions ?? [], [catalog]);
  const attention = useAttention({ sessions: allSessions, live, selectedRef: view === "chat" ? selectedSessionRef : undefined, onOpen: choose, locale });
  const openSettings = (section: SettingsSection) => { setSettingsSection(section); setSettingsOpen(true); };
  // The keys walk the conversations in the sidebar's order.
  const sections = () => sessionSections(projectGroups, live, attention.unseen), openRef = view === "chat" ? selectedSessionRef : undefined;
  const go = (ref: string | undefined) => { if (ref) choose(ref); };
  // Also one that the search or the archive view hides.
  const openWaiting = () => go(nextWaiting(sessionSections([{ projectRef: "", sessions: allSessions.filter((item) => !item.archived) }], live, attention.unseen).waiting, openRef));
  useDashboardShortcuts({ step: (by) => go(neighbourSession(sections(), openRef, by)), waiting: openWaiting, palette: () => setPaletteOpen(true), settings: () => openSettings("general"), newChat: () => { if (canCreate) { setCreateError(null); setView("new"); } } });
  const openInspector = (active: SessionWorkspaceId) => { setActiveInspector(active); setInspectorOpen(true); };
  const refreshInspection = async () => {
    const requestedSessionRef = selectedSessionRefRef.current;
    if (!requestedSessionRef) return undefined;
    if (inspectionRef.current?.sessionRef !== requestedSessionRef) {
      inspectionStateSessionRef.current = requestedSessionRef;
      setInspectionState("loading");
    }
    const next = await inspectionRequests.current!.run(() => readSessionInspectionSnapshot(requestedSessionRef),
      (value) => {
        if (selectedSessionRefRef.current !== requestedSessionRef) return;
        inspectionRef.current = { sessionRef: requestedSessionRef, snapshot: value };
        inspectionStateSessionRef.current = requestedSessionRef;
        setInspection(value); setInspectionState("ready");
      }, () => {
        if (selectedSessionRefRef.current !== requestedSessionRef) return;
        inspectionStateSessionRef.current = requestedSessionRef;
        setInspectionState(inspectionRef.current?.sessionRef === requestedSessionRef ? "ready" : "error");
      });
    return selectedSessionRefRef.current === requestedSessionRef ? next : undefined;
  };
  useEffect(() => {
    if (!selectedSessionRef) {
      inspectionRequests.current!.invalidate();
      inspectionRef.current = null; inspectionStateSessionRef.current = null;
      setInspection(undefined); setInspectionState("idle"); return;
    }
    const requestedSessionRef = selectedSessionRef, controller = new AbortController();
    inspectionStateSessionRef.current = requestedSessionRef;
    if (inspectionRef.current?.sessionRef !== requestedSessionRef) {
      inspectionRef.current = null; setInspection(undefined); setInspectionState("loading");
    }
    void inspectionRequests.current!.run(() => readSessionInspectionSnapshot(requestedSessionRef, controller.signal),
      (value) => {
        if (controller.signal.aborted || selectedSessionRefRef.current !== requestedSessionRef) return;
        inspectionRef.current = { sessionRef: requestedSessionRef, snapshot: value };
        inspectionStateSessionRef.current = requestedSessionRef;
        setInspection(value); setInspectionState("ready");
      }, () => {
        if (controller.signal.aborted || selectedSessionRefRef.current !== requestedSessionRef) return;
        inspectionStateSessionRef.current = requestedSessionRef;
        setInspectionState(inspectionRef.current?.sessionRef === requestedSessionRef ? "ready" : "error");
      });
    return () => controller.abort();
  }, [selectedSessionRef, selected?.sessionRevision]);
  useEffect(() => {
    // Activity and Changes follow a running turn: its edits can be reviewed (and the run stopped) before it ends.
    if (!inspectorOpen || (activeInspector !== "activity" && activeInspector !== "source") || !selectedSessionRef || !currentInspection
      || !selectedLive?.operationRef || selectedLive.complete) return;
    const requestedSessionRef = selectedSessionRef;
    let stopped = false, timer: number | undefined;
    const tick = async () => {
      await inspectionRequests.current!.run(() => readSessionInspectionSnapshot(requestedSessionRef),
        (value) => {
          if (stopped || !activityInspectorOpenRef.current || selectedSessionRefRef.current !== requestedSessionRef) return;
          inspectionRef.current = { sessionRef: requestedSessionRef, snapshot: value };
          inspectionStateSessionRef.current = requestedSessionRef;
          setInspection(value); setInspectionState("ready");
        }, () => undefined);
      if (!stopped) timer = window.setTimeout(() => void tick(), 2_000);
    };
    timer = window.setTimeout(() => void tick(), 2_000);
    return () => { stopped = true; if (timer !== undefined) window.clearTimeout(timer); };
  }, [inspectorOpen, activeInspector, selectedSessionRef, Boolean(currentInspection), selectedLive?.operationRef, selectedLive?.complete]);
  const canCreate = connection === "connected" && capabilities?.capabilities.sessionActions.create.status === "available";
  const createNewSession = async (value: { projectRef: string; placeRef: string; modelRef: string | null;
    thinkingLevel: string; workflow?: Workflow; permissionMode: PermissionMode | null; fast?: boolean; message: string; files: readonly File[] }) => {
    setCreatingSession(true); setCreateError(null);
    let createdSessionRef: string | null = null;
    try {
      const messageRequestId = `message-request.${crypto.randomUUID()}`, withFiles = value.files.length > 0;
      const receipt = await create({ projectRef: value.projectRef, placeRef: value.placeRef, modelRef: value.modelRef,
        thinkingLevel: value.thinkingLevel, workflow: value.workflow, permissionMode: value.permissionMode, fast: value.fast,
        message: value.message, messageRequestId, deferInitialMessage: withFiles });
      createdSessionRef = receipt.sessionRef;
      if (!createdSessionRef) throw new Error("session-create-result-invalid");
      // The message now belongs to the conversation: the new chat starts empty.
      writeDraft(NEW_CHAT_DRAFT, ""); writeComposerMemory(NEW_CHAT_DRAFT, null);
      if (receipt.phase !== "settled") {
        setSelectedRef(createdSessionRef); setView("chat"); setNotice({
          title: localize(locale, "Session đã được tạo", "The session was created"),
          message: localize(locale,
            "Pi đã nhận yêu cầu và session đang tự đồng bộ. Không gửi lại để tránh chạy trùng.",
            "Pi received the request and the session is resyncing. Do not resend it, to avoid a duplicate run.")
        });
        return;
      }
      if (withFiles) {
        const latest = await refresh(), session = latest?.sessions.find((item) => item.sessionRef === createdSessionRef);
        if (!session) throw new Error("session-catalog-refresh-failed");
        const snapshot = await readSessionInspectionSnapshot(createdSessionRef);
        const attachmentCapability = snapshot.capabilities.capabilities.attachments;
        if (attachmentCapability.status !== "available") throw new Error(attachmentCapability.reason?.code ?? "session-attachment-unavailable");
        const staged = await stageFiles({ files: value.files, snapshot, messageRequestId, existing: [],
          allowed: new Set(attachmentCapability.mimeTypes), locale,
          stage: (command) => stageSessionAttachment(createdSessionRef!, command) });
        if (staged.status || staged.attachments.length !== value.files.length) {
          await Promise.all(staged.attachments.map(async (attachment) => {
            try { await discardAttachment({ snapshot, messageRequestId, attachmentRef: attachment.attachmentRef, locale,
              stage: (command) => stageSessionAttachment(createdSessionRef!, command) }); } catch { /* staged bytes expire owner-only */ }
          }));
          throw new Error(staged.status ?? "session-attachment-incomplete");
        }
        await send(session, value.message, { messageRequestId, attachmentRefs: staged.attachments.map((item) => item.attachmentRef),
          attachments: staged.attachments, workflow: value.workflow });
      }
      setSelectedRef(createdSessionRef); setView("chat");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "session-create-failed";
      if (createdSessionRef) {
        // Its files were not staged, so the message was not sent: it waits in
        // that conversation's composer.
        if (value.files.length > 0) writeDraft(createdSessionRef, value.message);
        setSelectedRef(createdSessionRef); setView("chat"); setNotice({
          title: localize(locale, "Session đã tạo nhưng file chưa được gửi", "The session was created, but the files were not sent"), message
        });
      } else setCreateError(createFailureText(message, locale));
    } finally { setCreatingSession(false); }
  };
  const beginSessionAction = (session: SessionRow, action: SessionMenuAction) => {
    if (action === "pin") { void pin(session, !session.pinned).catch((error) => setNotice({
      title: localize(locale, "Không thể đổi trạng thái ghim", "Could not change pin state"),
      message: error instanceof Error ? error.message : "session-pin-failed"
    })); return; }
    if (action === "unarchive") { void unarchive(session).then(() => setShowArchived(false)).catch((error) => setNotice({
      title: localize(locale, "Không thể khôi phục cuộc trò chuyện", "Could not restore chat"),
      message: error instanceof Error ? error.message : "session-unarchive-failed"
    })); return; }
    setActionError(null); setActionTitle(action === "rename" ? session.title : action === "fork"
      ? `${session.title} · ${localize(locale, "nhánh", "fork")}` : "");
    setSessionAction({ kind: action, session });
  };
  const confirmSessionAction = async () => {
    if (!sessionAction || actionBusy) return;
    setActionBusy(true); setActionError(null);
    try {
      if (sessionAction.kind === "rename") await rename(sessionAction.session, actionTitle.trim());
      else if (sessionAction.kind === "archive") await archive(sessionAction.session);
      else {
        const receipt = await fork(sessionAction.session, actionTitle.trim() || null);
        if (receipt.sessionRef) { setSelectedRef(receipt.sessionRef); setView("chat"); }
      }
      setSessionAction(null);
    } catch (error) { setActionError(sessionActionFailureText(sessionAction.kind, error instanceof Error ? error.message : "session-action-failed", locale)); }
    finally { setActionBusy(false); }
  };

  const [conversationOptions, setConversationOptions] = useState<SessionCreationOptions>();
  const hasConversation = view === "chat" && Boolean(selected);
  useEffect(() => {
    if (!hasConversation) return;
    const controller = new AbortController();
    void readSessionCreationOptions(controller.signal).then(setConversationOptions).catch(() => undefined);
    return () => controller.abort();
  }, [hasConversation]);
  const sidebar = <SessionSidebar locale={locale} canCreate={canCreate} query={query} onQuery={setQuery} groups={projectGroups}
    count={sessions.length} selectedRef={view === "chat" ? selected?.sessionRef : undefined} showArchived={showArchived} archivedCount={archivedCount}
    settingsOpen={settingsOpen} connection={connection} live={live} unseen={attention.unseen} onSelect={choose} onAction={beginSessionAction}
    onNew={() => { setCreateError(null); setView("new"); setMobileOpen(false); }}
    onToggleArchived={() => { setShowArchived((value) => !value); setMobileOpen(false); }}
    updateDot={Boolean(updates.status?.updateAvailable && updates.status.installable)}
    onSettings={() => { openSettings(updates.status?.updateAvailable && updates.status.installable ? "updates" : "general"); setMobileOpen(false); }} />;
  const workspacePanel = view === "chat" && selected ? <ChangesPanel session={selected} snapshot={currentInspection} live={selectedLive} locale={locale}
    onOpenReview={() => openInspector("source")} onClose={() => narrow ? setMobilePanelOpen(false) : setPanelOpen(false)} /> : null;
  const panelShown = Boolean(workspacePanel) && (narrow ? mobilePanelOpen : panelOpen) && !inspectorOpen;

  if (sessionLost) return <SessionExpired locale={locale} />;
  if (!catalog && connection !== "failed") return <Box sx={{ maxWidth: 860, mx: "auto", pt: `${HEADER_HEIGHT}px` }}><LoadingBlock label={localize(locale, "Đang mở Piagent", "Opening Piagent")} rows={6} /></Box>;
  const title = view === "new" ? localize(locale, "Cuộc trò chuyện mới", "New chat") : selected?.title ?? "Piagent";
  const palette = { locale, colorMode, themeId, canCreate, hasSelection: view === "chat" && Boolean(selected),
    sessions: (catalog?.sessions ?? []).filter((item) => !item.archived),
    update: { available: Boolean(updates.status?.updateAvailable && updates.status.installable && !updateInProgress(updates.status)), latest: updates.status?.piagent.latest ?? null },
    actions: { newChat: () => { setCreateError(null); setView("new"); }, togglePanel, openChanges: () => openInspector("source"), refresh: () => void refresh(),
      settings: openSettings, checkUpdates: () => { openSettings("updates"); void updates.check(); }, setColorMode, setTheme: setThemeId, setLocale, openSession: choose, openWaiting: attention.waiting ? openWaiting : undefined } };
  const running = Object.values(live).filter((item) => item && !item.complete).length;
  return <WorkspaceNavigationProvider sessionRef={view === "chat" ? selectedSessionRef : undefined} onOpen={() => setInspectorOpen(false)}><Box sx={{ minHeight: "100vh", bgcolor: "background.default", "--piagent-status-bar": { xs: "0px", md: `${STATUS_BAR_HEIGHT}px` } }}>
    <AppBar position="fixed" color="transparent" elevation={0} sx={{ left: { md: `${SIDEBAR_WIDTH}px` }, right: { lg: panelShown ? `${PANEL_WIDTH}px` : 0, xl: inspectorOpen ? INSPECTOR_WIDTH : panelShown ? `${PANEL_WIDTH}px` : 0 },
      width: { xs: "100%", md: "auto" }, borderBottom: 1, transition: "right .2s ease",
      borderColor: "divider", bgcolor: "rgba(var(--piagent-palette-background-defaultChannel) / .9)", backdropFilter: "blur(18px)" }}><Toolbar sx={{ minHeight: `${HEADER_HEIGHT}px !important`, gap: 1, px: { xs: 1.5, sm: 2.5 } }}>
      <IconButton aria-label={`${localize(locale, "Mở điều hướng", "Open navigation")}${attention.waiting ? localize(locale, `, ${attention.waiting} cuộc trò chuyện chờ bạn`, `, ${attention.waiting} waiting for you`) : ""}`}
        onClick={() => setMobileOpen(true)} sx={{ display: { md: "none" } }}><MenuRounded />
        {attention.waiting > 0 && <Box component="span" aria-hidden="true" sx={{ position: "absolute", top: 0, right: 0, minWidth: 18, height: 18, px: .5, borderRadius: 999, bgcolor: "warning.main",
          color: "warning.contrastText", fontSize: 11, fontWeight: 650, lineHeight: "18px" }}>{attention.waiting}</Box>}</IconButton>
      <Box sx={{ flex: 1, minWidth: 0 }}><Typography component="h1" noWrap sx={{ fontWeight: 600, fontSize: 14.5, letterSpacing: "-0.01em", lineHeight: 1.3 }}>{title}</Typography>
        {view === "chat" && selected && <Typography variant="caption" color="text.secondary" noWrap component="div" sx={{ display: "flex", alignItems: "center", gap: .75, minWidth: 0 }}><WorkStatus session={selected} live={selectedLive} locale={locale} inline />
          <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", flexShrink: 3, minWidth: 24 }}>{selected.projectLabel}</Box>
          {(selected.gitBranch || Boolean(selected.gitRepositories?.length)) && <Box component="span" sx={{ display: { xs: sessionActivity(selected, selectedLive) === "idle" ? "contents" : "none", sm: "contents" } }}><Box component="span" aria-hidden sx={{ color: "text.disabled" }}>·</Box><BranchSwitcher projectRef={selected.projectRef} projectLabel={selected.projectLabel} branch={selected.gitBranch} repositories={selected.gitRepositories} locale={locale} maxWidth="45%"
            onSwitched={() => void refresh()} /></Box>}</Typography>}</Box>
      {view === "chat" && selected && <><SessionComposerControls placement="header" compact={inspectorOpen} options={conversationOptions} session={selected} snapshot={currentInspection} locale={locale}
        onOpenChanges={() => openInspector("source")}
        canSetPermission={connection === "connected" && capabilities?.capabilities.sessionActions.setPermission.status === "available"}
        onSetPermission={(value) => setPermission(selected, value)} onSetFast={(value) => setFast(selected, value)} />
        <Box sx={{ display: { xs: "none", sm: inspectorOpen ? "none" : "block" } }}><WorkStatus session={selected} live={selectedLive} locale={locale} /></Box>
        <Box aria-hidden="true" sx={{ width: "1px", height: 20, bgcolor: "divider", mx: .5, display: { xs: "none", sm: "block" } }} /><Tooltip title="Source Changes"><IconButton aria-label={localize(locale, "Mở Source Changes Inspector", "Open Source Changes Inspector")}
          onClick={() => openInspector("source")}><DifferenceRounded fontSize="small" /></IconButton></Tooltip>
        <Tooltip title={localize(locale, "Khung Workspace: thay đổi, ngữ cảnh, subagent", "Workspace panel: changes, context, subagents")}>
          <IconButton aria-label={localize(locale, "Khung Workspace", "Workspace panel")} aria-pressed={panelShown} onClick={() => togglePanel()}
            color={panelShown ? "primary" : "default"}><ViewSidebarOutlined fontSize="small" sx={{ transform: "scaleX(-1)" }} /></IconButton></Tooltip></>}
      <Tooltip title={localize(locale, "Làm mới", "Refresh")}><IconButton aria-label={localize(locale, "Làm mới", "Refresh")} onClick={() => void refresh()} sx={{ display: { xs: view === "chat" && selected ? "none" : "inline-flex", sm: "inline-flex" } }}><RefreshRounded fontSize="small" /></IconButton></Tooltip>
    </Toolbar></AppBar>
    <Box component="nav" sx={{ width: { md: SIDEBAR_WIDTH } }}><Drawer variant="temporary" open={mobileOpen} onClose={() => setMobileOpen(false)}
      sx={{ display: { xs: "block", md: "none" }, "& .MuiDrawer-paper": { width: SIDEBAR_WIDTH } }}>{sidebar}</Drawer><Drawer variant="permanent"
      sx={{ display: { xs: "none", md: "block" }, "& .MuiDrawer-paper": { width: SIDEBAR_WIDTH, borderRight: 1, borderColor: "divider",
        height: "calc(100% - var(--piagent-status-bar, 0px))" } }}>
        {workspaceWide && selected && view === "chat" && <WorkspaceSidebarTabs value={workspaceSidebarMode} onChange={setWorkspaceSidebarMode} />}
        {!workspaceWide || workspaceSidebarMode === "sessions" || !selected || view !== "chat" ? sidebar : <Box ref={setWorkspaceNavigationHost} sx={{ overflow: "auto", flex: 1 }} />}
      </Drawer></Box>
    <Box component="main" sx={{ ml: { md: `${SIDEBAR_WIDTH}px` }, mr: { lg: panelShown ? `${PANEL_WIDTH}px` : 0, xl: inspectorOpen ? INSPECTOR_WIDTH : panelShown ? `${PANEL_WIDTH}px` : 0 },
      pt: `${HEADER_HEIGHT}px`, transition: "margin-right .2s ease" }}>
      {view === "new" ? <NewSessionPage active defaultProjectRef={launchProject ?? selected?.projectRef} busy={creatingSession} error={createError} onCancel={() => setView("chat")}
        onCreate={(value) => createNewSession(value)} />
        : selected ? <SessionEditorLayout key={selected.sessionRef} sessionRef={selected.sessionRef} navigationHost={workspaceNavigationHost} sidebarMode={workspaceSidebarMode} onSection={setWorkspaceSidebarMode}><Conversation key={selected.sessionRef} options={conversationOptions} session={selected} snapshot={currentInspection} locale={locale} live={live[selected.sessionRef]}
            commandActions={{ setModel: (modelRef) => setModel(selected, modelRef), setThinking: (level) => setThinking(selected, level), setFast: (on) => setFast(selected, on),
              setPermission: (value) => setPermission(selected, value), rename: (title) => rename(selected, title), fork: () => fork(selected, null), pin: (on) => pin(selected, on),
              archive: () => archive(selected), newChat: () => { setCreateError(null); setView("new"); }, openChanges: () => openInspector("source"), openSettings: () => openSettings("general") }}
            canSend={canCompose && !ownTurnRuns && selected.composerAvailable} canCompose={canCompose}
            canSetModel={connection === "connected" && capabilities?.capabilities.sessionActions.setModel.status === "available"}
            canSetThinking={connection === "connected" && capabilities?.capabilities.sessionActions.setThinking.status === "available"}
            canRestart={connection === "connected" && capabilities?.capabilities.sessionActions.release.status === "available"
              && capabilities?.capabilities.sessionActions.acquire.status === "available"}
            send={(message, attachment) => send(selected, message, attachment)} abort={() => abort(selected).catch((error) => setNotice({
              title: localize(locale, "Chưa dừng được lượt này", "This turn could not be stopped"),
              message: error instanceof Error && error.message === "operation-unavailable"
                ? localize(locale, "Lượt đã kết thúc hoặc đang chuyển bước. Nếu vẫn còn chạy, bấm Dừng lần nữa.", "The turn already ended or is between steps. If it is still running, press Stop again.")
                : error instanceof Error ? error.message : "session-abort-failed" }))} restart={() => restart(selected)} onInspector={openInspector} /></SessionEditorLayout>
            : <EmptyHub locale={locale} canCreate={canCreate} onNew={() => setView("new")} />}
    </Box>
    {workspacePanel && panelShown && !narrow && <Box component="aside" sx={{ display: { xs: "none", lg: "block" }, position: "fixed", top: 0, right: 0, bottom: "var(--piagent-status-bar, 0px)",
      width: PANEL_WIDTH, borderLeft: 1, borderColor: "divider", zIndex: (theme) => theme.zIndex.appBar - 1 }}>{workspacePanel}</Box>}
    {workspacePanel && <Drawer anchor="right" variant="temporary" open={mobilePanelOpen && !inspectorOpen && narrow} onClose={() => setMobilePanelOpen(false)}
      sx={{ display: { xs: "block", lg: "none" }, "& .MuiDrawer-paper": { width: `min(${PANEL_WIDTH}px, 88vw)` } }}>{workspacePanel}</Drawer>}
    {inspectorUsed.current && <Suspense fallback={null}><SessionInspectorDrawer open={inspectorOpen} active={activeInspector} snapshot={currentInspection} state={currentInspectionState} sessionRef={selectedSessionRef}
      terminalActivities={selected ? terminalActivities[selected.sessionRef] : undefined}
      liveActivities={ownTurnRuns && selectedLive ? [...selectedLive.activities, ...(selectedLive.activities.some((item) => item.agent && item.state === "running") ? [] : helperActivities(selected?.managedHelpers))] : undefined}
      onClose={() => setInspectorOpen(false)} onActive={setActiveInspector} refresh={refreshInspection}
      findings={selected?.managedReview?.findings} onSendComments={selected && selected.composerAvailable
        ? (text) => { appendToComposer(selected.sessionRef, text); setInspectorOpen(false); } : undefined} /></Suspense>}
    <UpdatePrompt locale={locale} onDetails={() => openSettings("updates")} />
    {attention.view}
    <StatusBar locale={locale} connection={connection} running={running} session={view === "chat" ? selected : undefined}
      onBranchSwitched={() => void refresh()} onUpdates={() => openSettings("updates")} onPalette={() => setPaletteOpen(true)} />
    {paletteUsed.current && <Suspense fallback={null}><DashboardPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} input={palette} /></Suspense>}
    <Dialog open={settingsOpen} onClose={() => setSettingsOpen(false)} fullWidth maxWidth="lg" aria-labelledby="piagent-settings-title"
      slotProps={{ paper: { sx: { m: { xs: 0, sm: 2 }, width: { xs: "100%", sm: "calc(100% - 32px)" },
        height: { xs: "100%", sm: "min(86vh, 840px)" }, maxHeight: { xs: "100%", sm: "86vh" }, borderRadius: { xs: 0, sm: 2.5 }, overflow: "hidden" } } }}>
      {settingsOpen && <AsyncSurface locale={locale}><SettingsPage section={settingsSection} onSection={setSettingsSection} onBack={() => setSettingsOpen(false)} session={selected}
        snapshot={currentInspection} capabilities={capabilities} connection={connection}
        onSetModel={selected ? (modelRef) => setModel(selected, modelRef) : undefined}
        onSetThinking={selected ? (value) => setThinking(selected, value) : undefined}
        onSetPermission={selected ? (value) => setPermission(selected, value) : undefined}
        onRuntimeChanged={async () => { await refresh(); await refreshInspection(); }} /></AsyncSurface>}
    </Dialog>
    <Dialog open={Boolean(sessionAction)} onClose={() => !actionBusy && setSessionAction(null)} fullWidth maxWidth="xs">
      <Stack spacing={2} sx={{ p: 3 }}><Typography variant="h2">{sessionAction?.kind === "rename"
        ? localize(locale, "Đổi tên cuộc trò chuyện", "Rename chat") : sessionAction?.kind === "fork"
          ? localize(locale, "Tạo nhánh cuộc trò chuyện", "Fork chat") : localize(locale, "Lưu trữ cuộc trò chuyện", "Archive chat")}</Typography>
        {sessionAction?.kind !== "archive" ? <TextField autoFocus label={localize(locale, "Tên", "Title")} value={actionTitle}
          onChange={(event) => setActionTitle(event.target.value)} slotProps={{ htmlInput: { maxLength: 500 } }} />
          : <Typography color="text.secondary">{localize(locale, "Cuộc trò chuyện vẫn được lưu và có thể khôi phục từ mục Đã lưu trữ.",
            "The chat remains saved and can be restored from Archived.")}</Typography>}
        {actionError && <Typography color="error">{actionError}</Typography>}
        <Stack direction="row" spacing={1} sx={{ justifyContent: "flex-end" }}><Button disabled={actionBusy} onClick={() => setSessionAction(null)}>{localize(locale, "Hủy", "Cancel")}</Button>
          <Button variant="contained" disabled={actionBusy || sessionAction?.kind !== "archive" && !actionTitle.trim()} onClick={() => void confirmSessionAction()}>
            {localize(locale, "Xác nhận", "Confirm")}</Button></Stack></Stack>
    </Dialog>
    <Dialog open={Boolean(notice)} onClose={() => setNotice(null)} fullWidth maxWidth="xs" aria-labelledby="piagent-session-notice-title">
      <Stack spacing={2} sx={{ p: 3 }}><Typography id="piagent-session-notice-title" variant="h2">{notice?.title}</Typography>
        <Typography color="text.secondary">{notice?.message}</Typography>
        <Stack direction="row" sx={{ justifyContent: "flex-end" }}><Button variant="contained" onClick={() => setNotice(null)}>
          {localize(locale, "Đóng", "Close")}</Button></Stack></Stack>
    </Dialog>
  </Box></WorkspaceNavigationProvider>;
}

// Why rename, fork or archive did not happen, in words; the code stays at the
// end for support.
const SESSION_ACTION_FAILURES: Record<string, [string, string]> = {
  "session-revision-stale": ["Cuộc trò chuyện vừa thay đổi trong lúc gửi. Bấm Xác nhận lần nữa.", "The chat changed while this was sent. Select Confirm again."],
  "session-runtime-busy": ["Cuộc trò chuyện đang bận. Thử lại khi lượt này xong.", "The chat is busy. Try again when this turn ends."],
  "session-runtime-unavailable": ["Cuộc trò chuyện chưa mở được. Mở lại cuộc trò chuyện rồi thử lại.", "The chat is not open. Open it again and retry."],
  "session-unavailable": ["Không còn thấy cuộc trò chuyện này trong danh sách. Tải lại trang rồi thử lại.", "This chat is no longer in the list. Reload the page and retry."],
  "session-archived": ["Cuộc trò chuyện đã được lưu trữ. Bỏ lưu trữ trước.", "The chat is archived. Unarchive it first."],
  "session-command-expired": ["Yêu cầu chờ quá lâu nên đã hết hạn. Thử lại.", "The request waited too long and expired. Try again."],
  "gateway-command-response-timeout": ["Piagent chưa trả lời. Xem lại danh sách trước khi thử lại.", "Piagent did not answer. Check the list before trying again."],
};
const SESSION_ACTION_FAILED: Record<"rename" | "fork" | "archive", [string, string]> = {
  rename: ["Chưa đổi được tên", "Could not rename"], fork: ["Chưa tạo được nhánh", "Could not fork"], archive: ["Chưa lưu trữ được", "Could not archive"],
};
function sessionActionFailureText(kind: "rename" | "fork" | "archive", code: string, locale: UiLocale): string {
  const known = SESSION_ACTION_FAILURES[code];
  return `${localize(locale, ...SESSION_ACTION_FAILED[kind])}: ${known ? localize(locale, ...known) : localize(locale, "thử lại.", "try again.")} (${code})`;
}
