import { lazy } from "react";
import { hiddenText } from "./hidden-text.ts";
import CloseRounded from "@mui/icons-material/CloseRounded";
import RefreshRounded from "@mui/icons-material/RefreshRounded";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Drawer from "@mui/material/Drawer";
import IconButton from "@mui/material/IconButton";
import Stack from "@mui/material/Stack";
import Tab from "@mui/material/Tab";
import Tabs from "@mui/material/Tabs";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import useMediaQuery from "@mui/material/useMediaQuery";
import { useTheme } from "@mui/material/styles";

import type { PiagentWebUICanonicalSnapshotV1 } from "../../contracts/generated/snapshot-v1.ts";
import type { SessionWorkspaceId } from "./SessionAgentWorkspace.tsx";
import { LoadingBlock } from "./LoadingBlock.tsx";
import { AsyncSurface } from "./AsyncSurface.tsx";
import type { ReviewFinding } from "./line-review.ts";
import { localize, useUiPreferences } from "./ui-preferences.tsx";
import type { LiveActivity, TerminalOperationActivity } from "./live-state-view-model.ts";

const INSPECTOR_WIDTH = "min(44vw, 860px)";
const ActivityPanel = lazy(async () => ({ default: (await import("./ActivityPanel.tsx")).ActivityPanel }));
const SessionAgentWorkspace = lazy(async () => ({ default: (await import("./SessionAgentWorkspace.tsx")).SessionAgentWorkspace }));

// Tabs as a row of soft pills: no line under them, no icons.
export const pillTabsSx = { flex: 1, minWidth: 0, minHeight: 32, "& .MuiTabs-indicator": { display: "none" }, "& .MuiTabs-list": { gap: "2px" },
  "& .MuiTab-root": { minHeight: 30, minWidth: 0, px: 1.25, py: 0, borderRadius: 1.25, fontSize: 13, fontWeight: 450, color: "text.secondary", "&:hover": { color: "text.primary" },
    "&.Mui-selected": { color: "text.primary", bgcolor: "action.selected" } } };
const count = (value: number | string) => value ? <Box component="span" sx={{ ml: .75, fontSize: 11.5, color: "text.disabled" }}>{value}</Box> : null;

export function SessionInspectorDrawer({ open, active, snapshot, state, sessionRef, terminalActivities, liveActivities, onClose, onActive, refresh, findings, onSendComments }: { open: boolean;
  findings?: readonly ReviewFinding[]; onSendComments?: (text: string) => void;
  active: SessionWorkspaceId; snapshot?: PiagentWebUICanonicalSnapshotV1; state: "idle" | "loading" | "ready" | "error";
  sessionRef?: string; terminalActivities?: readonly TerminalOperationActivity[]; liveActivities?: readonly LiveActivity[];
  onClose(): void; onActive(value: SessionWorkspaceId): void;
  refresh(): Promise<PiagentWebUICanonicalSnapshotV1 | undefined> }) {
  const { locale } = useUiPreferences();
  // Keep the inspector modal until there is enough room for the navigation,
  // conversation and inspector to coexist without collapsing the app bar.
  const theme = useTheme(), desktop = useMediaQuery(theme.breakpoints.up("xl"));
  const sourceCount = snapshot?.sourceChanges.workingTree.counts.files ?? 0;
  const activityRunningCount = liveActivities === undefined ? snapshot?.activity.running.length ?? 0
    : liveActivities.filter((activity) => activity.state === "running").length;
  return <Drawer anchor="right" variant={desktop ? "persistent" : "temporary"} open={open} onClose={onClose}
    sx={{ "& .MuiDrawer-paper": { width: { xs: "100%", sm: "min(88vw, 980px)", xl: INSPECTOR_WIDTH }, bgcolor: "background.default" } }}>
    <Box sx={{ position: "sticky", top: 0, zIndex: 3, height: 48, flexShrink: 0, px: 1, display: "flex", alignItems: "center", gap: .5, bgcolor: "background.default", borderBottom: active === "source" ? 0 : 1, borderColor: "divider" }}>
      <Box component="h2" sx={hiddenText}>Agent Inspector</Box>
      <Tabs value={active} onChange={(_, value: SessionWorkspaceId) => onActive(value)} variant="scrollable" scrollButtons={false} sx={pillTabsSx}>
        <Tab value="task" label={<>{localize(locale, "Task", "Task")}{count(snapshot?.task ? `${snapshot.task.progress.completed}/${snapshot.task.progress.total}` : 0)}</>} />
        <Tab value="source" aria-label={`Source Changes${sourceCount ? ` · ${sourceCount}` : ""}`} label={<>{localize(locale, "Thay đổi", "Changes")}{count(sourceCount)}</>} />
        <Tab value="documents" label={localize(locale, "Tài liệu", "Documents")} />
        <Tab value="activity" label={<>{localize(locale, "Activity", "Activity")}{count(activityRunningCount)}</>} />
      </Tabs>
      <Tooltip title={localize(locale, "Làm mới Inspector", "Refresh Inspector")}><IconButton size="small" onClick={() => void refresh()}><RefreshRounded sx={{ fontSize: 18 }} /></IconButton></Tooltip>
      <IconButton size="small" aria-label={localize(locale, "Đóng Inspector", "Close Inspector")} onClick={onClose}><CloseRounded sx={{ fontSize: 18 }} /></IconButton>
    </Box>
    <AsyncSurface key={sessionRef} locale={locale}>{state === "loading" ? <LoadingBlock label={localize(locale, "Đang dựng Inspector từ session và Git", "Building the Inspector from the session and Git")} rows={6} />
      : (state === "error" || !snapshot) && sessionRef && active === "activity" && terminalActivities?.length
        ? <Box sx={{ p: { xs: 1.5, sm: 2.5, xl: 3 }, maxWidth: 1500, mx: "auto", width: "100%" }}>
          <ActivityPanel sessionRef={sessionRef} terminalActivities={terminalActivities} liveActivities={liveActivities} /></Box>
        : state === "error" || !snapshot || !sessionRef ? <Stack sx={{ p: 3, maxWidth: 720 }} spacing={2}><Alert severity="warning">{localize(locale,
        "Không thể dựng Inspector cho session này. Chat vẫn an toàn; hãy kiểm tra project còn tồn tại và thử làm mới.",
        "The Inspector could not be built for this session. Chat remains safe; check that the project still exists and refresh.")}</Alert>
        <Button variant="outlined" onClick={() => void refresh()}>{localize(locale, "Thử lại", "Try again")}</Button></Stack>
        : <Box sx={{ p: active === "source" ? 0 : { xs: 1.5, sm: 2.5, xl: 3 }, maxWidth: active === "source" ? "none" : 1500, mx: "auto", width: "100%" }}>
          <SessionAgentWorkspace active={active} snapshot={snapshot} sessionRef={sessionRef} terminalActivities={terminalActivities}
            liveActivities={liveActivities} refresh={refresh} findings={findings} onSendComments={onSendComments} /></Box>}</AsyncSurface>
  </Drawer>;
}
