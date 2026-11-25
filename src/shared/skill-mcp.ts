import { z } from "zod";
import type { SkillReplay } from "./skill-replay";
import { isSensitiveRecordingText } from "./skill-text";

export const SKILL_MCP_PORT = "codex-sidebar-skill-mcp";

export const mcpToolNameSchema = z.string().regex(/^[a-z][a-z0-9_]{0,47}$/);
export const mcpOutputLabelSchema = z.string().trim().min(1).max(79);
const mcpInputSchema = z.string().trim().min(1).max(120);

export const skillMcpSetupSchema = z.strictObject({
  name: z.string().min(1).max(100),
  tool: mcpToolNameSchema,
  outputLabel: mcpOutputLabelSchema,
  example: z.array(mcpInputSchema).min(1).max(8),
  readOnly: z.literal(true),
});

export const skillMcpCallSchema = z.strictObject({
  id: z.uuid(),
  sessionId: z.uuid(),
  args: z.record(mcpToolNameSchema, mcpInputSchema),
});

export const skillMcpIdentitySchema = z.strictObject({ id: z.uuid(), sessionId: z.uuid() });
export const repairChoicesSchema = z.array(z.string().min(1).max(79)).max(24);
export type SkillMcpSetup = z.infer<typeof skillMcpSetupSchema>;
export type SkillMcpResult = { result: string; revision: number; repaired: boolean };

export function mcpParameterName(label: string, fallback: string): string {
  const key = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48);
  return mcpToolNameSchema.safeParse(key).success ? key : fallback;
}

export function mcpParameters(replay: SkillReplay): Array<{ key: string; label: string }> {
  const last = replay.steps.at(-1);
  if (last?.kind !== "click" || last.role !== "button" || replay.steps.slice(0, -1).some(({ kind }) => kind === "click")) {
    throw new Error("A callable skill needs one final button click after its fields and filters.");
  }
  const fields = replay.steps.filter(({ kind }) => kind === "fill");
  if (!fields.length || fields.length > 8 || fields.some(({ label }) => isSensitiveRecordingText(label))) {
    throw new Error("A callable skill needs one to eight ordinary text fields.");
  }
  const parameters = fields.map(({ label }, index) => ({ label, key: mcpParameterName(label, `field_${index + 1}`) }));
  if (new Set(parameters.map(({ key }) => key)).size !== parameters.length) {
    throw new Error("Give the recorded text fields distinct names before exporting this skill.");
  }
  return parameters;
}

export function mcpToolDescription(setup: SkillMcpSetup, parameters: ReturnType<typeof mcpParameters>) {
  return {
    name: setup.tool,
    description: `Run the locally enabled Browser Control skill “${setup.name}” and return its verified ${setup.outputLabel}.`,
    inputSchema: {
      type: "object", additionalProperties: false,
      required: parameters.map(({ key }) => key),
      properties: Object.fromEntries(parameters.map(({ key, label }) => [
        key, { type: "string", minLength: 1, maxLength: 120, description: label },
      ])),
    },
    outputSchema: {
      type: "object", additionalProperties: false,
      required: ["result", "revision", "repaired"],
      properties: { result: { type: "string" }, revision: { type: "integer", minimum: 1 }, repaired: { type: "boolean" } },
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  };
}
