import { useEffect, useMemo, useRef, useState } from "react";
import AddRounded from "@mui/icons-material/AddRounded";
import BoltRounded from "@mui/icons-material/BoltRounded";
import DataUsageRounded from "@mui/icons-material/DataUsageRounded";
import DifferenceOutlined from "@mui/icons-material/DifferenceOutlined";
import HubOutlined from "@mui/icons-material/HubOutlined";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";
import ClickAwayListener from "@mui/material/ClickAwayListener";
import Button from "@mui/material/Button";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import List from "@mui/material/List";
import ListItem from "@mui/material/ListItem";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Popover from "@mui/material/Popover";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import Snackbar from "@mui/material/Snackbar";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { alpha, type Theme } from "@mui/material/styles";

import type { PiagentWebUICanonicalSnapshotV1 } from "../../contracts/generated/snapshot-v1.ts";
import type { SessionRow } from "../../contracts/generated/session-catalog-v1.ts";
import { type SessionConnections, type SessionCreationOptions } from "./api.ts";
import { ServiceIcon } from "./ServiceIcon.tsx";
import { McpConnectionActions, mcpConnectionSubtitle } from "./McpConnectionActions.tsx";
import { ActionConfirmationDialog } from "./ActionConfirmationDialog.tsx";
import { acceptAlwaysBypass, alwaysBypassAccepted, label } from "./view-model.ts";
import { localize, type UiLocale } from "./ui-preferences.tsx";

type Panel = "model" | "context" | "connections" | "permission" | "changes" | null;

function Stat({ name, value }: { name: string; value: string }) {
  return <Stack direction="row" sx={{ justifyContent: "space-between", gap: 3, py: .65 }}>
    <Typography variant="body2" color="textSecondary">{name}</Typography><Typography variant="body2" sx={{ fontWeight: 600 }}>{value}</Typography>
  </Stack>;
}

// Fast mode (fast-mode.mjs), the same words on the new chat page and in a
// conversation's composer. On, it is amber so the member sees it at a glance.
export const fastLabel = (on: boolean, locale: UiLocale) => on ? localize(locale, "Fast: bật", "Fast: on") : localize(locale, "Fast: tắt", "Fast: off");
export const fastHint = (locale: UiLocale) => localize(locale,
  "Fast: main agent và subagent chạy nhanh hơn trên model GPT (Codex), model khác giữ tốc độ thường; token chạy Fast tính vào quota gấp 2,5 lần. Model và mức suy luận không đổi.",
  "Fast: the main agent and subagents run faster on GPT (Codex) models, other models keep standard speed; tokens run with Fast count 2.5 times toward the quota. Model and thinking level are unchanged.");
export const fastOnSx = { borderColor: "warning.main", color: "warning.main", fontWeight: 650,
  bgcolor: (theme: Theme) => alpha(theme.palette.warning.main, .14), "&:hover": { bgcolor: (theme: Theme) => alpha(theme.palette.warning.main, .22), color: "warning.main" } };

// A choice under the message: plain text (or an icon) until it is open. A
// tone marks a choice the member should not forget: Fast, wide access.
function ComposerControl({ title, label: text, icon, active, tone, onClick }: { title: string; label?: string; icon?: React.ReactNode; active: boolean; tone?: "warning" | "error"; onClick(event: React.MouseEvent<HTMLElement>): void }) {
  const sx = { height: 30, minHeight: 30, minWidth: 0, px: text ? .85 : 0, borderRadius: 1.25, fontSize: 12.5, fontWeight: 450, color: tone ? `${tone}.main` : active ? "text.primary" : "text.secondary",
    bgcolor: active ? "action.selected" : "transparent", "&:hover": { bgcolor: "action.hover", color: tone ? `${tone}.main` : "text.primary" }, "& svg": { fontSize: 17 } };
  return <Tooltip title={title}>{text ? <Button size="small" aria-label={title} onClick={onClick} startIcon={icon} sx={{ ...sx, maxWidth: { xs: 150, sm: 260 }, "& .MuiButton-startIcon": { mr: .5, ml: 0 } }}>
    <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{text}</Box></Button>
    : <IconButton size="small" aria-label={title} onClick={onClick} sx={{ ...sx, width: 30, flexShrink: 0 }}>{icon}</IconButton>}</Tooltip>;
}

