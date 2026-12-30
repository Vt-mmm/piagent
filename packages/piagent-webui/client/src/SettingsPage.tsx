import { alwaysBypassDetail, companyBypassDetail, companyFullAccessDetail, personalBypassDetail } from "./SessionComposerControls.tsx";
import { THEME_PRESETS } from "./theme-presets.ts";
import { useEffect, useMemo, useState } from "react";
import DarkModeRounded from "@mui/icons-material/DarkModeRounded";
import ImageRounded from "@mui/icons-material/ImageRounded";
import LanguageRounded from "@mui/icons-material/LanguageRounded";
import LightModeRounded from "@mui/icons-material/LightModeRounded";
import NotificationsNoneRounded from "@mui/icons-material/NotificationsNoneRounded";
import SecurityRounded from "@mui/icons-material/SecurityRounded";
import TravelExploreRounded from "@mui/icons-material/TravelExploreRounded";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";
import Divider from "@mui/material/Divider";
import Paper from "@mui/material/Paper";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import Stack from "@mui/material/Stack";
import Switch from "@mui/material/Switch";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import Typography from "@mui/material/Typography";

import type { PiagentWebUICanonicalSnapshotV1 } from "../../contracts/generated/snapshot-v1.ts";
import type { SessionRow } from "../../contracts/generated/session-catalog-v1.ts";
import type { PiagentGatewayCapabilityHandshakeV1 } from "../../contracts/generated/gateway-capabilities-v1.ts";
import { readProviderAuthCatalog, readSessionConnections, readSessionCreationOptions, type ProviderAuthCatalog,
  type SessionConnections, type SessionCreationOptions } from "./api.ts";
import { ProviderAccounts } from "./ProviderAccounts.tsx";
import { McpConnectionActions, mcpConnectionSubtitle } from "./McpConnectionActions.tsx";
import { ServiceIcon } from "./ServiceIcon.tsx";
import { ActionConfirmationDialog } from "./ActionConfirmationDialog.tsx";
import { acceptAlwaysBypass, alwaysBypassAccepted, label } from "./view-model.ts";
import { localize, useUiPreferences, type UiLocale } from "./ui-preferences.tsx";
import { RuntimeControlsPanel } from "./RuntimeControlsPanel.tsx";

export type { SettingsSection } from "./SettingsNavigation.tsx";
import { SettingsNavigation, ShortcutSettings, type SettingsSection } from "./SettingsNavigation.tsx";
import { UpdateSettings } from "./UpdateSettings.tsx";
import { desktopNoticeState, setDesktopNotice } from "./desktop-notice.ts";

function number(value: number | null | undefined, locale: UiLocale): string {
  return value === null || value === undefined ? "—" : new Intl.NumberFormat(locale === "vi" ? "vi-VN" : "en-US").format(value);
}

function Title({ children }: { children: React.ReactNode }) {
  return <Typography component="h1" variant="h1" sx={{ mb: 3 }}>{children}</Typography>;
}

function SettingRow({ icon, title, detail, action }: { icon: React.ReactNode; title: string; detail?: string; action: React.ReactNode }) {
  return <Stack direction={{ xs: "column", sm: "row" }} sx={{ alignItems: { sm: "center" }, justifyContent: "space-between", gap: 2, p: 2.25 }}>
    <Stack direction="row" spacing={1.4} sx={{ alignItems: "center" }}>{icon}<Box><Typography sx={{ fontWeight: 650 }}>{title}</Typography>
      {detail && <Typography variant="body2" color="text.secondary">{detail}</Typography>}</Box></Stack>{action}</Stack>;
}

