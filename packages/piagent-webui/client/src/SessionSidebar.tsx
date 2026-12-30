import { Fragment, memo, useMemo, useRef, useState } from "react";
import { BrandMark } from "./BrandMark.tsx";
import ArrowBackRounded from "@mui/icons-material/ArrowBackRounded";
import EditNoteRounded from "@mui/icons-material/EditNoteRounded";
import ExpandMoreRounded from "@mui/icons-material/ExpandMoreRounded";
import FilterListRounded from "@mui/icons-material/FilterListRounded";
import MoreHorizRounded from "@mui/icons-material/MoreHorizRounded";
import PushPinOutlined from "@mui/icons-material/PushPinOutlined";
import SearchRounded from "@mui/icons-material/SearchRounded";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import IconButton from "@mui/material/IconButton";
import InputBase from "@mui/material/InputBase";
import List from "@mui/material/List";
import ListItemButton from "@mui/material/ListItemButton";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";

import type { SessionRow } from "../../contracts/generated/session-catalog-v1.ts";
import type { LiveConversation } from "./live-state-view-model.ts";
import { branchTitle, GitBranchLabel } from "./GitBranchLabel.tsx";
import { localize, type UiLocale } from "./ui-preferences.tsx";
import { hiddenText } from "./hidden-text.ts";
import { outcomeTone } from "./ProcessNote.tsx";
import { turnEndLabel, turnEndTone } from "./TurnEndNote.tsx";
import { sessionNeed } from "./attention-view-model.ts";
import { RunClock } from "./RunClock.tsx";
import { sessionActivity, sessionSections } from "./session-order.ts";
import { modifierKey } from "./StatusBar.tsx";

export type SessionMenuAction = "rename" | "pin" | "archive" | "unarchive" | "fork";

export function relativeTime(value: string, locale: UiLocale): string {
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 1000));
  if (seconds < 60) return localize(locale, "Vừa mới", "Just now");
  const minutes = Math.floor(seconds / 60); if (minutes < 60) return localize(locale, `${minutes} phút`, `${minutes}m`);
  const hours = Math.floor(minutes / 60); if (hours < 24) return localize(locale, `${hours} giờ`, `${hours}h`);
  const days = Math.floor(hours / 24); return localize(locale, `${days} ngày`, `${days}d`);
}

// Drawn before the title, read after it. The open conversation shows its own
// progress, so its dot stays still. An idle one has a dot only when its last
// turn ended badly.
function StateDot({ activity, locale, fresh = false, question = false, calm = false, ended }: { activity: ReturnType<typeof sessionActivity>; locale: UiLocale; fresh?: boolean; question?: boolean; calm?: boolean;
  ended?: { tone: string; text: string } }) {
  const bad = activity === "idle" && !fresh && (ended?.tone === "warning" || ended?.tone === "error") ? ended : null;
  const color = { running: "primary.main", elsewhere: "info.main", attention: "warning.main", recovery: "error.main", failed: "error.main", idle: fresh ? "success.main" : bad ? `${bad.tone}.main` : "transparent" }[activity];
  const title = { running: localize(locale, "Đang chạy", "Running"), elsewhere: localize(locale, "Đang chạy ở Terminal hoặc tiến trình khác", "Running in Terminal or another process"), attention: question ? localize(locale, "Cần bạn trả lời", "Needs your answer") : localize(locale, "Cần duyệt", "Needs approval"),
    recovery: localize(locale, "Cần khôi phục", "Needs recovery"), failed: localize(locale, "Lượt cuối lỗi", "Last turn failed"), idle: fresh ? localize(locale, "Xong, chưa xem", "Done, not seen") : bad?.text ?? "" }[activity];
  return <Box role={title ? "img" : undefined} aria-label={title || undefined}
    sx={{ order: -1, width: 7, height: 7, flexShrink: 0, borderRadius: "50%", bgcolor: color,
      animation: !calm && (activity === "running" || activity === "elsewhere" || activity === "attention") ? "piagent-pulse 1.4s ease-in-out infinite" : "none" }} />;
}

// How a company conversation's last code-changing turn ended (Harness workflow).
const OUTCOME_SHORT: Record<string, [string, string]> = { clean: ["Đủ bước", "All steps"], unverified: ["Chưa verify", "Unverified"],
  unreviewed: ["Chưa review", "Not reviewed"], blocking_open: ["Còn lỗi blocking", "Blocking open"], review_unavailable: ["Không review được", "Review unavailable"],
  interrupted: ["Bị dừng", "Stopped"], disputed: ["Cần bạn quyết", "Needs your call"] };

