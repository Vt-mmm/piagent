import type { ReactNode } from "react";
import ArchiveOutlined from "@mui/icons-material/ArchiveOutlined";
import KeyboardCommandKeyRounded from "@mui/icons-material/KeyboardCommandKeyRounded";
import RefreshRounded from "@mui/icons-material/RefreshRounded";
import SettingsOutlined from "@mui/icons-material/SettingsOutlined";
import SystemUpdateAltRounded from "@mui/icons-material/SystemUpdateAltRounded";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import CircularProgress from "@mui/material/CircularProgress";
import IconButton from "@mui/material/IconButton";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";

import { hiddenText } from "./hidden-text.ts";
import { localize, type UiLocale } from "./ui-preferences.tsx";
import { updateInProgress, useUpdates } from "./update-state.tsx";

export const modifierKey = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

// The foot of the sidebar, one row of icons: Settings, the archive, a refresh
// and the command palette, then a dot for where the Gateway stands. The
// release is in the dot's tooltip; a new one gets a row of its own.
export function StatusBar({ locale, connection, narrow = false, settingsOpen, showArchived, archivedCount, onSettings, onToggleArchived, onRefresh, onUpdates, onPalette }: {
  locale: UiLocale; connection: string; narrow?: boolean; settingsOpen: boolean; showArchived: boolean; archivedCount: number;
  onSettings(): void; onToggleArchived(): void; onRefresh(): void; onUpdates(): void; onPalette(): void }) {
  const { status, supported } = useUpdates();
  const updating = updateInProgress(status), available = Boolean(status?.updateAvailable && status.installable);
  const release = status?.piagent.installed ? `Piagent ${status.piagent.installed}${status.pi.installed ? ` · Pi ${status.pi.installed}` : ""}` : "Piagent";
  const gateway = connection === "connected" ? "Gateway live" : connection;
  const item = (name: string, icon: ReactNode, onClick: () => void, more: { pressed?: boolean; disabled?: boolean; hint?: string; dot?: boolean } = {}) =>
    <Tooltip describeChild title={more.hint ?? name}><span><IconButton size="small" aria-label={more.dot ? undefined : name} aria-pressed={more.pressed} disabled={more.disabled} onClick={onClick}
      sx={{ width: 32, height: 32, color: more.pressed ? "text.primary" : "text.secondary", "& svg": { fontSize: 18 } }}>{icon}
      {more.dot && <><Box component="span" sx={hiddenText}>{name}</Box><Box component="span" role="img" aria-label={localize(locale, "Có bản cập nhật", "Update available")}
        sx={{ position: "absolute", top: 5, right: 5, width: 7, height: 7, borderRadius: "50%", bgcolor: "primary.main" }} /></>}</IconButton></span></Tooltip>;
  return <Box component={narrow ? "div" : "footer"} role={narrow ? undefined : "contentinfo"} aria-label={narrow ? undefined : localize(locale, "Thanh trạng thái", "Status bar")} sx={{ flexShrink: 0, px: 1, pt: .5, pb: 1 }}>
    {supported && (available || updating) && <ButtonBase onClick={onUpdates} sx={{ width: "100%", justifyContent: "flex-start", gap: 1, height: 34, px: 1.25, mb: .5, borderRadius: 1.5,
      fontSize: 13, fontWeight: 500, color: "text.primary", bgcolor: "action.selected", "&:hover": { bgcolor: "action.focus" } }}>
      {updating ? <><CircularProgress size={13} thickness={5} color="inherit" /><span>{localize(locale, `Đang cập nhật lên ${status?.job?.to}…`, `Updating to ${status?.job?.to}…`)}</span></>
        : <><SystemUpdateAltRounded sx={{ fontSize: 16 }} />{localize(locale, `Cập nhật Piagent ${status?.piagent.latest}`, `Update Piagent ${status?.piagent.latest}`)}</>}</ButtonBase>}
    <Stack direction="row" sx={{ alignItems: "center", gap: .25 }}>
      {item(localize(locale, "Cài đặt", "Settings"), <SettingsOutlined />, onSettings, { pressed: settingsOpen || undefined, dot: narrow && available })}
      {item(showArchived ? localize(locale, "Đóng mục đã lưu trữ", "Close the archive") : localize(locale, `Đã lưu trữ (${archivedCount})`, `Archived (${archivedCount})`),
        <ArchiveOutlined />, onToggleArchived, { pressed: showArchived || undefined, disabled: !showArchived && archivedCount === 0 })}
      {item(localize(locale, "Làm mới", "Refresh"), <RefreshRounded />, onRefresh)}
      {item(localize(locale, "Mở bảng lệnh", "Open command palette"), <KeyboardCommandKeyRounded />, onPalette, { hint: `${localize(locale, "Lệnh", "Commands")} · ${modifierKey()} K` })}
      <Box sx={{ flex: 1 }} />
      <Tooltip describeChild title={`${gateway} · ${release}`}><ButtonBase onClick={onUpdates} sx={{ width: 32, height: 32, borderRadius: 1.5, "&:hover": { bgcolor: "action.hover" },
        "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: -2 } }}>
        <Box component="span" aria-hidden="true" sx={{ width: 7, height: 7, borderRadius: "50%", bgcolor: connection === "connected" ? "success.main" : "warning.main" }} />
        <Box component="span" sx={hiddenText}><span>{gateway}</span> <span>{release}</span></Box></ButtonBase></Tooltip>
    </Stack>
  </Box>;
}