// Hidden where the browser has no desktop notifications.
function DesktopNoticeRow({ locale }: { locale: UiLocale }) {
  const [state, setState] = useState(desktopNoticeState), title = localize(locale, "Thông báo trên máy", "Desktop notifications");
  if (state === "unsupported") return null;
  return <><Divider /><SettingRow icon={<NotificationsNoneRounded color="primary" />} title={title}
    detail={state === "blocked" ? localize(locale, "Trình duyệt đang chặn. Mở lại quyền thông báo cho trang này rồi tải lại.", "The browser blocks them. Allow notifications for this page, then reload.")
      : localize(locale, "Báo khi agent xong hoặc cần bạn duyệt, lúc bạn đang ở cửa sổ khác.", "Tells you when an agent finishes or needs you while you are in another window.")}
    action={<Switch checked={state === "on"} disabled={state === "blocked"} slotProps={{ input: { "aria-label": title } }}
      onChange={(_, on) => void setDesktopNotice(on).then(setState)} />} /></>;
}

function GeneralSettings() {
  const { locale, colorMode, themeId, setLocale, setColorMode, setThemeId } = useUiPreferences();
  return <><Title>{localize(locale, "Giao diện", "Appearance")}</Title><Paper variant="outlined" sx={{ borderRadius: 2, overflow: "hidden" }}>
    <SettingRow icon={<LanguageRounded color="primary" />} title={localize(locale, "Ngôn ngữ", "Language")}
      detail={localize(locale, "Ngôn ngữ của giao diện. Agent trả lời theo ngôn ngữ bạn nhắn.", "The interface language. The agent answers in the language you write.")}
      action={<ToggleButtonGroup exclusive size="small" value={locale} onChange={(_, value) => value && setLocale(value)}>
        <ToggleButton value="vi">VI</ToggleButton><ToggleButton value="en">EN</ToggleButton></ToggleButtonGroup>} />
    <Divider /><SettingRow icon={colorMode === "dark" ? <DarkModeRounded color="primary" /> : <LightModeRounded color="primary" />}
      title={localize(locale, "Chủ đề", "Theme")} detail={localize(locale, "Sáng hoặc tối, lưu trên trình duyệt này.", "Light or dark, kept in this browser.")} action={<ToggleButtonGroup exclusive size="small" value={colorMode}
        onChange={(_, value) => value && setColorMode(value)}><ToggleButton value="light">{localize(locale, "Sáng", "Light")}</ToggleButton>
        <ToggleButton value="dark">{localize(locale, "Tối", "Dark")}</ToggleButton></ToggleButtonGroup>} />
    <DesktopNoticeRow locale={locale} />
    <Divider /><Box sx={{ p: 2 }}><Typography sx={{ fontWeight: 600 }}>{localize(locale, "Chủ đề màu", "Color theme")}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>{localize(locale, "Đổi màu giao diện, editor và terminal.", "Colours for the interface, the editor and the terminal.")}</Typography>
      <Box role="radiogroup" aria-label={localize(locale, "Chủ đề màu", "Color theme")} sx={{ display: "grid", gap: 1, gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))" }}>
        {THEME_PRESETS.map(preset => <Box key={preset.id} component="button" type="button" role="radio" aria-checked={preset.id === themeId} onClick={() => setThemeId(preset.id)}
          sx={{ textAlign: "left", p: 1, cursor: "pointer", font: "inherit", color: preset.text, bgcolor: preset.paper, borderRadius: 2,
            border: 2, borderColor: preset.id === themeId ? "primary.main" : preset.divider, outlineOffset: 2 }}>
          <Box sx={{ display: "flex", gap: .5, mb: .75 }}>{[preset.background, preset.primary, preset.secondary, preset.syntax.keyword, preset.syntax.string, preset.warning].map((color, index) =>
            <Box key={index} aria-hidden sx={{ width: 14, height: 14, borderRadius: "50%", bgcolor: color, border: 1, borderColor: preset.divider }} />)}</Box>
          <Box component="span" sx={{ fontSize: 13, fontWeight: 500 }}>{preset.label}</Box>
        </Box>)}
      </Box></Box>
  </Paper></>;
}