type SessionItemProps = { session: SessionRow; live?: LiveConversation; selected: boolean;
  locale: UiLocale; onSelect(): void; onAction(action: SessionMenuAction): void; showProject?: boolean; fresh?: boolean };
// A row renders again only when what it shows changes: a streaming answer in
// another conversation changes its live record every frame, not its row.
// Its handlers reach the sidebar's current ones (SessionSidebar keeps them).
const rowUnchanged = (a: SessionItemProps, b: SessionItemProps) => a.session === b.session && a.selected === b.selected && a.locale === b.locale
  && a.showProject === b.showProject && a.fresh === b.fresh && sessionActivity(a.session, a.live) === sessionActivity(b.session, b.live)
  && sessionNeed(a.session, a.live) === sessionNeed(b.session, b.live) && a.live?.startedAt === b.live?.startedAt;
const SessionItem = memo(SessionItemView, rowUnchanged);
function SessionItemView({ session, live, selected, locale, onSelect, onAction, showProject = false, fresh = false }: SessionItemProps) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const choose = (action: SessionMenuAction) => { setAnchor(null); onAction(action); };
  const company = session.modelLabel === "agent-watch-auto", activity = sessionActivity(session, live), question = sessionNeed(session, live) === "question";
  // A busy session says what it is doing; an idle one, when it last changed.
  const status = activity === "running" ? localize(locale, "Đang chạy", "Running") : activity === "elsewhere" ? localize(locale, "Đang chạy ở nơi khác", "Running elsewhere")
    : activity === "attention" ? (question ? localize(locale, "Cần bạn trả lời", "Needs your answer") : localize(locale, "Cần duyệt", "Needs approval"))
    : fresh ? (activity === "failed" ? localize(locale, "Lỗi · chưa xem", "Failed · not seen") : localize(locale, "Xong · chưa xem", "Done · not seen")) : null;
  // How the last message ended (finished, stopped midway, failed) says more
  // than the code process of its last round; neither while it runs.
  const end = company && !fresh && activity !== "running" && activity !== "elsewhere" ? session.managedTurnEnd ?? null : null;
  const outcome = !end && company && session.managedProcess && session.managedProcess.outcome !== "no_change" ? session.managedProcess.outcome : null;
  const ended = end ? { tone: turnEndTone(end), text: turnEndLabel(end, locale) } : outcome ? { tone: outcomeTone(outcome), text: localize(locale, ...OUTCOME_SHORT[outcome]) } : null;
  // The row shows a dot, the title and one short word; the rest is in its tooltip and read aloud.
  const details = [company ? localize(locale, "Công ty", "Company") : null, status ?? relativeTime(session.updatedAt, locale), showProject ? session.projectLabel : null, ended?.text].filter(Boolean).join(" · ");
  const meta = activity === "running" && live?.startedAt ? <RunClock startedAt={live.startedAt} />
    : activity === "attention" ? (question ? localize(locale, "Trả lời", "Answer") : localize(locale, "Duyệt", "Approve"))
      : activity === "running" || activity === "elsewhere" ? null : relativeTime(session.updatedAt, locale);
  return <Box sx={{ display: "flex", alignItems: "center", position: "relative", "@media (hover: hover)": { "& .session-item-menu": { opacity: anchor ? 1 : 0 },
    ...(anchor ? { "& .session-item-meta": { opacity: 0 } } : {}),
    "&:hover .session-item-menu, & .session-item-menu:focus-visible": { opacity: 1 }, "&:hover .session-item-meta, &:has(.session-item-menu:focus-visible) .session-item-meta": { opacity: 0 } } }}
    className={activity === "attention" ? "session-item attention" : fresh ? "session-item fresh" : "session-item"}><ListItemButton selected={selected} onClick={onSelect} title={`${session.title}\n${details}`}
    sx={{ minWidth: 0, m: 0, minHeight: 34, py: .5, pl: 1.25, pr: 1.25, gap: 1, "@media (hover: none)": { pr: 5, minHeight: 40 } }}>
    <Typography component="span" noWrap sx={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: activity === "attention" || fresh ? 600 : 400,
      color: selected || activity !== "idle" || fresh ? "text.primary" : "text.secondary" }}>{session.title}</Typography>
    <Box component="span" sx={hiddenText}>{details}</Box>
    {session.pinned && <PushPinOutlined sx={{ fontSize: 13, flexShrink: 0, color: "text.disabled" }} />}
    {meta && <Box component="span" aria-hidden="true" className="session-item-meta" sx={{ flexShrink: 0, fontSize: 11.5, fontVariantNumeric: "tabular-nums",
      ...(activity === "attention" ? { color: "warning.main", fontWeight: 600 } : { color: "text.disabled" }) }}>{meta}</Box>}
    <StateDot activity={activity} locale={locale} fresh={fresh} calm={selected} question={question} ended={ended ?? undefined} /></ListItemButton>
    <IconButton size="small" className="session-item-menu" sx={{ position: "absolute", right: 4, top: "50%", transform: "translateY(-50%)" }} aria-label={localize(locale, "Tùy chọn cuộc trò chuyện", "Chat options")}
      onClick={(event) => setAnchor(event.currentTarget)}><MoreHorizRounded fontSize="small" /></IconButton>
    <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} onClick={(event) => event.stopPropagation()}>
      {!session.archived && <MenuItem onClick={() => choose("rename")}>{localize(locale, "Đổi tên", "Rename")}</MenuItem>}
      {!session.archived && <MenuItem onClick={() => choose("pin")}>{session.pinned ? localize(locale, "Bỏ ghim", "Unpin") : localize(locale, "Ghim", "Pin")}</MenuItem>}
      {!session.archived && <MenuItem onClick={() => choose("fork")}>{localize(locale, "Tạo nhánh", "Fork")}</MenuItem>}
      <MenuItem onClick={() => choose(session.archived ? "unarchive" : "archive")}>{session.archived
        ? localize(locale, "Bỏ lưu trữ", "Unarchive") : localize(locale, "Lưu trữ", "Archive")}</MenuItem>
    </Menu></Box>;
}

