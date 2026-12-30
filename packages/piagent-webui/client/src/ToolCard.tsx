import { WorkspaceFileButton } from "./workspace-navigation.tsx";
import { useState } from "react";
import AccountTreeOutlined from "@mui/icons-material/AccountTreeOutlined";
import BuildOutlined from "@mui/icons-material/BuildOutlined";
import ChecklistRounded from "@mui/icons-material/ChecklistRounded";
import CallSplitRounded from "@mui/icons-material/CallSplitRounded";
import CheckRounded from "@mui/icons-material/CheckRounded";
import CloseRounded from "@mui/icons-material/CloseRounded";
import DescriptionOutlined from "@mui/icons-material/DescriptionOutlined";
import EditOutlined from "@mui/icons-material/EditOutlined";
import ExpandMoreRounded from "@mui/icons-material/ExpandMoreRounded";
import FolderOpenOutlined from "@mui/icons-material/FolderOpenOutlined";
import HourglassEmptyRounded from "@mui/icons-material/HourglassEmptyRounded";
import LanguageRounded from "@mui/icons-material/LanguageRounded";
import NoteAddOutlined from "@mui/icons-material/NoteAddOutlined";
import PublicRounded from "@mui/icons-material/PublicRounded";
import ViewInArRounded from "@mui/icons-material/ViewInArRounded";
import SearchRounded from "@mui/icons-material/SearchRounded";
import TerminalRounded from "@mui/icons-material/TerminalRounded";
import TravelExploreRounded from "@mui/icons-material/TravelExploreRounded";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import MoreHorizRounded from "@mui/icons-material/MoreHorizRounded";
import Collapse from "@mui/material/Collapse";
import Typography from "@mui/material/Typography";

import { companyFailureCopy, failureRole } from "./company-failure.tsx";
import type { TimelineTool } from "./timeline-view-model.ts";
import { toneText } from "./tone.ts";
import { localize, type UiLocale } from "./ui-preferences.tsx";

type Kind = NonNullable<TimelineTool["summary"]>["kind"];
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const ICONS: Record<Kind, typeof BuildOutlined> = { read: DescriptionOutlined, write: NoteAddOutlined, edit: EditOutlined, command: TerminalRounded,
  search: SearchRounded, list: FolderOpenOutlined, "web-search": TravelExploreRounded, "web-fetch": LanguageRounded, subagent: AccountTreeOutlined,
  network: PublicRounded, docker: ViewInArRounded, git: CallSplitRounded, plan: ChecklistRounded, other: BuildOutlined };
const VERBS: Record<Kind, [string, string]> = { read: ["Đọc", "Read"], write: ["Tạo", "Write"], edit: ["Sửa", "Edit"], command: ["Chạy", "Run"],
  search: ["Tìm", "Search"], list: ["Xem thư mục", "List"], "web-search": ["Tìm web", "Web search"], "web-fetch": ["Đọc trang", "Fetch page"],
  subagent: ["Subagent", "Subagent"], network: ["Chạy có mạng", "Run with network"], docker: ["Chạy với Docker", "Run with Docker"], git: ["Git", "Git"], plan: ["Cập nhật kế hoạch", "Update plan"], other: ["Công cụ", "Tool"] };
const LIVE_KINDS: Record<string, Kind> = { read: "read", write: "write", edit: "edit", apply_patch: "edit", bash: "command", run_experiment: "command", grep: "search", find: "search", ls: "list",
  web_search: "web-search", web_fetch: "web-fetch", delegate: "subagent", subagent: "subagent", run_with_network: "network", run_with_docker: "docker", fetch_origin: "git", update_plan: "plan" };

export function liveToolKind(label: string): Kind { return LIVE_KINDS[label.toLowerCase()] ?? "other"; }

type Tool = TimelineTool | { toolName: string; state: "running" | "completed" | "failed";
  summary: { kind: Kind; target: string | null; detail: string | null } };

function toolFailed(tool: Tool) { return tool.state === "failed" || ("result" in tool && tool.result?.isError === true); }
export function importantToolStep(tool: Tool) { return toolFailed(tool) || ("change" in tool && Boolean(tool.change?.preview)); }

function Diff({ preview }: { preview: string }) {
  return <Box component="pre" sx={{ m: 0, fontFamily: MONO, fontSize: 12, lineHeight: 1.55, overflowX: "auto" }}>
    {preview.split("\n").map((row, index) => {
      const sign = row[0], tone = sign === "+" ? "success" : sign === "-" ? "error" : null;
      return <Box key={index} component="div" sx={{ px: 1, whiteSpace: "pre", ...(tone ? toneText(tone) : { color: row === "@@" ? "text.disabled" : "text.secondary" }),
        bgcolor: tone ? `rgba(var(--piagent-palette-${tone}-mainChannel) / .12)` : "transparent" }}>
        {row === "@@" ? "⋯" : row || " "}</Box>;
    })}
  </Box>;
}

