import { useMemo, useState } from "react";
import AccountTreeRounded from "@mui/icons-material/AccountTreeRounded";
import CloseRounded from "@mui/icons-material/CloseRounded";
import HubRounded from "@mui/icons-material/HubRounded";
import InfoOutlined from "@mui/icons-material/InfoOutlined";
import KeyboardRounded from "@mui/icons-material/KeyboardRounded";
import MemoryRounded from "@mui/icons-material/MemoryRounded";
import PsychologyRounded from "@mui/icons-material/PsychologyRounded";
import SearchRounded from "@mui/icons-material/SearchRounded";
import SecurityRounded from "@mui/icons-material/SecurityRounded";
import SystemUpdateAltRounded from "@mui/icons-material/SystemUpdateAltRounded";
import TuneRounded from "@mui/icons-material/TuneRounded";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import InputBase from "@mui/material/InputBase";
import List from "@mui/material/List";
import ListItemButton from "@mui/material/ListItemButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import ListSubheader from "@mui/material/ListSubheader";
import Paper from "@mui/material/Paper";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";

import { matchesWords } from "./CommandPalette.tsx";
import { modifierKey } from "./StatusBar.tsx";
import { localize, useUiPreferences, type UiLocale } from "./ui-preferences.tsx";
import { useUpdates } from "./update-state.tsx";

export type SettingsSection = "general" | "updates" | "shortcuts" | "models" | "controls" | "connections" | "permissions" | "usage" | "about";

type Entry = { id: SettingsSection; group: string; label: string; icon: React.ReactNode; keywords: string };

// Every section with the words a member may look for (both languages), so
// searching finds a setting by what it does, not only by its section name.
export function settingsEntries(locale: UiLocale): Entry[] {
  const general = localize(locale, "Chung", "General"), agent = "Agent", tools = localize(locale, "Công cụ", "Tools"), info = localize(locale, "Thông tin", "Information");
  return [
    { id: "general", group: general, label: localize(locale, "Giao diện", "Appearance"), icon: <TuneRounded />, keywords: "ngôn ngữ language chủ đề theme sáng tối light dark tiếng việt english" },
    { id: "updates", group: general, label: localize(locale, "Cập nhật", "Updates"), icon: <SystemUpdateAltRounded />, keywords: "update phiên bản version pi piagent npm nâng cấp upgrade" },
    { id: "shortcuts", group: general, label: localize(locale, "Phím tắt", "Shortcuts"), icon: <KeyboardRounded />, keywords: "keyboard bàn phím shortcut lệnh command palette enter" },
    { id: "models", group: agent, label: localize(locale, "Nhà cung cấp & model", "Providers & models"), icon: <PsychologyRounded />, keywords: "model provider thinking đăng nhập login oauth tài khoản account công ty company" },
    { id: "controls", group: agent, label: localize(locale, "Điều khiển project", "Project controls"), icon: <AccountTreeRounded />, keywords: "project runtime khởi động lại restart session" },
    { id: "permissions", group: agent, label: localize(locale, "Quyền truy cập", "Access"), icon: <SecurityRounded />, keywords: "permission quyền sandbox đọc ghi read write network mạng" },
    { id: "connections", group: tools, label: localize(locale, "MCP & kết nối", "MCP & connections"), icon: <HubRounded />, keywords: "mcp server tool công cụ oauth kết nối connection" },
    { id: "usage", group: info, label: localize(locale, "Sử dụng & context", "Usage & context"), icon: <MemoryRounded />, keywords: "token usage context ngữ cảnh input output" },
    { id: "about", group: info, label: "Piagent", icon: <InfoOutlined />, keywords: "gateway protocol runtime giới thiệu about" }
  ];
}

export function matchSettings(entries: Entry[], query: string): Entry[] {
  return query.trim() ? entries.filter((entry) => matchesWords(`${entry.label} ${entry.group} ${entry.keywords}`, query)) : entries;
}