function AgentCapabilityCards({ options, snapshot, activeModel, observedProvider }: { options?: SessionCreationOptions;
  snapshot?: PiagentWebUICanonicalSnapshotV1; activeModel?: SessionCreationOptions["models"][number]; observedProvider?: string | null }) {
  const { locale } = useUiPreferences(), web = options?.webSearch;
  const attachment = snapshot?.capabilities.capabilities.attachments;
  const attachmentVision = attachment?.status === "available" ? attachment.kinds.some((kind) => kind === "image") : null;
  const observedModel = snapshot?.session.model.state === "known" ? snapshot.session.model.value : null;
  const observedVision = observedModel ? observedModel.inputCapabilities.some((kind) => kind === "image") : null;
  const vision = activeModel?.imageInput ?? observedVision ?? attachmentVision;
  const provider = activeModel?.provider ?? observedProvider ?? null, codexVision = provider === "openai-codex";
  const cards = [{
    key: "search", icon: <TravelExploreRounded color="primary" />,
    title: web?.route === "codex-first" ? "Codex Web Search" : localize(locale, "Tìm kiếm web", "Web search"),
    detail: web?.route === "codex-first" ? localize(locale,
      "Dùng đăng nhập Codex của Pi; tự chuyển sang Exa khi Codex Search không khả dụng.",
      "Uses Pi's Codex sign-in and falls back to Exa when Codex Search is unavailable.") : web?.state === "configured" ? localize(locale,
      "Route tự động đang hoạt động; kết nối Codex để ưu tiên native Web Search.",
      "Automatic routing is configured; connect Codex to prefer native Web Search.") : localize(locale,
      "Chưa tìm thấy tích hợp web search trong Pi runtime.", "The Pi runtime web-search integration was not found."),
    status: web?.route === "codex-first" ? localize(locale, "Ưu tiên Codex", "Codex first") : web?.state === "configured"
      ? localize(locale, "Đã cấu hình", "Configured") : localize(locale, "Chưa có", "Unavailable"),
    ready: web?.state === "configured"
  }, {
    key: "vision", icon: <ImageRounded color="primary" />,
    title: codexVision ? "Codex Vision" : localize(locale, "Vision của model", "Model vision"),
    detail: vision === true ? localize(locale,
      "Ảnh đính kèm được gửi trực tiếp cho model của session hiện tại.",
      "Image attachments are sent directly to the current session model.") : vision === false ? localize(locale,
      "Model hiện tại chỉ nhận text; hãy chọn model hỗ trợ image input.",
      "The current model is text-only; select a model that supports image input.") : localize(locale,
      "Runtime chưa công bố image-input capability của model hiện tại.",
      "The runtime has not reported the current model's image-input capability."),
    status: vision === true ? localize(locale, "Đang dùng", "Active") : vision === false
      ? localize(locale, "Không hỗ trợ", "Unsupported") : localize(locale, "Chưa rõ", "Unknown"),
    ready: vision === true
  }];
  return <><Typography variant="h2" sx={{ mt: 3, mb: .5 }}>{localize(locale, "Tìm kiếm & hình ảnh", "Search & vision")}</Typography>
    <Typography variant="body2" color="text.secondary" sx={{ mb: 1.25 }}>{localize(locale,
      "Capability thực tế của Pi runtime và model đang chọn.", "Capabilities reported by the Pi runtime and selected model.")}</Typography>
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "repeat(2,minmax(0,1fr))" }, gap: 1 }}>
      {cards.map((card) => <Paper variant="outlined" key={card.key} sx={{ p: 1.75, borderRadius: 1 }}><Stack direction="row" spacing={1.25} sx={{ alignItems: "flex-start" }}>
        <Box sx={{ width: 36, height: 36, display: "grid", placeItems: "center", borderRadius: 1, bgcolor: "action.selected", flex: "0 0 auto" }}>{card.icon}</Box>
        <Box sx={{ flex: 1, minWidth: 0 }}><Typography sx={{ fontWeight: 650 }}>{card.title}</Typography>
          <Typography variant="body2" color="text.secondary">{card.detail}</Typography></Box>
        <Chip size="small" color={card.ready ? "success" : "default"} variant="outlined" label={card.status} /></Stack></Paper>)}
    </Box></>;
}

