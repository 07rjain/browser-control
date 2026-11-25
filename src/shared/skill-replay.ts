import { z } from "zod";
import { MAX_BROWSER_TASK_ACTION_LIMIT } from "./page-tools";
import type { StoredRecordingStep } from "./skill-recording";
import { isPurchaseRecordingText, isSensitiveRecordingText, publicLocation } from "./skill-text";

const target = {
  role: z.string().regex(/^[a-z0-9-]{1,40}$/),
  label: z.string().min(1).max(79),
};

const replayStepSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("click"), ...target, role: z.enum(["button", "tab", "menuitem"]) }),
  z.strictObject({ kind: z.literal("fill"), ...target }),
  z.strictObject({ kind: z.literal("select"), ...target, option: z.string().min(1).max(79) }),
  z.strictObject({ kind: z.literal("check"), ...target, checked: z.boolean() }),
]);

export const skillReplaySchema = z.strictObject({
  version: z.literal(1),
  origin: z.string().max(300),
  path: z.string().max(500),
  steps: z.array(replayStepSchema).min(1).max(MAX_BROWSER_TASK_ACTION_LIMIT),
}).refine(({ origin, path }) => {
  const location = publicLocation(origin + path);
  return path.startsWith("/") && location?.origin === origin && location.path === path;
}, "A replay requires an exact HTTP(S) origin and pathname.");

export type SkillReplay = z.infer<typeof skillReplaySchema>;
export type ReplayStep = SkillReplay["steps"][number];
export interface ReplayDocument {
  url: string;
  documentToken: string;
}

export interface ReplayPageGuard extends ReplayDocument {
  role: string;
  label: string;
}

export const replayValuesSchema = z.array(z.string().max(2_000)).max(MAX_BROWSER_TASK_ACTION_LIMIT);

export type ReplayResult = {
  status: "completed" | "stopped" | "blocked";
  completed: number;
  total?: number;
  reason?: string;
  missingStep?: number;
};

export function compileSkillReplay(
  { steps, notes, truncated, captureWarning }: {
    steps: StoredRecordingStep[];
    notes: string;
    truncated: boolean;
    captureWarning?: string;
  },
): SkillReplay | undefined {
  const start = steps[0];
  if (start?.kind !== "navigate" || notes.trim() || truncated || captureWarning) return undefined;
  const actions: ReplayStep[] = [];
  for (let index = 1; index < steps.length; index++) {
    const step = steps[index];
    if (step.origin !== start.origin || step.path !== start.path) return undefined;
    if (step.kind !== "click" && step.kind !== "fill" && step.kind !== "select" && step.kind !== "check") return undefined;
    if (!step.label || step.label === step.role || isSensitiveRecordingText(step.label) || isPurchaseRecordingText(step.label)) return undefined;
    const target = { label: step.label, role: step.role };
    switch (step.kind) {
      case "click": {
        // The recorder also sees focus clicks on fields. The ensuing field
        // operation replaces a click only when the two identify the same field.
        const next = steps[index + 1];
        if (next && (next.kind === "fill" || next.kind === "select" || next.kind === "check")
          && next.role === step.role && next.label === step.label) break;
        if (step.consequential || (step.role !== "button" && step.role !== "tab" && step.role !== "menuitem")) return undefined;
        actions.push({ kind: "click", ...target, role: step.role });
        break;
      }
      case "fill":
        actions.push({ kind: "fill", ...target });
        break;
      case "select":
        if (isSensitiveRecordingText(step.option)) return undefined;
        actions.push({ kind: "select", ...target, option: step.option });
        break;
      case "check":
        actions.push({ kind: "check", ...target, checked: step.checked });
        break;
    }
  }
  const parsed = skillReplaySchema.safeParse({ version: 1, origin: start.origin, path: start.path, steps: actions });
  return parsed.success ? parsed.data : undefined;
}
