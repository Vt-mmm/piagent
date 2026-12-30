import { useEffect, useState } from "react";
import Box from "@mui/material/Box";
import { runClock } from "./session-order.ts";

// A ticking clock for a running turn. It re-renders alone, and stays out of
// screen readers: the text beside it already says what runs.
export function RunClock({ startedAt, before = "" }: { startedAt?: string; before?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1_000); return () => window.clearInterval(timer); }, []);
  const clock = runClock(startedAt, now);
  return clock ? <Box component="span" aria-hidden="true" sx={{ fontVariantNumeric: "tabular-nums" }}>{before}{clock}</Box> : null;
}