function ModelSettings({ options, auth, refreshAuth, session, snapshot, onSetModel, onSetThinking }: { options?: SessionCreationOptions; auth?: ProviderAuthCatalog;
  refreshAuth(): Promise<void>; session?: SessionRow; snapshot?: PiagentWebUICanonicalSnapshotV1;
  onSetModel?(modelRef: string): Promise<unknown>; onSetThinking?(thinking: string): Promise<unknown> }) {
  const { locale } = useUiPreferences();
  const [changing, setChanging] = useState(false), [changeError, setChangeError] = useState<string | null>(null);
  const observedModel = snapshot?.session.model.state === "known" ? snapshot.session.model.value : null;
  const providers = useMemo(() => {
    const grouped = new Map<string, SessionCreationOptions["models"]>();
    for (const model of options?.models ?? []) grouped.set(model.provider, [...(grouped.get(model.provider) ?? []), model]);
    return [...grouped.entries()];
  }, [options]);
  const activeModelRef = observedModel?.modelRef ?? "";
  const activeModel = options?.models.find((value) => value.modelRef === activeModelRef);
  const modelValue = activeModel ? activeModelRef : "";
  const modelDisplay = observedModel?.displayName ?? session?.modelLabel ?? "—";
  const thinkingLevels = session?.managedThinkingLevels ?? activeModel?.thinkingLevels ?? ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
  const change = async (run: (() => Promise<unknown>) | undefined) => { if (!run) return; setChanging(true); setChangeError(null);
    try { await run(); } catch { setChangeError(localize(locale, "Chưa thể áp dụng thay đổi", "Could not apply this change")); }
    finally { setChanging(false); } };
  return <><Title>{localize(locale, "Nhà cung cấp & model", "Providers & models")}</Title>
    {session && <Paper variant="outlined" sx={{ p: 2.25, borderRadius: 1, mb: 2 }}><Stack direction="row" spacing={1.25} sx={{ alignItems: "center", mb: 2 }}>
      <ServiceIcon name={observedModel?.provider ?? session.modelLabel ?? "model"} size={38} /><Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography sx={{ fontWeight: 650 }}>{localize(locale, "Model của session hiện tại", "Current session model")}</Typography>
        <Typography variant="body2" color="text.secondary" noWrap>{modelDisplay} · {label(session.thinkingLevel, locale)}</Typography></Box>
      <Chip size="small" variant="outlined" label={localize(locale, "Đang dùng", "In use")} /></Stack>
      <Stack direction={{ xs: "column", md: "row" }} spacing={1.5}>
      <Box sx={{ flex: 1 }}><Typography variant="caption" color="text.secondary">Model</Typography><Select fullWidth size="small" value={modelValue} displayEmpty
        renderValue={(value) => value ? options?.models.find((model) => model.modelRef === value)?.displayName ?? modelDisplay : modelDisplay}
        disabled={changing || !onSetModel || session.liveState === "running"} onChange={(event) => void change(() => onSetModel?.(event.target.value) ?? Promise.resolve())} sx={{ mt: .5 }}>
        {(options?.models ?? []).map((model) => <MenuItem key={model.modelRef} value={model.modelRef}>{model.displayName}</MenuItem>)}</Select></Box>
      <Box sx={{ width: { md: 220 } }}><Typography variant="caption" color="text.secondary">Thinking</Typography><Select fullWidth size="small"
        value={session.thinkingLevel === "unknown" ? "off" : session.thinkingLevel} disabled={changing || !onSetThinking || session.liveState === "running"}
        onChange={(event) => void change(() => onSetThinking?.(event.target.value) ?? Promise.resolve())} sx={{ mt: .5 }}>
        {thinkingLevels.map((value) => <MenuItem key={value} value={value}>{label(value, locale)}</MenuItem>)}</Select></Box></Stack>
      {changeError && <Typography role="status" color="error" variant="caption" sx={{ mt: 1 }}>{changeError}</Typography>}</Paper>}
    <AgentCapabilityCards options={options} snapshot={snapshot} activeModel={activeModel} observedProvider={observedModel?.provider} />
    <Typography variant="h2" sx={{ mt: 3, mb: .5 }}>{localize(locale, "Kết nối nhà cung cấp", "Provider connections")}</Typography>
    <Typography variant="body2" color="text.secondary" sx={{ mb: 1.25 }}>{localize(locale,
      "Kết nối tài khoản để mở khóa model tương ứng.", "Connect an account to make its models available.")}</Typography>
    <ProviderAccounts catalog={auth} refresh={refreshAuth} />
    <Typography variant="h2" sx={{ mt: 3, mb: .5 }}>{localize(locale, "Danh mục model", "Model catalog")}</Typography>
    <Typography variant="body2" color="text.secondary" sx={{ mb: 1.25 }}>{localize(locale,
      "Các model hiện có từ những provider đã xác thực.", "Models currently available from authenticated providers.")}</Typography>
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", lg: "repeat(2,minmax(0,1fr))" }, gap: 1 }}>
      {providers.map(([provider, models]) => <Paper variant="outlined" key={provider} sx={{ p: 1.5, borderRadius: 1 }}><Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
        <ServiceIcon name={provider} size={32} /><Box sx={{ flex: 1, minWidth: 0 }}><Typography noWrap sx={{ fontWeight: 650, textTransform: "capitalize" }}>{provider}</Typography>
          <Typography variant="body2" color="text.secondary">{models.length} model</Typography></Box><Chip size="small" color="success" variant="outlined" label={localize(locale, "Sẵn sàng", "Ready")} /></Stack>
        <Box sx={{ display: "flex", gap: .6, mt: 1.25, flexWrap: "wrap" }}>{models.slice(0, 6).map((model) => <Chip key={model.modelRef} size="small" variant="outlined" label={model.displayName} />)}
          {models.length > 6 && <Chip size="small" variant="outlined" label={`+${models.length - 6}`} />}</Box></Paper>)}</Box>
    {options && providers.length === 0 && <Typography color="text.secondary">{localize(locale, "Chưa có model đã xác thực", "No authenticated models")}</Typography>}
  </>;
}