// One step of the agent: what it did, on what, and how it ended. The body
// (diff, result preview, task) opens on demand; edits and failures start open.
// A step of a running turn that is not a tool (waiting in line) has its own icon.
export function ToolCard({ tool, locale, waiting }: { tool: Tool; locale: UiLocale; waiting?: boolean }) {
  const summary = tool.summary ?? { kind: "other" as const, target: null, detail: null };
  const change = "change" in tool ? tool.change : undefined, result = "result" in tool ? tool.result : undefined;
  const failed = toolFailed(tool);
  const failure = "failure" in tool && tool.failure ? { detail: tool.failure, copy: companyFailureCopy(tool.failure.reasonCode, tool.failure.code, locale) } : null;
  const running = tool.state === "running" || tool.state === "requested", done = tool.state === "completed";
  const [toggled, setToggled] = useState<boolean>();
  const open = toggled ?? importantToolStep(tool);
  const expandable = Boolean(change?.preview || result?.text || failure?.copy || summary.detail && summary.kind !== "read");
  const Icon = waiting ? HourglassEmptyRounded : ICONS[summary.kind], verb = VERBS[summary.kind][locale === "vi" ? 0 : 1];
  const title = summary.kind === "other" ? tool.toolName : verb;
  const status = failed ? localize(locale, "Lỗi", "Failed") : running ? localize(locale, "Đang chạy", "Running")
    : done ? localize(locale, "Xong", "Done") : localize(locale, "Chưa rõ", "Unknown");
  return <Box>
    <Box sx={{ display: "flex", alignItems: "center", gap: .5 }}>
      <ButtonBase component={expandable ? "button" : "div"} onClick={expandable ? () => setToggled(!open) : undefined} aria-expanded={expandable ? open : undefined}
        className="trace-row" sx={{ flex: 1, minWidth: 0, cursor: expandable ? "pointer" : "default" }}>
        <Icon sx={{ fontSize: 16, flexShrink: 0, color: failed ? "error.main" : "text.secondary" }} />
        <Typography variant="caption" noWrap className={running ? "chat-shimmer" : undefined}
          sx={{ fontWeight: 600, color: failed ? "error.main" : "text.secondary", maxWidth: summary.target ? "50%" : undefined }}>{title}</Typography>
        {summary.target && <Typography variant="caption" noWrap title={summary.target}
          sx={{ fontFamily: summary.kind === "plan" ? "inherit" : MONO, minWidth: 0, color: "text.secondary" }}>{summary.target}</Typography>}
        {summary.kind === "read" && summary.detail && <Typography variant="caption" noWrap color="text.secondary" sx={{ display: { xs: "none", sm: "block" }, minWidth: 0 }}>
          {localize(locale, `dòng ${summary.detail}`, `lines ${summary.detail}`)}</Typography>}
        <Box sx={{ flex: 1 }} />
        {change && (change.added > 0 || change.removed > 0) && <Typography variant="caption" sx={{ fontFamily: MONO, flexShrink: 0 }}>
          {change.added > 0 && <Box component="span" sx={toneText("success")}>+{change.added} </Box>}
          {change.removed > 0 && <Box component="span" sx={toneText("error")}>−{change.removed}</Box>}</Typography>}
        {failed ? <CloseRounded sx={{ fontSize: 15, color: "error.main" }} aria-label={status} />
          : done ? <CheckRounded sx={{ fontSize: 15, color: "text.secondary" }} aria-label={status} />
            : <MoreHorizRounded sx={{ fontSize: 15, color: "text.secondary" }} aria-label={status} />}
        {expandable && <ExpandMoreRounded className="trace-chevron" sx={{ fontSize: 16, color: "text.secondary", transform: open ? "rotate(180deg)" : "none" }} />}
      </ButtonBase>
      {summary.target && ["read", "write", "edit"].includes(summary.kind) && <Box sx={{ flexShrink: 0, "& .MuiButton-root": { fontSize: ".7rem", px: .65 } }}>
        <WorkspaceFileButton path={summary.target} line={Number.parseInt(summary.detail ?? "1", 10) || 1} />
      </Box>}
    </Box>
    <Collapse in={open && expandable} unmountOnExit>
      <Box className="trace-detail" sx={{ borderColor: failed ? "error.main" : "divider", maxHeight: 360, overflow: "auto" }}>
        {summary.detail && summary.kind !== "read" && <Typography variant="body2" color="text.secondary" sx={{ px: 1.25, py: .75, whiteSpace: "pre-wrap",
          overflowWrap: "anywhere", ...(summary.kind === "command" ? { fontFamily: MONO, fontSize: 12 } : {}) }}>
          {summary.detail}</Typography>}
        {failure?.copy && <Box sx={{ px: 1.25, py: .75 }}>
          <Typography variant="body2" sx={{ fontWeight: 650, ...toneText("error") }}>{failureRole(failure.detail.role, locale)} {localize(locale, "lỗi", "failed")} · {failure.copy.title}</Typography>
          <Typography variant="body2" color="text.secondary">{failure.copy.text}</Typography>
          <Typography variant="caption" color="text.secondary" sx={{ fontFamily: MONO, overflowWrap: "anywhere" }} title={failure.detail.requestRef ?? undefined}>
            {localize(locale, "Mã", "Code")}: {failure.detail.code}{failure.detail.requestRef ? ` · request ${failure.detail.requestRef.slice(0, 8)}` : ""}</Typography>
        </Box>}
        {change?.preview && <Box sx={{ py: .5 }}><Diff preview={change.preview} /></Box>}
        {result?.text && !failure?.copy && <Box component="pre" sx={{ m: 0, px: 1.25, py: .75, fontFamily: MONO, fontSize: 12, lineHeight: 1.55, whiteSpace: "pre-wrap",
          overflowWrap: "anywhere", color: result.isError ? "error.main" : "text.secondary" }}>{result.text}</Box>}
        {(change?.truncated || result?.truncated) && <Typography variant="caption" color="text.disabled" sx={{ display: "block", px: 1.25, pb: .75 }}>
          {localize(locale, "Đã rút gọn", "Truncated")}</Typography>}
      </Box>
    </Collapse>
  </Box>;
}
