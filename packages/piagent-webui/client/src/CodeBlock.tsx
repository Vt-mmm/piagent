import { useEffect, useRef, useState, type ReactNode } from "react";
import CheckRounded from "@mui/icons-material/CheckRounded";
import ContentCopyRounded from "@mui/icons-material/ContentCopyRounded";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import { localize, useUiPreferences } from "./ui-preferences.tsx";

const COPIED_MS = 1_600;

// A code block of an answer, with a button that copies its text.
export function CodeBlock({ children }: { children: ReactNode }) {
  const { locale } = useUiPreferences(), block = useRef<HTMLPreElement | null>(null), [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const timer = window.setTimeout(() => setCopied(false), COPIED_MS); return () => window.clearTimeout(timer); }, [copied]);
  const copy = () => { void navigator.clipboard?.writeText((block.current?.textContent ?? "").replace(/\n$/, "")).then(() => setCopied(true), () => undefined); };
  const label = copied ? localize(locale, "Đã sao chép", "Copied") : localize(locale, "Sao chép mã", "Copy code");
  return <Box sx={{ position: "relative", my: 1.4, "@media (hover: hover)": { "& .code-copy": { opacity: 0, transition: "opacity .12s" },
    "&:hover .code-copy, & .code-copy:focus-visible": { opacity: 1 } } }}>
    <Box component="pre" ref={block} sx={{ m: 0, p: 1.5, pr: 5, overflowX: "auto", borderRadius: 1.5, bgcolor: "action.hover", border: 1, borderColor: "divider",
      whiteSpace: "pre", "& code": { bgcolor: "transparent", p: 0 } }}>{children}</Box>
    <IconButton className="code-copy" size="small" aria-label={label} title={label} onClick={copy}
      sx={{ position: "absolute", top: 5, right: 5, bgcolor: "background.paper", border: 1, borderColor: "divider" }}>
      {copied ? <CheckRounded color="success" sx={{ fontSize: 15 }} /> : <ContentCopyRounded sx={{ fontSize: 15 }} />}</IconButton>
  </Box>;
}