function ConnectionSettings({ value, loading, sessionRef, onChanged }: { value?: SessionConnections; loading: boolean; sessionRef?: string;
  onChanged(value?: SessionConnections): void }) {
  const { locale } = useUiPreferences();
  return <><Title>{localize(locale, "MCP & kết nối", "MCP & connections")}</Title>
    {loading ? <CircularProgress size={22} /> : <Stack spacing={1}>
      {(value?.connections ?? []).map((connection) => <Paper variant="outlined" key={connection.connectionRef} sx={{ p: 1.75, borderRadius: 1 }}>
        <Stack direction="row" sx={{ alignItems: "center", gap: 1.25 }}><ServiceIcon name={connection.name} size={38} /><Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography noWrap sx={{ fontWeight: 650 }}>{connection.name}</Typography><Typography variant="body2" color="text.secondary">{mcpConnectionSubtitle(connection, locale)}</Typography></Box>
          {sessionRef ? <McpConnectionActions sessionRef={sessionRef} connection={connection} onChanged={onChanged} />
            : <Chip size="small" variant="outlined" label={localize(locale, "Đã cấu hình", "Configured")} />}</Stack></Paper>)}
      {!value?.connections.length && <Typography color="text.secondary">{localize(locale, "Chưa có MCP trong project này", "No MCP configured for this project")}</Typography>}
    </Stack>}
  </>;
}