// How full the context is, as a ring; amber when it is nearly full.
function ContextRing({ percent }: { percent: number }) {
  const value = Math.min(100, Math.max(0, percent));
  return <Box component="span" sx={{ position: "relative", display: "inline-flex" }}><CircularProgress variant="determinate" value={100} size={16} thickness={6} sx={{ color: "divider" }} />
    <CircularProgress variant="determinate" value={value} size={16} thickness={6} sx={{ position: "absolute", left: 0, color: value >= 80 ? "warning.main" : "text.secondary" }} /></Box>;
}

// One line of the "+" menu: an icon, its name, and a count when there is one.
export const toolItemSx = { justifyContent: "flex-start", minHeight: 34, px: 1.25, borderRadius: 1.25, fontSize: 13, fontWeight: 450, color: "text.primary",
  "& .MuiButton-startIcon": { mr: 1.25, ml: 0, color: "text.secondary" }, "& .MuiButton-startIcon svg": { fontSize: 18 } };
function ToolItem({ title, text, icon, count, onClick }: { title: string; text: string; icon: React.ReactNode; count?: number; onClick(event: React.MouseEvent<HTMLElement>): void }) {
  return <Button size="small" color="inherit" aria-label={title} startIcon={icon} onClick={onClick} sx={toolItemSx}>{text}
    {Boolean(count) && <Box component="span" sx={{ ml: "auto", pl: 3, color: "text.disabled", fontSize: 12 }}>{count}</Box>}</Button>;
}

