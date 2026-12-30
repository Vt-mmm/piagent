import { useEffect, useRef, useState } from "react";

// A streaming answer arrives in lumps: a few words, then nothing, then a line.
// Arrival only moves the target; the text on screen catches up a little each
// frame, faster when it is far behind, so it reads as one steady flow.
const CATCH_UP_MS = 200, SLOWEST_PER_MS = 0.03, LONG_PAUSE_MS = 250, LONG_WORD = 32;

// How far the shown text is after a frame of `elapsed` ms.
export function nextPosition(position: number, target: number, elapsed: number): number {
  if (elapsed >= LONG_PAUSE_MS) return target; // a hidden tab or a stall: no replay
  return Math.min(target, position + Math.max((target - position) * elapsed / CATCH_UP_MS, SLOWEST_PER_MS * elapsed));
}

// Words appear whole: a word growing letter by letter would jump to the next
// line halfway. A long run without spaces (a URL, Chinese or Japanese text) is
// cut inside, never within one visible character.
const JOINED = /^[\p{M}\p{Emoji_Modifier}\u200d\ufe0f\udc00-\udfff]/u;
export function wordCut(text: string, position: number): number {
  let end = Math.floor(position);
  if (end >= text.length) return text.length;
  const space = Math.max(text.lastIndexOf(" ", end), text.lastIndexOf("\n", end));
  if (end - space <= LONG_WORD) return space + 1;
  while (end > space + 1 && (JOINED.test(text.slice(end, end + 2)) || text[end - 1] === "\u200d" || /[\ud800-\udbff]/.test(text[end - 1]!))) end -= 1;
  return end;
}

// The part of a streaming text to show now. What is there when it first
// appears shows at once; only what is added after is paced. When the turn ends,
// or the reader prefers less motion, everything shows.
export function useSmoothText(text: string, running: boolean): string {
  const paced = running && !(typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  const place = useRef({ text, position: text.length }), [shown, setShown] = useState(text.length);
  // Another message took this one's place: it starts from its beginning.
  if (place.current.text !== text) {
    if (!text.startsWith(place.current.text)) place.current.position = 0;
    place.current.text = text;
  }
  useEffect(() => {
    if (!paced || place.current.position >= text.length) return;
    let last = performance.now(), frame = requestAnimationFrame(function step(now) {
      place.current.position = nextPosition(place.current.position, text.length, Math.max(0, now - last)); last = now;
      setShown(wordCut(text, place.current.position));
      if (place.current.position < text.length) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [text, paced]);
  return paced ? text.slice(0, Math.min(shown, wordCut(text, place.current.position))) : text;
}

// A streaming answer as blocks of markdown that no longer change, and last the
// one still being written: each frame parses only that one again. Never cut
// inside a code fence, nor within a list (its next item or indented paragraph
// would leave it).
const FENCE = /^\s*(`{3,}|~{3,})/, CONTINUES = /^(\s+|[-*+](\s|$)|\d+[.)]?(\s|$))/;
export function streamingBlocks(text: string): string[] {
  const blocks: string[] = [];
  let start = 0, at = 0, fence = "", blank = false;
  for (const line of text.split("\n")) {
    if (!fence && blank && line && !CONTINUES.test(line)) { const block = text.slice(start, at).trimEnd(); if (block) blocks.push(block); start = at; }
    const mark = FENCE.exec(line)?.[1];
    if (mark && !fence) fence = mark;
    else if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = "";
    if (line.trim()) blank = false; else blank = true;
    at += line.length + 1;
  }
  blocks.push(text.slice(start));
  return blocks;
}

// The block being written, shown as it will look: an open **bold**, `code` or
// link is closed for now, and a fence or table header half typed waits, so
// marks never flash and lines never change shape.
export function closedTail(text: string): string {
  const lines = text.split("\n"), last = lines.length - 1;
  let fence = "";
  for (const [index, line] of lines.entries()) {
    const mark = FENCE.exec(line)?.[1];
    if (mark && !fence) fence = mark;
    else if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = "";
    else if (fence && index === last && /^\s*(`{1,2}|~{1,2})$/.test(line)) return lines.slice(0, -1).join("\n");
  }
  if (fence) return text;
  if (/^\s*(`{1,2}|~{1,2})$/.test(lines[last]!)) return lines.slice(0, -1).join("\n");
  // A table is one only from its second line (|---|) on.
  let head = last; while (head >= 0 && /^\s*\|/.test(lines[head]!)) head -= 1;
  if (head < last && last - head <= 2 && !/^\s*\|[\s:|-]*-[\s:|-]*\|\s*$/.test(lines[head + 2] ?? "")) return lines.slice(0, head + 1).join("\n");
  const body = lines.slice(0, -1).join("\n"), line = closedLine(lines[last]!);
  return body ? `${body}\n${line}` : line;
}
function closedLine(line: string): string {
  // Marks inside finished code are text.
  const bare = line.replace(/`[^`]*`/g, (code) => "x".repeat(code.length)), tick = bare.indexOf("`");
  if (tick >= 0) return line.length === tick + 1 ? line.slice(0, tick) : `${line}\``;
  const link = /!?\[([^\][]*)(\]\([^)]*)?$/.exec(bare);
  if (link && !/^\s*[-*+]\s\[[ x]?$/i.test(bare)) line = line.slice(0, link.index) + line.slice(link.index).replace(/^!?\[/, "").replace(/\]\([^)]*$/, "");
  const bold = bare.match(/\*\*/g)?.length ?? 0;
  if (bold % 2 === 0) return line.replace(/(\s)\*$/, "$1");
  const text = line.trimEnd().replace(/\*$/, (star, at: number) => line[at - 1] === "*" ? star : "");
  return text.endsWith("**") ? text.slice(0, -2) : `${text}**`;
}