export type ProjectGroup = { projectRef: string; label: string; gitBranch?: SessionRow["gitBranch"]; gitRepositories?: SessionRow["gitRepositories"]; sessions: SessionRow[] };
const PER_GROUP = 5, COLLAPSED_KEY = "piagent.sidebar.collapsed";
function readSet(key: string): Set<string> {
  try { const value = JSON.parse(window.localStorage.getItem(key) ?? "[]"); return new Set(Array.isArray(value) ? value.filter((item) => typeof item === "string").slice(0, 500) : []); }
  catch { return new Set(); }
}
function writeSet(key: string, value: Set<string>) { try { window.localStorage.setItem(key, JSON.stringify([...value].slice(0, 500))); } catch { /* storage may be blocked */ } }

const EMPTY: ReadonlySet<string> = new Set();
export function SessionSidebar({ locale, canCreate, query, onQuery, groups, selectedRef, showArchived,
  live, unseen = EMPTY, onNew, onSelect, onAction, onToggleArchived }: { locale: UiLocale; canCreate: boolean; query: string; onQuery(value: string): void;
  unseen?: ReadonlySet<string>; groups: ProjectGroup[]; selectedRef?: string; showArchived: boolean;
  live: Readonly<Record<string, LiveConversation>>; onNew(): void; onSelect(sessionRef: string): void;
  onAction(session: SessionRow, action: SessionMenuAction): void; onToggleArchived(): void }) {
  const handlers = useRef({ onSelect, onAction }); handlers.current = { onSelect, onAction };
  // Many conversations stay readable: what runs or needs attention first, a
  // filter by kind, project groups that fold (remembered in this browser) and
  // show their newest few until asked for more.
  const [kind, setKind] = useState<"all" | "company" | "personal">("all"), [filterAnchor, setFilterAnchor] = useState<HTMLElement | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => readSet(COLLAPSED_KEY)), [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const searching = query.trim().length > 0;
  const isCompany = (session: SessionRow) => session.modelLabel === "agent-watch-auto";
  const all = groups.flatMap((group) => group.sessions);
  const kinds = { company: all.filter(isCompany).length, personal: all.filter((session) => !isCompany(session)).length };
  const visible = useMemo(() => groups.map((group) => ({ ...group, sessions: group.sessions.filter((session) => kind === "all" || (kind === "company") === isCompany(session)) }))
    .filter((group) => group.sessions.length > 0), [groups, kind]);
  const shown = visible.reduce((sum, group) => sum + group.sessions.length, 0);
  const sections = useMemo(() => showArchived ? { waiting: [], running: [], groups: visible } : sessionSections(visible, live, unseen), [visible, live, unseen, showArchived]);
  const toggle = (set: (update: (value: Set<string>) => Set<string>) => void, ref: string, persist: boolean) => set((value) => {
    const next = new Set(value); if (next.has(ref)) next.delete(ref); else next.add(ref);
    if (persist) writeSet(COLLAPSED_KEY, next);
    return next;
  });
  const row = (session: SessionRow, showProject = false) => <SessionItem key={session.sessionRef} session={session} live={live[session.sessionRef]} showProject={showProject} fresh={unseen.has(session.sessionRef)}
    selected={selectedRef === session.sessionRef} locale={locale} onSelect={() => handlers.current.onSelect(session.sessionRef)} onAction={(action) => handlers.current.onAction(session, action)} />;
  const rowSx = { width: "100%", minHeight: 34, px: 1.25, gap: 1.25, justifyContent: "flex-start", borderRadius: 1.5, fontSize: 13.5, fontWeight: 500, color: "text.primary",
    "&:hover": { bgcolor: "action.hover" }, "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: -2 }, "&.Mui-disabled": { opacity: .5 } };
  const headingSx = { display: "flex", alignItems: "center", px: 2.25, pt: 1.5, pb: .5, fontSize: 12, fontWeight: 500, color: "text.disabled" };
  return <Box sx={{ flex: "1 1 auto", minHeight: 0, display: "flex", flexDirection: "column" }}>
    <Box sx={{ flexShrink: 0, height: 48, px: 2.25, display: "flex", alignItems: "center", gap: 1 }}><BrandMark size={20} />
      <Typography sx={{ fontWeight: 600, fontSize: 14, letterSpacing: "-0.01em" }}>Piagent</Typography></Box>
    <Box sx={{ px: 1 }}>
      <Tooltip title={canCreate ? "" : localize(locale, "Gateway hiện chưa cho phép tạo cuộc trò chuyện", "The Gateway cannot create chats right now")}><span><ButtonBase disabled={!canCreate} onClick={onNew} sx={rowSx}>
        <EditNoteRounded sx={{ fontSize: 18, color: "text.secondary" }} />{localize(locale, "Cuộc trò chuyện mới", "New chat")}
        <Box component="kbd" aria-hidden="true" sx={{ ml: "auto", font: "inherit", fontSize: 11, fontWeight: 400, color: "text.disabled", "@media (hover: none)": { display: "none" } }}>{modifierKey()}⇧O</Box></ButtonBase></span></Tooltip>
      <Box sx={{ position: "relative", display: "flex", alignItems: "center" }}>
        <InputBase value={query} onChange={(event) => onQuery(event.target.value)} placeholder={localize(locale, "Tìm cuộc trò chuyện", "Search chats")}
          startAdornment={<SearchRounded sx={{ fontSize: 18, color: "text.secondary" }} />}
          sx={{ ...rowSx, flex: 1, minWidth: 0, fontWeight: 400, "&.Mui-focused": { bgcolor: "action.hover" }, "& input": { p: 0 }, "& input::placeholder": { color: "text.secondary", opacity: 1 } }} />
        {kinds.company > 0 && kinds.personal > 0 && <Tooltip title={localize(locale, "Lọc theo loại", "Filter by kind")}><IconButton size="small" aria-haspopup="menu" aria-expanded={Boolean(filterAnchor)}
          aria-label={kind === "all" ? localize(locale, "Lọc theo loại", "Filter by kind") : localize(locale, `Lọc theo loại: ${kind === "company" ? "Công ty" : "Cá nhân"}`, `Filter by kind: ${kind === "company" ? "Company" : "Personal"}`)}
          onClick={(event) => setFilterAnchor(event.currentTarget)} sx={{ position: "absolute", right: 4, color: kind === "all" ? "text.disabled" : "primary.main" }}><FilterListRounded sx={{ fontSize: 17 }} /></IconButton></Tooltip>}
        <Menu anchorEl={filterAnchor} open={Boolean(filterAnchor)} onClose={() => setFilterAnchor(null)}>
          {(["all", "company", "personal"] as const).map((value) => <MenuItem key={value} role="menuitemradio" aria-checked={kind === value} selected={kind === value} onClick={() => { setKind(value); setFilterAnchor(null); }}>
            {value === "all" ? localize(locale, "Tất cả", "All") : value === "company" ? localize(locale, `Công ty · ${kinds.company}`, `Company · ${kinds.company}`)
              : localize(locale, `Cá nhân · ${kinds.personal}`, `Personal · ${kinds.personal}`)}</MenuItem>)}</Menu>
      </Box></Box>
    <List component="div" sx={{ flex: 1, minHeight: 0, overflowY: "auto", pt: .5, pb: 1 }}>
      {showArchived && <Box sx={{ px: 1 }}><ButtonBase onClick={onToggleArchived} sx={{ ...rowSx, color: "text.secondary" }} aria-label={localize(locale, "Quay lại cuộc trò chuyện", "Back to chats")}>
        <ArrowBackRounded sx={{ fontSize: 17 }} />{localize(locale, "Đã lưu trữ", "Archived")}</ButtonBase></Box>}
      {sections.waiting.length + sections.running.length > 0 && <Box component="section" aria-label={localize(locale, "Đang chạy hoặc cần chú ý", "Running or needing attention")}>
        {([["waiting", localize(locale, "Cần bạn xem", "Waiting for you")], ["running", localize(locale, "Đang chạy", "Running")]] as const).map(([key, title]) => sections[key].length > 0 && <Fragment key={key}>
          <Box sx={headingSx}>{title}</Box>{sections[key].map((session) => row(session, true))}</Fragment>)}</Box>}
      {sections.groups.map((group) => { const holdsSelected = group.sessions.some((session) => session.sessionRef === selectedRef);
        const open = searching || holdsSelected || !collapsed.has(group.projectRef), all = searching || expanded.has(group.projectRef);
        // The open conversation always stays in view.
        const items = all ? group.sessions : group.sessions.filter((session, index) => index < PER_GROUP || session.sessionRef === selectedRef);
        const git = group.gitBranch ? branchTitle(group.gitBranch, locale) : group.gitRepositories?.map((item) => `${item.name} · ${item.branch?.name ?? "?"}`).join("\n");
        return <Box key={group.projectRef} component="section" aria-label={group.label}>
          <ButtonBase onClick={() => toggle(setCollapsed, group.projectRef, true)} aria-expanded={open} title={git || undefined} sx={{ ...headingSx, width: "calc(100% - 16px)", mx: 1, mt: 1, px: 1.25, py: .5, gap: .5, justifyContent: "flex-start", borderRadius: 1.5,
            "&:hover, &.Mui-focusVisible": { color: "text.primary" }, "& svg": { opacity: open ? 0 : 1 }, "&:hover svg, &.Mui-focusVisible svg": { opacity: 1 }, "@media (hover: none)": { "& svg": { opacity: 1 } } }}>
            <Box component="span" sx={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{group.label}</Box>
            {/* Work on a detached HEAD belongs to no branch: said here, not only in the tooltip. */}
            {group.gitBranch?.detached && <GitBranchLabel branch={group.gitBranch} locale={locale} maxWidth={90} tooltip={false} />}
            <ExpandMoreRounded sx={{ fontSize: 15, flexShrink: 0, transform: open ? "none" : "rotate(-90deg)", transition: "transform .15s" }} />
            {!open && <Box component="span" sx={{ ml: "auto" }}>{group.sessions.length}</Box>}</ButtonBase>
          {open && items.map((session) => row(session))}
          {open && !searching && group.sessions.length > PER_GROUP && <ButtonBase onClick={() => toggle(setExpanded, group.projectRef, false)}
            sx={{ ml: 3.5, px: .75, py: .5, borderRadius: 1, fontSize: 12.5, color: "text.disabled", "&:hover, &.Mui-focusVisible": { color: "text.primary" } }}>{all ? localize(locale, "Thu gọn", "Show less") : localize(locale, `Xem thêm ${group.sessions.length - PER_GROUP}`, `Show ${group.sessions.length - PER_GROUP} more`)}</ButtonBase>}
        </Box>; })}
      {shown === 0 && <Typography variant="body2" color="textDisabled" sx={{ textAlign: "center", px: 3, py: 5 }}>{localize(locale, "Không tìm thấy cuộc trò chuyện", "No conversations found")}</Typography>}</List>
  </Box>;
}