export function SessionComposerControls({ session, snapshot, options, connections, locale, onOpenChanges, canSetModel, canSetThinking, canSetPermission, onSetModel, onSetThinking, onSetPermission, onSetFast,
  onConnectionsChanged, toolsOpen, onToolsOpen, attach }: { session: SessionRow; toolsOpen: boolean; onToolsOpen(open: boolean): void; attach?: React.ReactNode;
  snapshot?: PiagentWebUICanonicalSnapshotV1; options?: SessionCreationOptions; connections?: SessionConnections; locale: UiLocale; onOpenChanges(): void;
  canSetModel?: boolean; canSetThinking?: boolean; canSetPermission?: boolean; onSetModel?(modelRef: string): Promise<unknown>;
  onSetThinking?(thinking: string): Promise<unknown>; onSetPermission?(mode: "read-only" | "workspace-write" | "trusted-full-access" | "bypass" | "always-bypass"): Promise<unknown>; onSetFast?(fast: boolean): Promise<unknown>;
  onConnectionsChanged?(value?: SessionConnections): void }) {
  const [panel, setPanel] = useState<Panel>(null), [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const toolsButton = useRef<HTMLButtonElement>(null);
  const [optionBusy, setOptionBusy] = useState(false), [optionError, setOptionError] = useState<string | null>(null);
  const [pendingPermission, setPendingPermission] = useState<"trusted-full-access" | "bypass" | "always-bypass" | null>(null);
  // What became of an access change, shown outside the panel (Bypass closes it for its confirmation).
  const [permissionNotice, setPermissionNotice] = useState<{ tone: "success" | "info" | "error"; text: string } | null>(null);
  const open = (value: Exclude<Panel, null>) => (event: React.MouseEvent<HTMLElement>) => { setPanel(value); setAnchor(event.currentTarget); };
  const close = () => { setPanel(null); setAnchor(null); onToolsOpen(false); };
  const source = snapshot?.sourceChanges;
  const sourceCount = source?.workingTree.counts.files ?? 0;
  const permission = snapshot?.session.permissionProfile as { state?: string; value?: string | null } | undefined;
  const [permissionValue, setPermissionValue] = useState<string | null>(permission?.state === "known" ? permission.value ?? null : null);
  // A company conversation keeps its own choice: Ask first, Full access or Bypass. Read
  // again for every conversation: the next one may have the same choice, and
  // an effect keyed on the choice alone would leave the reset of the switch.
  useEffect(() => { setPermissionValue(session.managedPermission ?? (permission?.state === "known" ? permission.value ?? null : null)); },
    [session.sessionRef, session.managedPermission, permission?.state, permission?.value]);
  const snapshotContext = snapshot?.usage.context;
  const contextKnown = snapshotContext?.state === "known";
  const contextTokens = contextKnown ? snapshotContext.tokens : session.contextUsage.usedTokens;
  const contextWindow = contextKnown ? snapshotContext.contextWindow : session.contextUsage.contextWindow;
  const contextPercentValue = contextKnown ? snapshotContext.percent
    : session.contextUsage.ratio === null ? null : session.contextUsage.ratio * 100;
  const contextPercent = typeof contextPercentValue === "number" && Number.isFinite(contextPercentValue) ? `${Math.round(contextPercentValue)}%` : null;
  const activeModelRef = snapshot?.session.model.state === "known" && snapshot.session.model.value ? snapshot.session.model.value.modelRef : "";
  const activeModel = options?.models.find((model) => model.modelRef === activeModelRef) ?? (options?.models.length===1 ? options.models[0] : undefined);
  const managed = session.modelLabel === 'agent-watch-auto' || options?.models.length === 1 && options.models[0].provider === 'agent_watch_managed';
  const thinkingLevels = useMemo(() => session.managedThinkingLevels ?? activeModel?.thinkingLevels ?? (managed ? [] : ["off", "minimal", "low", "medium", "high", "xhigh", "max"]), [activeModel, session.managedThinkingLevels, managed]);
  const changeModel = async (modelRef: string) => { if (!modelRef || !onSetModel) return; setOptionBusy(true); setOptionError(null);
    try { await onSetModel(modelRef); } catch { setOptionError(localize(locale, "Chưa thể đổi model lúc này", "Could not change the model right now")); }
    finally { setOptionBusy(false); } };
  const changeThinking = async (value: string) => { if (!onSetThinking) return; setOptionBusy(true); setOptionError(null);
    try { await onSetThinking(value); } catch { setOptionError(localize(locale, "Chưa thể đổi thinking lúc này", "Could not change thinking right now")); }
    finally { setOptionBusy(false); } };
  // Fast mode of a company conversation: the row carries it only where the
  // team's Harness allows it, and a conversation starts with it off.
  const fastOn = session.managedFast === "on";
  const canFast = Boolean(managed && session.managedFast && onSetFast);
  const toggleFast = async () => {
    if (!onSetFast || optionBusy) return;
    setOptionBusy(true);
    try {
      await onSetFast(!fastOn);
      setPermissionNotice({ tone: "success", text: fastOn ? localize(locale, "Đã tắt Fast. Các lượt sau chạy tốc độ thường.", "Fast is off. The next calls run at standard speed.")
        : localize(locale, "Đã bật Fast: main agent và subagent chạy nhanh hơn trên model GPT, model khác giữ tốc độ thường; token chạy Fast tính vào quota gấp 2,5 lần. Model và mức suy luận không đổi.",
          "Fast is on: the main agent and subagents run faster on GPT models, other models keep standard speed; tokens run with Fast count 2.5 times toward the quota. Model and thinking level are unchanged.") });
    } catch (error) {
      const refused = error instanceof Error && /managed-fast-unavailable|unavailable/.test(error.message);
      setPermissionNotice({ tone: "error", text: refused ? localize(locale, "Harness của team không cho phép Fast.", "The team's Harness does not allow Fast.")
        : localize(locale, "Chưa đổi được Fast. Thử lại.", "Fast not changed. Try again.") });
    } finally { setOptionBusy(false); }
  };
  const applyPermission = async (value: "read-only" | "workspace-write" | "trusted-full-access" | "bypass" | "always-bypass") => {
    if (!onSetPermission) return;
    setOptionBusy(true); setOptionError(null);
    const name = managed ? companyAccessLabel(value, locale) : label(value, locale);
    try {
      await onSetPermission(value); setPermissionValue(value);
      // A command already waiting keeps its card: the change applies to the commands after it.
      setPermissionNotice(managed && session.liveState === "waiting-approval"
        ? { tone: "info", text: localize(locale, `Đã chuyển sang ${name}. Lệnh đang chờ vẫn cần bạn bấm Cho phép hoặc Từ chối; các lệnh sau theo ${name}.`,
          `Switched to ${name}. The command already waiting still needs Allow or Deny; the next ones follow ${name}.`) }
        : { tone: "success", text: localize(locale, `Đã chuyển sang ${name}.`, `Switched to ${name}.`) });
    } catch (error) {
      const busy = error instanceof Error && error.message === "session-runtime-busy";
      const text = busy ? localize(locale, "Chưa đổi được quyền: lượt này đang chạy. Đổi lại sau khi lượt xong.", "Access not changed: this turn is running. Change it after the turn ends.")
        : localize(locale, "Chưa đổi được quyền. Thử lại.", "Access not changed. Try again.");
      setOptionError(text); setPermissionNotice({ tone: "error", text });
    }
    finally { setOptionBusy(false); }
  };
  const changePermission = (value: "read-only" | "workspace-write" | "trusted-full-access" | "bypass" | "always-bypass") => {
    if (value === "always-bypass" && alwaysBypassAccepted()) { close(); void applyPermission(value); return; }
    if (value === "trusted-full-access" || value === "bypass" || value === "always-bypass") { close(); setPendingPermission(value); return; }
    void applyPermission(value);
  };
  const panelTitle = panel === "model" ? "Model & thinking" : panel === "context" ? "Context"
    : panel === "connections" ? localize(locale, "MCP & kết nối", "MCP & connections") : panel === "permission" ? localize(locale, "Quyền", "Access")
      : localize(locale, "Source Changes", "Source Changes");
  return <>
    <Box sx={{ display: "flex", gap: .25, flexWrap: "wrap", minWidth: 0, alignItems: "center" }}>
      <ClickAwayListener onClickAway={() => toolsOpen && panel === null && onToolsOpen(false)}><Box onKeyDown={(event) => { if (event.key === "Escape" && toolsOpen) { event.stopPropagation(); onToolsOpen(false); toolsButton.current?.focus(); } }}>
        <Tooltip title={toolsOpen ? "" : localize(locale, "Thêm: tệp, kết nối, thay đổi", "More: files, connections, changes")}>
          <IconButton ref={toolsButton} size="small" aria-label={toolsOpen ? localize(locale, "Ẩn tùy chọn", "Hide options") : localize(locale, "Thêm tùy chọn", "More options")}
            aria-expanded={toolsOpen} aria-controls="piagent-message-options" onClick={() => onToolsOpen(!toolsOpen)} sx={{ width: 30, height: 30, color: "text.secondary", bgcolor: toolsOpen ? "action.selected" : "transparent" }}>
            <AddRounded sx={{ fontSize: 20, transition: "transform .16s ease", transform: toolsOpen ? "rotate(45deg)" : "none" }} /></IconButton></Tooltip>
        <Box id="piagent-message-options" hidden={!toolsOpen} sx={{ display: toolsOpen ? "flex" : "none", flexDirection: "column", position: "absolute", left: 8, bottom: 46, zIndex: 4, minWidth: 220, maxWidth: "calc(100% - 16px)", p: .75,
          border: 1, borderColor: "divider", borderRadius: 2, bgcolor: "background.paper", boxShadow: "0 8px 28px -12px rgb(0 0 0 / .35)" }}>
          {attach}
          <ToolItem onClick={open("connections")} icon={<HubOutlined />} count={connections?.summary.configured} text={localize(locale, "MCP & kết nối", "MCP & connections")}
            title={(connections?.summary.configured ?? 0) > 0 ? localize(locale, `MCP & kết nối · ${connections?.summary.configured}`, `MCP & connections · ${connections?.summary.configured}`) : localize(locale, "MCP & kết nối", "MCP & connections")} />
          <ToolItem onClick={open("changes")} icon={<DifferenceOutlined />} count={sourceCount} text={localize(locale, "Thay đổi", "Changes")} title={`Source Changes${sourceCount ? ` · ${sourceCount}` : ""}`} />
          {contextPercent === null && <ToolItem onClick={open("context")} icon={<DataUsageRounded />} text="Context" title="Context" />}
          {canFast && !fastOn && <ToolItem onClick={() => { onToolsOpen(false); void toggleFast(); }} icon={<BoltRounded />} text={fastLabel(false, locale)}
            title={localize(locale, "Bật Fast: trả lời nhanh hơn, token tính vào quota gấp 2,5 lần", "Turn Fast on: faster answers, tokens count 2.5 times toward the quota")} />}
          {managed && (session.managedHelpers?.maximum ?? 2) > 0 && <Typography variant="caption" color="textDisabled" title={localize(locale,
            "Subagent đang chạy trong phiên này; Studio giới hạn tổng số theo thành viên.", "Subagents running in this session; Studio caps the total per member.")}
            sx={{ px: 1.25, py: .75 }}>{localize(locale, "Subagent", "Subagents")} {session.managedHelpers?.active ?? 0}/{session.managedHelpers?.maximum ?? 2}</Typography>}
        </Box></Box></ClickAwayListener>
      <ComposerControl active={panel === "model"} onClick={open("model")}
        label={`${(managed ? "agent-watch-auto" : session.modelLabel) ?? localize(locale, "Model session", "Session model")} · ${
          session.thinkingLevel === "unknown" || thinkingLevels.length > 0 && !thinkingLevels.includes(session.thinkingLevel) ? "—" : label(session.thinkingLevel, locale)}`}
        title={managed ? 'agent-watch-auto · Thinking' : localize(locale, "Đổi model và mức suy luận", "Change model and thinking level")} />
      <ComposerControl active={panel === "permission"} onClick={open("permission")} tone={permissionValue === "always-bypass" || permissionValue === "bypass" ? "error" : permissionValue === "trusted-full-access" ? "warning" : undefined}
        label={managed ? companyAccessLabel(permissionValue, locale) : permissionValue ? label(permissionValue, locale) : localize(locale, "Quyền", "Access")}
        title={localize(locale, "Đổi quyền truy cập", "Change access level")} />
      {canFast && fastOn && <ComposerControl active={false} tone="warning" onClick={() => void toggleFast()} icon={<BoltRounded />} label={fastLabel(true, locale)}
        title={localize(locale, "Fast đang bật: bấm để tắt (về tốc độ thường). Token tính vào quota gấp 2,5 lần.", "Fast is on: click to turn it off (standard speed). Tokens count 2.5 times toward the quota.")} />}
      {contextPercent && <ComposerControl active={panel === "context"} onClick={open("context")} icon={<ContextRing percent={contextPercentValue as number} />} title={`Context · ${contextPercent}`} />}
    </Box>
    <Popover open={panel !== null} anchorEl={anchor} onClose={close} anchorOrigin={{ vertical: "top", horizontal: "left" }}
      transformOrigin={{ vertical: "bottom", horizontal: "left" }}
      slotProps={{ paper: { sx: { width: 330, maxWidth: "calc(100vw - 24px)", p: 1.5 } } }}>
      <Typography sx={{ px: .5, pb: 1, fontWeight: 600 }}>{panelTitle}</Typography><Divider />
      {panel === "model" && <Stack sx={{ px: .5, pt: 1 }} spacing={1.25}>
        {managed ? <Box><Typography>agent-watch-auto</Typography><Stat name="Context" value={contextWindow ? new Intl.NumberFormat().format(contextWindow) : '—'} /></Box> : <Box><Typography variant="caption" color="textSecondary">Model</Typography><Select fullWidth size="small" value={activeModelRef}
          disabled={!canSetModel || optionBusy || session.liveState === "running"} onChange={(event) => void changeModel(event.target.value)} sx={{ mt: .5 }}>
          {(options?.models ?? []).map((model) => <MenuItem key={model.modelRef} value={model.modelRef}>{model.displayName}</MenuItem>)}</Select></Box>}
        <Box><Typography variant="caption" color="textSecondary">Thinking</Typography><Select fullWidth size="small" inputProps={{"aria-label":"Thinking"}} value={session.thinkingLevel === "unknown" ? "" : session.thinkingLevel}
          disabled={!canSetThinking || optionBusy || session.liveState === "running"} onChange={(event) => void changeThinking(event.target.value)} sx={{ mt: .5 }}>
          {thinkingLevels.map((value) => <MenuItem key={value} value={value}>{label(value, locale)}</MenuItem>)}</Select></Box>
        {optionError && <Typography role="status" color="error" variant="caption">{optionError}</Typography>}
      </Stack>}
      {panel === "context" && <Box sx={{ px: .5, pt: .75 }}><Stat name={localize(locale, "Đã dùng", "Used")} value={contextPercent ?? "—"} />
        <Stat name="Tokens" value={contextTokens === null ? "—" : new Intl.NumberFormat().format(contextTokens)} />
        <Stat name="Window" value={contextWindow === null ? "—" : new Intl.NumberFormat().format(contextWindow)} /></Box>}
      {panel === "connections" && <List dense disablePadding sx={{ pt: .5 }}>{(connections?.connections ?? []).map((connection) => <ListItem key={connection.connectionRef}
        sx={{ alignItems: "center", gap: .5 }}>
        <ListItemIcon sx={{ minWidth: 38 }}><ServiceIcon name={connection.name} size={28} /></ListItemIcon>
        <ListItemText primary={connection.name} secondary={mcpConnectionSubtitle(connection, locale)} />
        <McpConnectionActions compact sessionRef={session.sessionRef} connection={connection} onChanged={(value) => onConnectionsChanged?.(value)} /></ListItem>)}
        {connections && connections.connections.length === 0 && <ListItem><ListItemText primary={localize(locale, "Chưa có MCP", "No MCP configured")} /></ListItem>}
        {!connections && <ListItem><ListItemText primary={localize(locale, "Đang đọc…", "Loading…")} /></ListItem>}</List>}
      {panel === "permission" && <Stack sx={{ px: .5, pt: 1 }} spacing={.75}>{(managed ? ["workspace-write", "trusted-full-access", ...(session.managedBypass ? ["bypass"] as const : []), "always-bypass"] as const : ["read-only", "workspace-write", "trusted-full-access", "bypass", "always-bypass"] as const).map((value) =>
        <Button key={value} variant={permissionValue === value ? "contained" : "outlined"} color={value === "bypass" || value === "always-bypass" ? "error" : value === "trusted-full-access" ? "warning" : "primary"}
          disabled={!canSetPermission || optionBusy || !managed && session.liveState === "running"} onClick={() => changePermission(value)} sx={{ justifyContent: "flex-start" }}>
          {managed ? companyAccessLabel(value, locale) : label(value, locale)}</Button>)}{optionError && <Typography role="status" color="error" variant="caption">{optionError}</Typography>}</Stack>}
      {panel === "changes" && <Box sx={{ px: .5, pt: .75 }}><Stat name={localize(locale, "Task changes", "Task changes")} value={String(source?.task?.counts.files ?? 0)} />
        <Stat name={localize(locale, "Working tree", "Working tree")} value={String(source?.workingTree.counts.files ?? 0)} />
        <Stat name={localize(locale, "Staged", "Staged")} value={String(source?.staged.counts.files ?? 0)} />
        <Button fullWidth variant="outlined" startIcon={<DifferenceOutlined />} sx={{ mt: 1 }} onClick={() => { close(); onOpenChanges(); }}>
          {localize(locale, "Mở Source Changes", "Open Source Changes")}</Button></Box>}
    </Popover>
    <ActionConfirmationDialog open={pendingPermission !== null} title={pendingPermission === "always-bypass" ? localize(locale, "Bật Always bypass?", "Turn on Always bypass?") : pendingPermission === "bypass" ? localize(locale, "Bật Bypass?", "Turn on Bypass?") : localize(locale, "Bật toàn quyền?", "Enable full access?")}
      description={pendingPermission === "always-bypass" ? alwaysBypassDetail(locale) : pendingPermission === "bypass" ? (managed ? companyBypassDetail(locale) : personalBypassDetail(locale)) : managed ? companyFullAccessDetail(locale) : localize(locale, "Session này sẽ được phép đọc, sửa file và chạy command trong phạm vi runtime. Các thao tác xóa hoặc gửi dữ liệu ra ngoài vẫn cần xác nhận riêng.",
        "This session will be allowed to read and edit files and run commands within the runtime. Destructive actions and external data transfers still require separate confirmation.")}
      cancelLabel={localize(locale, "Hủy", "Cancel")} confirmLabel={pendingPermission === "always-bypass" ? localize(locale, "Bật Always bypass", "Turn on Always bypass") : pendingPermission === "bypass" ? localize(locale, "Bật Bypass", "Turn on Bypass") : localize(locale, "Bật toàn quyền", "Enable full access")}
      onCancel={() => setPendingPermission(null)} onConfirm={() => { const mode = pendingPermission; setPendingPermission(null); if (mode === "always-bypass") acceptAlwaysBypass(); if (mode) void applyPermission(mode); }} />
    <Snackbar open={permissionNotice !== null} autoHideDuration={permissionNotice?.tone === "success" ? 4000 : 12000} onClose={() => setPermissionNotice(null)}
      anchorOrigin={{ vertical: "top", horizontal: "center" }}><Alert severity={permissionNotice?.tone ?? "info"} variant="filled" onClose={() => setPermissionNotice(null)}
      role={permissionNotice?.tone === "error" ? "alert" : "status"}>{permissionNotice?.text}</Alert></Snackbar>
  </>;
}

// A company conversation's access: Ask first (every command that leaves the
// sandbox), Full access (asks about the handoff and destructive steps) or
// Bypass (asks only about the handoff) or Always bypass (no sandbox, asks nothing).
export function companyAccessLabel(value: string | null | undefined, locale: UiLocale) {
  return value === "always-bypass" ? "Always bypass" : value === "bypass" ? "Bypass" : value === "trusted-full-access" ? localize(locale, "Toàn quyền", "Full access") : localize(locale, "Hỏi trước", "Ask first");
}
// What Bypass still asks in every session: the handoff
// (runtime/policy/handoff-policy.mjs).
const HANDOFF_VI = "git push, tạo hoặc merge pull request, publish, deploy, ssh và tool cloud, upload, công cụ MCP ghi ra ngoài";
const HANDOFF_EN = "git push, creating or merging a pull request, publish, deploy, ssh and cloud tools, uploads, MCP tools that write outside";
// A personal conversation's Bypass: the work runs; the handoff is still asked.
export function personalBypassDetail(locale: UiLocale) {
  return localize(locale, `Việc làm chạy luôn, không hỏi, không chặn trong cuộc trò chuyện personal này: xoá, file được bảo vệ, lệnh trên máy đều chạy. Việc bàn giao ra ngoài vẫn hỏi: ${HANDOFF_VI}. Output vẫn được che secret và /undo vẫn hoàn tác được từng lượt. Cuộc trò chuyện company theo công tắc Bypass trong Harness của Studio.`,
    `The work runs without questions or blocks in this personal conversation: deletes, protected files and commands on this machine all run. The handoff is still asked: ${HANDOFF_EN}. Output is still redacted and /undo can still revert each turn. Company conversations follow the Bypass switch of the Studio Harness.`);
}
// A company conversation's Bypass, where the team's Harness allows it.
export function companyBypassDetail(locale: UiLocale) {
  return localize(locale, `Việc làm chạy luôn, không hỏi: lệnh cần internet, Docker, simulator, lệnh trên máy, migration. Việc bàn giao ra ngoài vẫn hỏi: ${HANDOFF_VI}; lệnh trên máy đụng tới thông tin đăng nhập cũng hỏi. Lệnh thường vẫn chạy trong sandbox, output vẫn che secret và /undo vẫn hoàn tác được. Admin Studio có thể tắt Bypass trong Harness.`,
    `The work runs without asking: commands that need the internet, Docker, the simulator or this machine, migrations. The handoff is still asked: ${HANDOFF_EN}; a command on this machine that reaches credentials is asked too. Plain commands still run in the sandbox, output is still redacted and /undo still works. A Studio administrator can turn Bypass off in the Harness.`);
}
// Always bypass, in any conversation: the member's decision, after this warning.
export function alwaysBypassDetail(locale: UiLocale) {
  return localize(locale, "Cảnh báo, quyền này do bạn quyết định. Không còn sandbox: mọi lệnh chạy thẳng trên máy bằng quyền của bạn, gồm cả internet, MCP, deploy, xoá và đọc thông tin đăng nhập, không hỏi. Chỉ hỏi khi commit, push code và khi xoá đường dẫn quan trọng (như rm -rf ~); khi plan còn bước chưa làm, commit và push được để tới cuối, hỏi một lần; bạn dặn trong tin nhắn là chạy liên tục, không cần hỏi thì commit và push không hỏi tới hết cuộc trò chuyện. Agent có thể gửi secret ra ngoài hay xoá file khác mà bạn không được hỏi, kể cả khi bị một trang web hay file lừa. Output vẫn che secret và /undo vẫn hoàn tác được file trong project.",
    "Warning: this access is your decision. No sandbox: every command runs directly on this machine as you, the internet, MCP, deploys, deletes and credentials included, without asking. Only committing and pushing code and removing a critical path (such as rm -rf ~) are asked; while the plan has steps left, commit and push wait for its end and are asked once, and once you write that it should run on without asking, they are not asked for the rest of the conversation. The agent can send secrets out or delete other files unasked, even when a web page or file tricks it. Output is still redacted and /undo still reverts project files.");
}
export function companyFullAccessDetail(locale: UiLocale) {
  return localize(locale,
    `Lệnh cần internet hoặc Docker (cài package, tải file, test có server hay browser) chạy luôn, không hỏi. Vẫn hỏi việc bàn giao (${HANDOFF_VI}), migration database, xóa mà không rõ đích, sudo, và từng lệnh chạy trên máy ngoài sandbox.`,
    `Commands that need the internet or Docker (package installs, downloads, tests with a server or browser) run without asking. You are still asked about the handoff (${HANDOFF_EN}), database migrations, deletes whose target is unknown, sudo, and each command on this machine outside the sandbox.`);
}
