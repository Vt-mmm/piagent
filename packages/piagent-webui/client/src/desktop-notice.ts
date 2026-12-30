// Desktop notifications, off until the member turns them on in Settings and
// the browser allows them. The choice is kept in this browser.
const KEY = "piagent-webui-desktop-notice";
export type DesktopNoticeState = "on" | "off" | "blocked" | "unsupported";

export function desktopNoticeState(): DesktopNoticeState {
  if (typeof Notification === "undefined") return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  try { return Notification.permission === "granted" && window.localStorage.getItem(KEY) === "on" ? "on" : "off"; }
  catch { return "off"; }
}

export async function setDesktopNotice(on: boolean): Promise<DesktopNoticeState> {
  if (typeof Notification === "undefined") return "unsupported";
  if (on && Notification.permission === "default") await Notification.requestPermission();
  try { window.localStorage.setItem(KEY, on ? "on" : "off"); } catch { /* storage may be blocked */ }
  return desktopNoticeState();
}

// Only while the page is out of sight: in front, the toast says it. One
// notice per conversation, the newest replaces the last.
export function showDesktopNotice(notice: { tag: string; title: string; body: string }, onOpen: () => void): void {
  if (document.visibilityState === "visible" || desktopNoticeState() !== "on") return;
  try {
    const shown = new Notification(notice.title, { body: notice.body, tag: notice.tag });
    shown.onclick = () => { window.focus(); onOpen(); shown.close(); };
  } catch { /* some browsers only allow notifications from a service worker */ }
}
