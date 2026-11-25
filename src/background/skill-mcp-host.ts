import { z } from "zod";
import { mcpParameters, repairChoicesSchema, type SkillMcpResult, type SkillMcpSetup } from "../shared/skill-mcp";
import { skillReplaySchema, type ReplayDocument, type SkillReplay } from "../shared/skill-replay";
import { isConsequentialRecordingText, isPurchaseRecordingText, isSensitiveRecordingText } from "../shared/skill-text";
import { replayPageQuery } from "./page-executor-host";
import { executeSkillReplay } from "./skill-replay-host";

type NativeRequest = (method: string, params?: unknown) => Promise<unknown>;
export const replayRecordSchema = z.object({ hash: z.string().regex(/^[a-f0-9]{64}$/), revision: z.number().int().positive(), replay: skillReplaySchema });

export interface McpSkillSession {
  id: string;
  ownerId: string;
  tabId: number;
  document: ReplayDocument;
  setup: SkillMcpSetup;
  hash: string;
  exampleOutput: string;
}

export interface McpReplayContext {
  runId: string;
  tabId: number;
  document: ReplayDocument;
  setup: SkillMcpSetup;
  actionLimit: number;
  signal: AbortSignal;
  verifyAccess: (tabId: number, url: string) => Promise<void>;
  requestNative: NativeRequest;
  progress: (completed: number, total: number) => void;
}

function normalized(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

async function observeOutput({ tabId, document, signal, verifyAccess }: McpReplayContext, values: string[]): Promise<string> {
  const deadline = performance.now() + 2_000;
  const expected = values.map(normalized);
  do {
    signal.throwIfAborted();
    await verifyAccess(tabId, document.url);
    const output = await replayPageQuery<string | null>(tabId, document, { action: "REPLAY_OUTPUT_READ" });
    if (output && expected.every((value) => normalized(output).includes(value))) return output;
    await new Promise((resolve) => setTimeout(resolve, 80));
  } while (performance.now() < deadline);
  throw new Error("The named result region did not update with the requested inputs.");
}

function replayAttempts(context: McpReplayContext) {
  const { runId, tabId, document, setup, actionLimit, signal, verifyAccess, progress } = context;
  let actions = 0;
  return async (replay: SkillReplay, values: string[]) => {
    try {
      const replayResult = await executeSkillReplay({
        runId, tabId, url: document.url, documentToken: document.documentToken, replay, values, actionLimit, signal, verifyAccess, progress,
        consumeAction: () => {
          if (actions >= actionLimit) throw new Error(`The MCP call reached the ${actionLimit}-action limit.`);
          actions++;
        },
        beforeFinalClick: async () => {
          await replayPageQuery(tabId, document, { action: "REPLAY_OUTPUT_BEGIN", label: setup.outputLabel });
        },
      });
      const output = replayResult.status === "completed" ? await observeOutput(context, values) : undefined;
      return { replayResult, output };
    } finally {
      await replayPageQuery(tabId, document, { action: "REPLAY_OUTPUT_END" }).catch(() => undefined);
    }
  };
}

export async function verifyMcpExample(context: McpReplayContext, replay: SkillReplay): Promise<string> {
  mcpParameters(replay);
  if (isSensitiveRecordingText(context.setup.outputLabel)) throw new Error("Choose an ordinary results label.");
  const example = await replayAttempts(context)(replay, context.setup.example);
  if (!example.output) throw new Error(example.replayResult.reason ?? "The example did not return a verified result.");
  return example.output;
}

export async function callMcpSkill(context: McpReplayContext, session: McpSkillSession, args: Record<string, string>, repairing: () => void): Promise<SkillMcpResult> {
  const { runId, tabId, document, setup, signal, requestNative, verifyAccess } = context;
  const record = replayRecordSchema.parse(await requestNative("skills.readReplayRecord", { name: setup.name }));
  if (record.hash !== session.hash) throw new Error("The saved skill changed. Enable it again from Settings.");
  const keys = mcpParameters(record.replay).map(({ key }) => key);
  if (keys.length !== Object.keys(args).length || !keys.every((key) => Object.hasOwn(args, key))) {
    throw new Error(`Supply exactly these inputs: ${keys.join(", ")}.`);
  }
  const values = keys.map((key) => args[key]);
  const attempt = replayAttempts(context);
  const first = await attempt(record.replay, values);
  if (first.output) return { result: first.output, revision: record.revision, repaired: false };
  signal.throwIfAborted();
  const last = record.replay.steps.at(-1)!;
  if (first.replayResult.missingStep !== record.replay.steps.length - 1) {
    throw new Error(first.replayResult.reason ?? "The saved skill could not run.");
  }
  await verifyAccess(tabId, document.url);
  const visible = z.array(z.string().min(1).max(79)).max(25).parse(await replayPageQuery(tabId, document, { action: "REPLAY_BUTTONS" }));
  if (visible.includes(last.label)) throw new Error("The recorded button is still on the page. Make it available and try again.");
  const candidates = repairChoicesSchema.parse(visible.filter((label) =>
    !isSensitiveRecordingText(label) && !isPurchaseRecordingText(label) && !isConsequentialRecordingText(label)).slice(0, 24));
  if (!candidates.length) throw new Error("No replacement button is available for repair.");
  signal.throwIfAborted();
  repairing();
  const { choice } = z.object({ choice: z.number().int().min(0).max(candidates.length) })
    .parse(await requestNative("skills.repairButton", { id: runId, sessionId: session.id, oldLabel: last.label, candidates }));
  signal.throwIfAborted();
  const label = candidates[choice - 1];
  if (!label) throw new Error("Codex could not identify a replacement button. Update the recording or check your sign-in.");
  const updated = skillReplaySchema.parse({ ...record.replay, steps: [...record.replay.steps.slice(0, -1), { ...last, label }] });
  const example = await attempt(updated, setup.example);
  if (example.output !== session.exampleOutput) throw new Error("The proposed repair did not reproduce the verified example.");
  const retried = await attempt(updated, values);
  if (!retried.output) throw new Error(retried.replayResult.reason ?? "The repaired skill did not verify the requested result.");
  signal.throwIfAborted();
  await verifyAccess(tabId, document.url);
  signal.throwIfAborted();
  const { revision } = z.object({ revision: z.number().int().positive() }).parse(await requestNative("skills.saveRepair", {
    id: runId, sessionId: session.id, name: setup.name, revision: record.revision, hash: record.hash, oldLabel: last.label, label,
  }));
  return { result: retried.output, revision, repaired: true };
}