export function SettingsNavigation({ section, onSection, onBack }: { section: SettingsSection; onSection(value: SettingsSection): void; onBack(): void }) {
  const { locale } = useUiPreferences();
  const { status } = useUpdates();
  const [query, setQuery] = useState("");
  const entries = useMemo(() => matchSettings(settingsEntries(locale), query), [locale, query]);
  const updateDot = Boolean(status?.updateAvailable && status.installable);
  let previousGroup = "";
  return <Box component="nav" aria-label={localize(locale, "Mục cài đặt", "Settings sections")} sx={{ borderStyle: "solid", borderWidth: { xs: "0 0 1px", sm: "0 1px 0 0" },
    borderColor: "divider", bgcolor: "background.paper", p: 1.25, minHeight: 0, minWidth: 0, overflowX: "hidden", overflowY: { xs: "hidden", sm: "auto" }, display: "flex", flexDirection: "column" }}>
    <Stack direction="row" sx={{ minHeight: 48, alignItems: "center", justifyContent: "space-between", px: 1 }}>
      <Typography id="piagent-settings-title" sx={{ fontWeight: 600 }}>{localize(locale, "Cài đặt", "Settings")}</Typography>
      <IconButton size="small" aria-label={localize(locale, "Đóng cài đặt", "Close settings")} onClick={onBack}><CloseRounded fontSize="small" /></IconButton></Stack>
    <InputBase value={query} onChange={(event) => setQuery(event.target.value)} placeholder={localize(locale, "Tìm cài đặt", "Search settings")}
      startAdornment={<SearchRounded sx={{ fontSize: 18, mr: 1.25, color: "text.secondary" }} />} inputProps={{ "aria-label": localize(locale, "Tìm cài đặt", "Search settings") }}
      onKeyDown={(event) => { if (event.key === "Enter" && entries[0]) { event.preventDefault(); onSection(entries[0].id); } }}
      sx={{ flexShrink: 0, minHeight: 34, px: 1.25, mb: .5, borderRadius: 1.5, fontSize: 13.5, "&:hover, &.Mui-focused": { bgcolor: "action.hover" } }} />
    <List component="div" disablePadding sx={{ display: { xs: "flex", sm: "block" }, minWidth: 0, overflowX: "auto", flex: { xs: "none", sm: 1 }, "& .MuiListItemButton-root": { flexShrink: 0, width: { xs: "auto", sm: 1 } }, "& .MuiListItemIcon-root": { display: { xs: "none", sm: "inline-flex" } } }}>
      {entries.map((entry) => {
        const header = entry.group !== previousGroup ? entry.group : null; previousGroup = entry.group;
        return <Box key={entry.id} sx={{ display: { xs: "contents", sm: "block" } }}>
          {header && <ListSubheader component="div" disableSticky sx={{ display: { xs: "none", sm: "block" }, bgcolor: "transparent", lineHeight: "28px", px: 1.25, fontSize: 12, fontWeight: 500, color: "text.disabled", mt: 1 }}>{header}</ListSubheader>}
          <ListItemButton selected={section === entry.id} onClick={() => onSection(entry.id)} sx={{ minHeight: 34, py: .25, px: 1.25, borderRadius: 1.5 }}>
            <ListItemIcon sx={{ minWidth: 30, color: "text.secondary", "& .MuiSvgIcon-root": { fontSize: 18 } }}>{entry.icon}</ListItemIcon>
            <ListItemText primary={entry.label} slotProps={{ primary: { sx: { fontSize: 13.5, fontWeight: section === entry.id ? 500 : 400 } } }} />
            {entry.id === "updates" && updateDot && <Box aria-label={localize(locale, "Có bản cập nhật", "Update available")} role="img"
              sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: "primary.main", flexShrink: 0 }} />}</ListItemButton></Box>;
      })}
      {!entries.length && <Typography variant="body2" color="textSecondary" sx={{ px: 1.5, py: 2 }}>{localize(locale, "Không có mục nào khớp.", "No matching setting.")}</Typography>}
    </List>
    {status?.piagent.installed && <Typography variant="caption" color="textDisabled" sx={{ display: { xs: "none", sm: "block" }, px: 1.5, pt: 1 }}>
      {`Piagent ${status.piagent.installed}${status.pi.installed ? ` · Pi ${status.pi.installed}` : ""}`}</Typography>}
  </Box>;
}

export function ShortcutSettings() {
  const { locale } = useUiPreferences(), mod = modifierKey(), alt = mod === "⌘" ? "⌥" : "Alt";
  const rows: [string, string][] = [
    [`${mod} K`, localize(locale, "Mở bảng lệnh: mọi thao tác và cuộc trò chuyện theo tên", "Open the command palette: every action and conversation by name")],
    [`${mod} ,`, localize(locale, "Mở Cài đặt", "Open Settings")],
    [`${mod} ⇧ O`, localize(locale, "Cuộc trò chuyện mới", "New chat")],
    [`${alt} J · ${alt} K`, localize(locale, "Cuộc trò chuyện kế tiếp, trước đó", "Next and previous conversation")],
    [`${alt} A`, localize(locale, "Tới cuộc trò chuyện đang chờ bạn", "Go to the conversation waiting for you")],
    [`${mod} ↵ · ${mod} ⌫`, localize(locale, "Cho phép 1 lần, từ chối yêu cầu duyệt đang hiện (lệnh rủi ro cao phải bấm nút)", "Allow once, deny the approval on screen (a high-risk command needs the button)")],
    ["Enter", localize(locale, "Gửi tin nhắn", "Send the message")],
    ["Shift Enter", localize(locale, "Xuống dòng trong tin nhắn", "New line in the message")],
    ["1 – 5", localize(locale, "Chọn đáp án khi main agent hỏi; Enter để gửi câu trả lời", "Pick an answer when the main agent asks; Enter sends it")],
    ["Esc", localize(locale, "Đóng hộp thoại hoặc bảng lệnh", "Close a dialog or the palette")]];
  return <><Typography component="h1" variant="h1" sx={{ mb: 2.5, fontSize: "1.25rem" }}>{localize(locale, "Phím tắt", "Shortcuts")}</Typography>
    <Paper variant="outlined" sx={{ borderRadius: 2, overflow: "hidden" }}>{rows.map(([keys, text], index) => <Stack key={keys} direction="row"
      sx={{ px: 2, py: 1.25, gap: 2, alignItems: "center", justifyContent: "space-between", borderTop: index ? 1 : 0, borderColor: "divider" }}>
      <Typography variant="body2">{text}</Typography><Box component="kbd" sx={{ fontSize: 12.5, fontFamily: "inherit", color: "text.secondary", whiteSpace: "nowrap" }}>{keys}</Box></Stack>)}</Paper></>;
}
