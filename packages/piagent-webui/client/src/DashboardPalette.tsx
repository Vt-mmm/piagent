import { CommandPalette } from "./CommandPalette.tsx";
import { dashboardCommands } from "./dashboard-commands.tsx";

// Loaded when the palette first opens: the page starts without it.
export default function DashboardPalette({ open, onClose, input }: { open: boolean; onClose(): void; input: Parameters<typeof dashboardCommands>[0] }) {
  return <CommandPalette open={open} onClose={onClose} commands={dashboardCommands(input)} locale={input.locale} />;
}
