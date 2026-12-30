import { useEffect, useRef } from "react";

// The built-in terminal keeps its own keys.
export const inTerminal = (target: EventTarget | null) => target instanceof Element && target.closest(".xterm") !== null;

// ⌘K opens the palette, ⌘, opens Settings and ⌘⇧O a new chat; ⌥J and ⌥K go to
// the next and previous conversation, ⌥A to the one waiting for the member.
// The ⌥ keys go by position: with ⌥ a Mac reports the symbol, not the letter.
export function useDashboardShortcuts(actions: { palette(): void; settings(): void; newChat?(): void; step?(by: 1 | -1): void; waiting?(): void }) {
  const latest = useRef(actions); latest.current = actions;
  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && !inTerminal(event.target)) {
        const go = { KeyJ: () => latest.current.step?.(1), KeyK: () => latest.current.step?.(-1), KeyA: () => latest.current.waiting?.() }[event.code];
        if (go) { event.preventDefault(); go(); }
        return;
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.shiftKey) { if (event.key.toLowerCase() === "o" && latest.current.newChat) { event.preventDefault(); latest.current.newChat(); } return; }
      if (event.key.toLowerCase() === "k") { event.preventDefault(); latest.current.palette(); }
      else if (event.key === ",") { event.preventDefault(); latest.current.settings(); }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
}
