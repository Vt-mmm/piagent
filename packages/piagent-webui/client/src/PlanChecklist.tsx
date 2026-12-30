import CheckBoxOutlineBlankRounded from "@mui/icons-material/CheckBoxOutlineBlankRounded";
import CheckBoxRounded from "@mui/icons-material/CheckBoxRounded";
import ChecklistRounded from "@mui/icons-material/ChecklistRounded";
import ExpandMoreRounded from "@mui/icons-material/ExpandMoreRounded";
import PlayCircleOutlineRounded from "@mui/icons-material/PlayCircleOutlineRounded";
import RemoveCircleOutlineRounded from "@mui/icons-material/RemoveCircleOutlineRounded";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import type { SessionRow } from "../../contracts/generated/session-catalog-v1.ts";
import { localize, type UiLocale } from "./ui-preferences.tsx";

type Plan = NonNullable<SessionRow["managedPlan"]>;
export function planProgress(plan: Plan) {
  return `${plan.steps.filter(step => step.status === "completed").length}/${plan.steps.length}`;
}

const STATUS = {
  completed: [CheckBoxRounded, "xong", "done"],
  in_progress: [PlayCircleOutlineRounded, "đang làm", "in progress"],
  deferred: [RemoveCircleOutlineRounded, "để sau", "left for later"],
  pending: [CheckBoxOutlineBlankRounded, "chưa làm", "pending"]
} as const;

export function PlanChecklist({ plan, locale }: { plan: Plan; locale: UiLocale }) {
  const remaining = plan.steps.filter(step => step.status !== "completed");
  const done = plan.steps.filter(step => step.status === "completed");
  const groups = [
    { steps: remaining, title: localize(locale, "Còn lại", "Remaining") },
    { steps: done, title: localize(locale, "Đã xong", "Done") }
  ];
  return <Box component="ul" sx={{ m: 0, p: 0, listStyle: "none" }} aria-label={localize(locale, "Plan của agent", "Agent plan")}>
    {groups.map(({ steps, title }) => {
      if (!steps.length) return null;
      return <Box key={title} component="li" role="presentation" sx={{ "& + &": { mt: .65 } }}>
        <Typography variant="caption" color="text.secondary" component="div" sx={{ fontWeight: 600, mb: .25 }}>{title}</Typography>
        <Stack component="ul" sx={{ p: 0, listStyle: "none" }} aria-label={title}>
          {steps.map((step, index) => {
            const [Icon, vi, en] = STATUS[step.status];
            return <Stack component="li" key={index} direction="row" sx={{ alignItems: "flex-start", gap: .75, py: .25 }}
              aria-label={`${step.step}: ${localize(locale, vi, en)}`}>
              <Icon sx={{ fontSize: 15, mt: .25, color: "text.secondary" }} />
              <Typography variant="body2" color={step.status === "completed" ? "text.secondary" : "text.primary"}
                sx={{ overflowWrap: "anywhere", fontWeight: step.status === "in_progress" ? 600 : 400 }}>
                {step.step}{step.source && <Box component="span" sx={{ ml: .75, fontSize: 11.5, color: "text.secondary" }}>+{step.source}</Box>}
                {step.status === "deferred" && <Box component="span" sx={{ ml: .75, fontSize: 11.5, color: "text.secondary" }}>{localize(locale, "(để phase sau)", "(next phase)")}</Box>}
              </Typography>
            </Stack>;
          })}
        </Stack>
      </Box>;
    })}
  </Box>;
}

export function SessionPlan({ plan, locale }: { plan: Plan; locale: UiLocale }) {
  return <details className="trace-note session-plan">
    <summary className="trace-row">
      <ChecklistRounded sx={{ fontSize: 16 }} />
      {localize(locale, "Kế hoạch", "Plan")}
      <Box component="span" sx={{ fontVariantNumeric: "tabular-nums" }}>{planProgress(plan)}</Box>
      <ExpandMoreRounded className="trace-chevron" sx={{ fontSize: 16 }} />
    </summary>
    <Box className="trace-detail" sx={{ px: 1.25, py: .85 }}>
      {plan.head && <Typography variant="body2" sx={{ mb: .75, overflowWrap: "anywhere" }}>{plan.head}</Typography>}
      <PlanChecklist plan={plan} locale={locale} />
    </Box>
  </details>;
}