function PermissionSettings({ snapshot, session, onSetPermission }: { snapshot?: PiagentWebUICanonicalSnapshotV1; session?: SessionRow;
  onSetPermission?(mode: "read-only" | "workspace-write" | "trusted-full-access" | "bypass" | "always-bypass"): Promise<unknown> }) {
  const { locale } = useUiPreferences();
  const permission = snapshot?.session.permissionProfile as { state?: string; value?: string | null } | undefined;
  const [value, setValue] = useState<string | null>(permission?.state === "known" ? permission.value ?? null : null);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const [pendingPermission, setPendingPermission] = useState<"trusted-full-access" | "bypass" | "always-bypass" | null>(null);
  // A company conversation's choice is on its row (Ask first, Full access or Bypass).
  useEffect(() => { setValue(session?.managedPermission ?? (permission?.state === "known" ? permission.value ?? null : null)); },
    [session?.sessionRef, session?.managedPermission, permission?.state, permission?.value]);
  const apply = async (mode: "read-only" | "workspace-write" | "trusted-full-access" | "bypass" | "always-bypass") => {
    if (!onSetPermission) return;
    setBusy(true); setError(null);
    try { await onSetPermission(mode); setValue(mode); }
    catch { setError(localize(locale, "Chưa thể đổi quyền lúc này", "Could not change access right now")); }
    finally { setBusy(false); }
  };
  const change = (mode: "read-only" | "workspace-write" | "trusted-full-access" | "bypass" | "always-bypass") => {
    if (mode === "always-bypass" && alwaysBypassAccepted()) { void apply(mode); return; }
    if (mode === "trusted-full-access" || mode === "bypass" || mode === "always-bypass") { setPendingPermission(mode); return; }
    void apply(mode);
  };
  const choices = [
    { mode: "read-only" as const, detail: localize(locale, "Chỉ xem session, task và source; không thay đổi project.", "Inspect the session, task, and source without changing the project.") },
    { mode: "workspace-write" as const, detail: localize(locale, "Đọc, sửa file và chạy command trong project; thao tác nhạy cảm vẫn cần xác nhận.", "Read and edit project files and run commands; sensitive actions still require confirmation.") },
    { mode: "trusted-full-access" as const, detail: session?.managed ? companyFullAccessDetail(locale) : localize(locale, "Quyền rộng hơn trong runtime; xóa hoặc gửi dữ liệu ra ngoài vẫn cần xác nhận riêng.", "Broader runtime access; deleting or sending data externally still requires separate confirmation.") },
    ...(!session?.managed || session.managedBypass ? [{ mode: "bypass" as const, detail: session?.managed ? companyBypassDetail(locale) : personalBypassDetail(locale) }] : []),
    { mode: "always-bypass" as const, detail: alwaysBypassDetail(locale) }
  ];
  return <><Title>{localize(locale, "Quyền truy cập", "Access")}</Title><Typography variant="h2" sx={{ mb: .5 }}>
    {localize(locale, "Hồ sơ quyền", "Permission profile")}</Typography><Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
      {localize(locale, "Áp dụng cho session hiện tại.", "Applies to the current session.")}</Typography>
    <Paper variant="outlined" sx={{ borderRadius: 2, overflow: "hidden" }}>{choices.map((choice, index) => <Box key={choice.mode}>
      <SettingRow icon={<SecurityRounded color={choice.mode === "bypass" || choice.mode === "always-bypass" ? "error" : choice.mode === "trusted-full-access" ? "warning" : "primary"} />}
        title={label(choice.mode, locale)} detail={choice.detail}
        action={<Button size="small" variant={value === choice.mode ? "contained" : "outlined"}
          color={choice.mode === "bypass" || choice.mode === "always-bypass" ? "error" : choice.mode === "trusted-full-access" ? "warning" : "primary"}
          aria-pressed={value === choice.mode} disabled={busy || !session || !onSetPermission || session.liveState === "running"}
          onClick={() => change(choice.mode)}>{label(choice.mode, locale)}</Button>} />
      {index < choices.length - 1 && <Divider />}</Box>)}</Paper>
    {error && <Typography role="status" color="error" variant="caption" sx={{ mt: 1 }}>{error}</Typography>}
    <ActionConfirmationDialog open={pendingPermission !== null} title={pendingPermission === "always-bypass" ? localize(locale, "Bật Always bypass?", "Turn on Always bypass?") : pendingPermission === "bypass" ? localize(locale, "Bật Bypass?", "Turn on Bypass?") : localize(locale, "Bật toàn quyền?", "Enable full access?")}
      description={pendingPermission === "always-bypass" ? alwaysBypassDetail(locale) : pendingPermission === "bypass" ? (session?.managed ? companyBypassDetail(locale) : personalBypassDetail(locale)) : localize(locale, "Session này sẽ được phép đọc, sửa file và chạy command trong phạm vi runtime. Các thao tác xóa hoặc gửi dữ liệu ra ngoài vẫn cần xác nhận riêng.",
        "This session will be allowed to read and edit files and run commands within the runtime. Destructive actions and external data transfers still require separate confirmation.")}
      cancelLabel={localize(locale, "Hủy", "Cancel")} confirmLabel={pendingPermission === "always-bypass" ? localize(locale, "Bật Always bypass", "Turn on Always bypass") : pendingPermission === "bypass" ? localize(locale, "Bật Bypass", "Turn on Bypass") : localize(locale, "Bật toàn quyền", "Enable full access")}
      onCancel={() => setPendingPermission(null)} onConfirm={() => { const mode = pendingPermission; setPendingPermission(null); if (mode === "always-bypass") acceptAlwaysBypass(); if (mode) void apply(mode); }} />
  </>;
}

