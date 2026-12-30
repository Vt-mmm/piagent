import Skeleton from "@mui/material/Skeleton";
import Stack from "@mui/material/Stack";

// The shape of what is loading. It shows only when loading takes a moment
// (.load-late), so a fast answer never flashes a placeholder.
export function LoadingBlock({ label, rows = 4 }: { label: string; rows?: number }) {
  return <Stack className="load-late" role="status" aria-label={label} spacing={1.5} sx={{ p: 3 }}>
    <Skeleton variant="rounded" width="38%" height={22} />
    {Array.from({ length: rows }, (_, index) => <Skeleton key={index} variant="rounded" height={44} />)}
  </Stack>;
}