function UsageSettings({ session, snapshot }: { session?: SessionRow; snapshot?: PiagentWebUICanonicalSnapshotV1 }) {
  const { locale } = useUiPreferences();
  const context = snapshot?.usage.context ?? (session ? { state: session.contextUsage.state, tokens: session.contextUsage.usedTokens,
    contextWindow: session.contextUsage.contextWindow, percent: session.contextUsage.ratio === null ? null : session.contextUsage.ratio * 100 } : undefined);
  const cards = [[localize(locale, "Context", "Context"), context?.percent == null ? "—" : `${Math.round(context.percent)}%`],
    ["Tokens", `${number(context?.tokens, locale)} / ${number(context?.contextWindow, locale)}`],
    [localize(locale, "Input", "Input"), number(snapshot?.usage.sessionTotal.input, locale)],
    [localize(locale, "Output", "Output"), number(snapshot?.usage.sessionTotal.output, locale)],
    [localize(locale, "Continuation", "Continuation"), number(snapshot?.continuation.remaining, locale)],
    ["Verifier", snapshot?.verification.state ?? "—"]];
  return <><Title>{localize(locale, "Usage & context", "Usage & context")}</Title><Box sx={{ display: "grid",
    gridTemplateColumns: { xs: "1fr", sm: "repeat(2,minmax(0,1fr))", lg: "repeat(3,minmax(0,1fr))" }, gap: 1 }}>
    {cards.map(([name, value]) => <Paper variant="outlined" key={name} sx={{ p: 2, borderRadius: 1 }}><Typography variant="caption" color="text.secondary">{name}</Typography>
      <Typography sx={{ mt: .6, fontSize: "1.25rem", fontWeight: 650 }}>{value}</Typography></Paper>)}</Box></>;
}

function AboutSettings({ capabilities, connection }: { capabilities?: PiagentGatewayCapabilityHandshakeV1; connection: string }) {
  const { locale } = useUiPreferences();
  const rows = [["Gateway", connection], ["Mode", capabilities?.mode ?? "unknown"], ["Protocol", capabilities?.protocol.selected ?? "—"],
    [localize(locale, "Runtime", "Runtime"), capabilities?.capabilities.sessionRuntime.status ?? "unknown"]];
  return <><Title>Piagent</Title><Paper variant="outlined" sx={{ borderRadius: 2, overflow: "hidden" }}>{rows.map(([name, value], index) => <Box key={String(name)}>
    <Stack direction="row" sx={{ px: 2.25, py: 1.6, justifyContent: "space-between", gap: 2 }}><Typography color="text.secondary">{name}</Typography>
      <Typography sx={{ fontWeight: 650 }}>{String(value)}</Typography></Stack>{index < rows.length - 1 && <Divider />}</Box>)}</Paper></>;
}

export function SettingsPage({ section, onSection, onBack, session, snapshot, capabilities, connection, onSetModel, onSetThinking, onSetPermission, onRuntimeChanged }: { section: SettingsSection;
  onSection(value: SettingsSection): void; onBack(): void; session?: SessionRow; snapshot?: PiagentWebUICanonicalSnapshotV1;
  capabilities?: PiagentGatewayCapabilityHandshakeV1; connection: string; onSetModel?(modelRef: string): Promise<unknown>;
  onSetThinking?(thinking: string): Promise<unknown>;
  onSetPermission?(mode: "read-only" | "workspace-write" | "trusted-full-access" | "bypass" | "always-bypass"): Promise<unknown>;
  onRuntimeChanged?(): Promise<void> | void }) {
  const { locale } = useUiPreferences();
  const [options, setOptions] = useState<SessionCreationOptions>(), [auth, setAuth] = useState<ProviderAuthCatalog>();
  const [connections, setConnections] = useState<SessionConnections>();
  const [connectionsLoading, setConnectionsLoading] = useState(false);
  useEffect(() => { const controller = new AbortController(); void readSessionCreationOptions(controller.signal).then(setOptions).catch(() => undefined);
    return () => controller.abort(); }, []);
  const refreshAuth = async () => {
    const [authValue, optionsValue] = await Promise.all([readProviderAuthCatalog(), readSessionCreationOptions()]);
    setAuth(authValue); setOptions(optionsValue);
  };
  useEffect(() => { const controller = new AbortController(); void readProviderAuthCatalog(controller.signal).then(setAuth).catch(() => undefined);
    return () => controller.abort(); }, []);
  useEffect(() => {
    if (!session) { setConnections(undefined); return; }
    const controller = new AbortController(); setConnectionsLoading(true); setConnections(undefined);
    void readSessionConnections(session.sessionRef, controller.signal).then(setConnections).catch(() => undefined)
      .finally(() => { if (!controller.signal.aborted) setConnectionsLoading(false); });
    return () => controller.abort();
  }, [session?.sessionRef]);
  const refreshConnections = async (value?: SessionConnections) => {
    if (value) { setConnections(value); return; }
    if (!session) return;
    setConnections(await readSessionConnections(session.sessionRef).catch(() => connections));
  };
  return <Box sx={{ height: "100%", minHeight: 0, display: { sm: "grid" }, gridTemplateColumns: { sm: "236px minmax(0,1fr)" }, bgcolor: "background.default" }}>
    <SettingsNavigation section={section} onSection={onSection} onBack={onBack} />
    <Box component="main" sx={{ width: "100%", minHeight: 0, overflowY: "auto", px: { xs: 2, sm: 3, lg: 5 }, py: { xs: 3, md: 4 } }}>
      {section === "general" && <GeneralSettings />}{section === "updates" && <UpdateSettings />}{section === "shortcuts" && <ShortcutSettings />}{section === "models" && <ModelSettings options={options} auth={auth} refreshAuth={refreshAuth} session={session}
        snapshot={snapshot} onSetModel={onSetModel} onSetThinking={onSetThinking} />}
      {section === "connections" && <ConnectionSettings value={connections} loading={connectionsLoading} sessionRef={session?.sessionRef} onChanged={refreshConnections} />}
      {section === "controls" && <RuntimeControlsPanel session={session} options={options} connections={connections} onCompleted={onRuntimeChanged} />}
      {section === "permissions" && <PermissionSettings snapshot={snapshot} session={session} onSetPermission={onSetPermission} />}
      {section === "usage" && <UsageSettings session={session} snapshot={snapshot} />}
      {section === "about" && <AboutSettings capabilities={capabilities} connection={connection} />}
    </Box>
  </Box>;
}
